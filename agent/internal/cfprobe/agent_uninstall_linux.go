//go:build linux

package cfprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const (
	uninstallLocalKey      = agentUpgradeStateDir + "/panel-uninstall.key"
	uninstallRetryDir      = "/var/lib/fable-dog-agent-uninstall"
	uninstallRetryBinary   = uninstallRetryDir + "/receipt-helper"
	uninstallRetryJournal  = uninstallRetryDir + "/job.json"
	uninstallManagerMarker = "\nreadonly FABLE_PAIRED_UNINSTALL=1\n"
)

func pairedUninstallManager() bool {
	script, err := readAgentUpgradeLocalFile(agentUpgradeManager, 0022, 96<<10)
	return err == nil && agentUpgradeManagerVersionRE.Match(script) && strings.Contains("\n"+string(script)+"\n", uninstallManagerMarker)
}

func uninstallConfig() (Config, string, error) {
	file := filepath.Join(agentUpgradeStateDir, "agent.conf")
	if _, err := safeAgentUpgradePath(agentUpgradeStateDir, 0077, true); err != nil {
		return Config{}, "", err
	}
	if _, err := safeAgentUpgradePath(file, 0077, false); err != nil {
		return Config{}, "", err
	}
	body, err := readAgentUpgradeLocalFile(uninstallLocalKey, 0077, 65)
	if err != nil {
		return Config{}, "", err
	}
	key := strings.TrimSuffix(string(body), "\n")
	if !agentUninstallKeyRE.MatchString(key) {
		return Config{}, "", errors.New("invalid local uninstall pairing key")
	}
	cfg, err := readConfig(file)
	return cfg, key, err
}

func acquireUninstallLock() (*os.File, error) {
	if err := os.Mkdir(uninstallRetryDir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	if _, err := safeAgentUpgradePath(uninstallRetryDir, 0077, true); err != nil {
		return nil, err
	}
	fd, err := syscall.Open(uninstallRetryDir+"/lock", syscall.O_RDWR|syscall.O_CREAT|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), "uninstall-lock")
	if _, err = safeAgentUpgradePath(uninstallRetryDir+"/lock", 0077, false); err == nil {
		err = syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB)
	}
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	return f, nil
}

func syncUninstallDir(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}

func writeUninstallJournal(j agentUninstallJournal) error {
	body, err := json.Marshal(j)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(uninstallRetryDir, ".journal-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if _, err = f.Write(body); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = os.Rename(f.Name(), uninstallRetryJournal); err != nil {
		return err
	}
	return syncUninstallDir(uninstallRetryDir)
}

func loadUninstallJournal() (*agentUninstallJournal, error) {
	body, err := readAgentUpgradeLocalFile(uninstallRetryJournal, 0077, 4096)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var j agentUninstallJournal
	if json.Unmarshal(body, &j) != nil || j.session().Scope.Endpoint == "" || !serviceMonitorUUID.MatchString(j.Job.ID) || j.Job.Keep == nil || j.Job.Generation == nil || *j.Job.Generation < 0 {
		return nil, errors.New("invalid local uninstall journal")
	}
	switch j.State {
	case "prepared", "running", "cleaning", "succeeded", "failed":
	default:
		return nil, errors.New("invalid local uninstall state")
	}
	return &j, nil
}

func installUninstallRetryBinary() error {
	// Copy the known running binary before stopping its service. A separate
	// root-only copy survives unlinking the installed binary and resends a
	// receipt after response loss or after an operator retries following reboot.
	if _, err := safeAgentUpgradePath(uninstallRetryBinary, 0077, false); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	src, err := os.Open("/proc/self/exe")
	if err != nil {
		return err
	}
	defer src.Close()
	f, err := os.CreateTemp(uninstallRetryDir, ".helper-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if err = f.Chmod(0700); err != nil {
		return err
	}
	if _, err = io.Copy(f, src); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = os.Rename(f.Name(), uninstallRetryBinary); err != nil {
		return err
	}
	return syncUninstallDir(uninstallRetryDir)
}

