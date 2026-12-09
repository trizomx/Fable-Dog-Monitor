//go:build linux

package cfprobe

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	agentUpgradeStateDir   = "/var/lib/fable-cfsm-agent"
	agentUpgradeManager    = "/usr/local/bin/fable-dog-agent.sh"
	agentUpgradeBinary     = "/usr/local/bin/fable-dog-agent"
	agentUpgradeSystemd    = "/usr/bin/systemd-run"
	agentUpgradeOpenRC     = "/etc/init.d/fable-dog-agent"
	agentUpgradeSystemdSvc = "/etc/systemd/system/fable-dog-agent.service"
	agentUpgradeHelperPath = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
)

var agentUpgradeManagerVersionRE = regexp.MustCompile(`(?m)^readonly SCRIPT_VERSION='(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})[g-z](\.[0-9]+)*'$`)

func safeAgentUpgradePath(path string, disallow os.FileMode, directory bool) (os.FileInfo, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	meta, ok := info.Sys().(*syscall.Stat_t)
	if !ok || meta.Uid != 0 || info.Mode().Perm()&disallow != 0 ||
		(directory && !info.IsDir()) || (!directory && !info.Mode().IsRegular()) {
		return nil, errors.New("unsafe Agent upgrade path")
	}
	return info, nil
}

func readAgentUpgradeLocalFile(path string, disallow os.FileMode, limit int64) ([]byte, error) {
	checked, err := safeAgentUpgradePath(path, disallow, false)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !os.SameFile(checked, info) {
		return nil, errors.New("Agent upgrade file changed")
	}
	body, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(body)) > limit {
		return nil, errors.New("Agent upgrade file cannot be read safely")
	}
	return body, nil
}

func isOfficialAgentUpgradeProcess() bool {
	installed, err := safeAgentUpgradePath(agentUpgradeBinary, 0022, false)
	if err != nil || installed.Mode().Perm()&0100 == 0 {
		return false
	}
	running, err := os.Stat("/proc/self/exe")
	return err == nil && os.SameFile(installed, running)
}

func agentUpgradeLinuxService() string {
	line := " run -instance=fable -config=" + agentUpgradeStateDir + "/agent.conf"
	if dir, err := os.Stat("/run/systemd/system"); err == nil && dir.IsDir() {
		launcher, err := safeAgentUpgradePath(agentUpgradeSystemd, 0022, false)
		unit, readErr := readAgentUpgradeLocalFile(agentUpgradeSystemdSvc, 0022, 8192)
		if err == nil && launcher.Mode().Perm()&0100 != 0 && readErr == nil &&
			strings.Contains("\n"+string(unit)+"\n", "\nExecStart="+agentUpgradeBinary+line+"\n") {
			return "systemd"
		}
		return ""
	}
	if _, err := os.Stat("/etc/alpine-release"); err != nil {
		return ""
	}
	unit, err := readAgentUpgradeLocalFile(agentUpgradeOpenRC, 0022, 8192)
	if err == nil && strings.HasPrefix(string(unit), "#!/sbin/openrc-run\n") &&
		strings.Contains("\n"+string(unit)+"\n", "\ncommand=\""+agentUpgradeBinary+"\"\n") &&
		strings.Contains("\n"+string(unit)+"\n", "\ncommand_args=\""+strings.TrimSpace(line)+"\"\n") {
		return "openrc"
	}
	return ""
}

func officialAgentUpgradeAllowed() bool {
	if _, err := safeAgentUpgradePath(agentUpgradeStateDir, 0077, true); err != nil {
		return false
	}
	if _, err := safeAgentUpgradePath(filepath.Join(agentUpgradeStateDir, "agent.conf"), 0077, false); err != nil {
		return false
	}
	if _, err := safeAgentUpgradePath(filepath.Join(agentUpgradeStateDir, agentUpgradeOptInFile), 0077, false); err != nil {
		return false
	}
	script, err := readAgentUpgradeLocalFile(agentUpgradeManager, 0022, 65536)
	if err != nil || !agentUpgradeManagerVersionRE.Match(script) ||
		!strings.Contains("\n"+string(script)+"\n", "\nreadonly FABLE_PAIRED_UPGRADE=1\n") {
		return false
	}
	return isOfficialAgentUpgradeProcess() && agentUpgradeLinuxService() != ""
}