func launchUninstallHelper(ctx context.Context, kind, id string) error {
	env := []string{"PATH=" + agentUpgradeHelperPath, "HOME=/root", "LANG=C.UTF-8"}
	args := []string{uninstallRetryBinary, "uninstall-complete", id}
	if kind == "systemd" {
		args = append([]string{"--no-block", "--collect", "--unit=fable-dog-agent-uninstall-" + id,
			"--property=Type=oneshot", "--property=TimeoutStartSec=3600", "--"}, args...)
		cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(cctx, agentUpgradeSystemd, args...)
		cmd.Env = env
		return cmd.Run()
	}
	if kind != "openrc" {
		return errors.New("unsupported Agent service")
	}
	cmd := exec.Command(args[0], args[1:]...)
	cmd.Dir = "/"
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// Resume a durable terminal upload before looking at a new Worker plan.
// A new pairing, queued job, or no job cannot discard an unacknowledged
// cleanup result. In the terminal path the helper never touches installation
// files; it only retries the job-scoped HTTPS result.
func retryTerminalUninstall(ctx context.Context, init string) bool {
	if _, err := os.Lstat(uninstallRetryJournal); errors.Is(err, os.ErrNotExist) {
		return false
	}
	lock, err := acquireUninstallLock()
	if err != nil {
		return true
	}
	j, err := loadUninstallJournal()
	if err != nil {
		_ = lock.Close()
		return true
	}
	if j == nil || (j.State != "succeeded" && j.State != "failed") {
		_ = lock.Close()
		return false
	}
	if err = installUninstallRetryBinary(); err != nil {
		_ = lock.Close()
		return true
	}
	_ = lock.Close()
	if err = launchUninstallHelper(ctx, init, j.Job.ID); err != nil {
		log.Print("Unable to resume Agent uninstall receipt; will retry")
	}
	return true
}

func (a *Agent) checkUninstall(ctx context.Context, c serviceMonitorClient) {
	if !isOfficialAgentUpgradeProcess() {
		return
	}
	init := agentUpgradeLinuxService()
	if init == "" || retryTerminalUninstall(ctx, init) || !pairedUninstallManager() {
		return
	}
	cfg, key, err := uninstallConfig()
	if err != nil {
		return
	}
	s := uninstallSession(cfg)
	if s.Scope.Endpoint == "" || s.Scope != uninstallSession(a.configSnapshot()).Scope {
		return
	}
	job, err := fetchUninstallJob(ctx, c, s, key)
	if err != nil || job == nil || !job.valid(time.Now()) {
		return
	}
	lock, err := acquireUninstallLock()
	if err != nil {
		return
	}
	defer lock.Close()
	j, err := loadUninstallJournal()
	if err != nil {
		return
	}
	if j == nil || j.Job.ID != job.ID {
		// A different in-flight local job cannot be overwritten by a new plan.
		if j != nil && j.State != "prepared" {
			return
		}
		if job.State != "queued" {
			return
		} // never begin a claimed job with lost local state
		j = &agentUninstallJournal{Job: *job, URL: s.Scope.Endpoint, Node: s.Scope.Node, Key: key, State: "prepared"}
		if err = writeUninstallJournal(*j); err != nil {
			return
		}
	}
	if j.session().Scope != s.Scope || j.Key != key || *j.Job.Keep != *job.Keep || *j.Job.Generation != *job.Generation {
		return
	}
	// Never claim the job in the Agent process. A disk error here or a
	// failed detached launcher leaves it safely queued and cancellable.
	if err = installUninstallRetryBinary(); err != nil {
		return
	}
	_ = lock.Close()
	// An ambiguous launcher error does not report failure: the helper might
	// already run. Its flock and durable state make the next attempt harmless.
	if err = launchUninstallHelper(ctx, init, job.ID); err != nil {
		log.Print("Unable to start Agent uninstall helper; will retry")
	}
}

func (a *Agent) startAgentUninstallLane(ctx context.Context) {
	if os.Geteuid() != 0 || filepath.Clean(a.paths.ConfigFile) != filepath.Join(agentUpgradeStateDir, "agent.conf") || !isOfficialAgentUpgradeProcess() {
		return
	}
	go func() {
		timer := time.NewTimer(3 * time.Second)
		defer timer.Stop()
		c := realServiceMonitorClient()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
				a.checkUninstall(ctx, c)
				timer.Reset(time.Minute)
			}
		}
	}()
}