func loadAgentUpgradeMarker(dir string) (*agentUpgradeMarker, error) {
	body, err := readAgentUpgradeLocalFile(filepath.Join(dir, agentUpgradeMarkerFile), 0077, 2048)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var marker agentUpgradeMarker
	if json.Unmarshal(body, &marker) != nil || len(marker.Scope) != 64 || len(marker.LocalProof) != 64 || !serviceMonitorUUID.MatchString(marker.Job.ID) ||
		!newerAgentUpgradeVersion(marker.Job.Target, marker.Source) ||
		(marker.Phase != agentUpgradePhasePrepared && marker.Phase != agentUpgradePhaseLaunched && marker.Phase != agentUpgradePhaseReported &&
			marker.Phase != agentUpgradePhaseLaunchFailed) ||
		(marker.Phase != agentUpgradePhasePrepared && marker.LaunchedAt <= 0) {
		return nil, errors.New("invalid local Agent upgrade journal")
	}
	return &marker, nil
}

func saveAgentUpgradeMarker(dir string, marker agentUpgradeMarker) error {
	body, err := json.Marshal(marker)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".panel-upgrade-journal-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	if _, err := tmp.Write(body); err != nil {
		return err
	}
	if err := tmp.Sync(); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), filepath.Join(dir, agentUpgradeMarkerFile)); err != nil {
		return err
	}
	dirFD, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer dirFD.Close()
	return dirFD.Sync()
}

func readAgentUpgradeOutcome(dir, id string) string {
	body, err := readAgentUpgradeLocalFile(filepath.Join(dir, agentUpgradeOutcomeFile), 0077, 128)
	if err != nil {
		return ""
	}
	switch string(body) {
	case id + " " + agentUpgradeOutcomeFinished + "\n":
		return agentUpgradeOutcomeFinished
	case id + " " + agentUpgradeOutcomeFailed + "\n":
		return agentUpgradeOutcomeFailed
	}
	return ""
}

func agentUpgradeHelperArgs(m agentUpgradeMarker) []string {
	return []string{
		"/bin/bash", agentUpgradeManager, "__panel-apply-upgrade",
		m.Job.ID, m.Source, m.Job.Target, strconv.FormatInt(m.Job.Expires, 10), m.LocalProof,
	}
}

func launchAgentUpgrade(ctx context.Context, marker agentUpgradeMarker) error {
	if ctx.Err() != nil || !officialAgentUpgradeAllowed() || !serviceMonitorUUID.MatchString(marker.Job.ID) ||
		!newerAgentUpgradeVersion(marker.Job.Target, marker.Source) || !marker.Job.valid(time.Now()) {
		return errors.New("Agent upgrade preconditions no longer hold")
	}
	args := agentUpgradeHelperArgs(marker)
	env := []string{"PATH=" + agentUpgradeHelperPath, "HOME=/root", "LANG=C.UTF-8"}
	switch agentUpgradeLinuxService() {
	case "systemd":
		fixed := []string{
			"--no-block", "--collect", "--unit=fable-dog-agent-upgrade-" + marker.Job.ID,
			"--property=Type=oneshot", "--property=TimeoutStartSec=420s", "--", "/usr/bin/env", "-i",
		}
		fixed = append(fixed, env...)
		fixed = append(fixed, args...)
		runCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(runCtx, agentUpgradeSystemd, fixed...)
		cmd.Env = env
		return cmd.Run()
	case "openrc":
		// OpenRC's supervise-daemon stops the Agent/session it created.
		// An independent session survives replacing/restarting that service.
		// No file descriptor from the live/reporting process is forwarded.
		cmd := exec.Command(args[0], args[1:]...)
		cmd.Env = env
		cmd.Dir = "/"
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := cmd.Start(); err != nil {
			return err
		}
		go func() { _ = cmd.Wait() }()
		return nil
	default:
		return fmt.Errorf("Agent upgrade init service unsupported")
	}
}

func (a *Agent) startAgentUpgradeLane(ctx context.Context) {
	if os.Geteuid() != 0 || filepath.Clean(a.paths.ConfigFile) != filepath.Join(agentUpgradeStateDir, "agent.conf") ||
		!agentUpgradeVersionRE.MatchString(a.version) || !isFableReleaseVersion(a.version) ||
		!isOfficialAgentUpgradeProcess() {
		return
	}
	local := agentUpgradeLocal{
		allowed: officialAgentUpgradeAllowed,
		load:    func() (*agentUpgradeMarker, error) { return loadAgentUpgradeMarker(agentUpgradeStateDir) },
		save:    func(m agentUpgradeMarker) error { return saveAgentUpgradeMarker(agentUpgradeStateDir, m) },
		outcome: func(id string) string { return readAgentUpgradeOutcome(agentUpgradeStateDir, id) },
		launch:  launchAgentUpgrade,
	}
	go a.runAgentUpgradeLane(ctx, local, 2*time.Second)
}