func runAgentUninstallCompletion(args []string) error {
	if os.Geteuid() != 0 || len(args) != 1 || !serviceMonitorUUID.MatchString(args[0]) {
		return errors.New("invalid Agent uninstall completion")
	}
	expected, err := safeAgentUpgradePath(uninstallRetryBinary, 0077, false)
	if err != nil {
		return err
	}
	actual, err := os.Stat("/proc/self/exe")
	if err != nil || !os.SameFile(expected, actual) {
		return errors.New("Agent uninstall must use its receipt helper")
	}
	lock, err := acquireUninstallLock()
	if err != nil {
		return err
	}
	defer lock.Close()
	j, err := loadUninstallJournal()
	if err != nil {
		return err
	}
	if j == nil || j.Job.ID != args[0] {
		return errors.New("no matching Agent uninstall journal")
	}
	return completeAgentUninstall(j, realServiceMonitorClient(), runControlledLocalUninstall, writeUninstallJournal, clearUninstallReceipt, 45*time.Minute, 3*time.Second)
}

func clearUninstallReceipt() error {
	// Erase the credentials only after the Worker acknowledged their terminal
	// state. A lost reply keeps this file for an exact, idempotent retry.
	if err := os.Remove(uninstallRetryJournal); err != nil {
		return err
	}
	_ = os.Remove(uninstallRetryBinary)
	_ = syncUninstallDir(uninstallRetryDir)
	_ = os.Remove(uninstallRetryDir + "/lock")
	_ = os.Remove(uninstallRetryDir)
	_ = syncUninstallDir("/var/lib")
	return nil
}

func completeAgentUninstall(j *agentUninstallJournal, c serviceMonitorClient, cleanup func(agentUninstallJournal) error, save func(agentUninstallJournal) error, clear func() error, timeout, delay time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if j.State == "prepared" || j.State == "running" {
		// The detached helper is durable and launched; now claim exactly this
		// job. A cancelled/expired queue is fenced before any local deletion.
		if !sendUninstallReceipt(ctx, c, *j, "running", "") {
			return errors.New("Worker has not confirmed uninstall job")
		}
		j.State = "cleaning"
		if err := save(*j); err != nil {
			return err
		}
		if err := cleanup(*j); err != nil {
			j.State, j.Failure = "failed", "local-cleanup"
		} else {
			j.State = "succeeded"
		}
		if err := save(*j); err != nil {
			return err
		}
	} else if j.State == "cleaning" {
		// A crash mid-cleanup is not proof that all files were removed. Never
		// infer success from missing files or rerun deletion against a reinstall.
		j.State, j.Failure = "failed", "interrupted"
		if err := save(*j); err != nil {
			return err
		}
	} else if j.State != "succeeded" && j.State != "failed" {
		return errors.New("Agent uninstall is not confirmed")
	}

	for {
		if sendUninstallReceipt(ctx, c, *j, j.State, j.Failure) {
			return clear()
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return errors.New("uninstall receipt pending; retry this helper on the node")
		case <-timer.C:
		}
		if delay < time.Minute {
			delay *= 2
		}
	}
}

func runControlledLocalUninstall(j agentUninstallJournal) error {
	cfg, key, err := uninstallConfig()
	if err != nil || !pairedUninstallManager() || uninstallSession(cfg).Scope != j.session().Scope || key != j.Key || agentUpgradeLinuxService() == "" {
		return errors.New("Agent installation no longer matches uninstall authorization")
	}
	proof := sha256.Sum256([]byte(cfg.WorkerURL + "\x00" + cfg.ServerID + "\x00" + key))
	mode := "purge"
	if *j.Job.Keep {
		mode = "keep"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/bin/bash", agentUpgradeManager, "__panel-uninstall", mode, hex.EncodeToString(proof[:]))
	cmd.Dir = "/"
	cmd.Env = []string{"PATH=" + agentUpgradeHelperPath, "HOME=/root", "LANG=C.UTF-8"}
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("controlled Agent uninstall failed: %w", err)
	}
	return nil
}
