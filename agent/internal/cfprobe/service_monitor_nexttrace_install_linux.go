//go:build linux

package cfprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"
)

const (
	nextTraceVersion       = "1.7.7"
	nextTraceReleasePrefix = "https://github.com/nxtrace/NTrace-core/releases/download/v" + nextTraceVersion + "/"
)

type nextTraceRelease struct {
	file, sha256 string
	size         int64
}

// Fixed official release assets: the Worker cannot provide a URL, version,
// checksum, executable path or shell command to the Agent.
func serviceNextTraceRelease(arch string) (nextTraceRelease, bool) {
	switch arch {
	case "amd64":
		return nextTraceRelease{"nexttrace_linux_amd64", "69d65ad1dfbbf25e7b59247e2c36bbc522b4f38080fe7813269d57acb72b897e", 11829656}, true
	case "arm64":
		return nextTraceRelease{"nexttrace_linux_arm64", "24779f3c79a6d87b46c9b8b8dff5ffb5f6a781404f706f6c7385fa2bb8d50c8f", 10213628}, true
	default:
		return nextTraceRelease{}, false
	}
}

var (
	errNextTraceInstall  = errors.New("NextTrace unavailable or failed verification")
	nextTraceInstallLock sync.Mutex
	nextTraceRetryAfter  time.Time
)

func nextTraceDownloadClient() *http.Client {
	return &http.Client{
		Timeout: 60 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			host := req.URL.Host
			if len(via) >= 4 || req.URL.Scheme != "https" || req.URL.User != nil ||
				(host != "github.com" && host != "release-assets.githubusercontent.com" && host != "objects.githubusercontent.com") {
				return errNextTraceInstall
			}
			return nil
		},
	}
}

func findServiceNextTrace(ctx context.Context) (string, error) {
	// Respect administrator-installed binaries (including the APT package).
	// Never replace one or search an Agent-controlled PATH.
	for _, path := range []string{"/usr/local/bin/nexttrace", "/usr/bin/nexttrace"} {
		if _, err := os.Lstat(path); os.IsNotExist(err) {
			continue
		} else if err != nil {
			return "", errNextTraceInstall
		}
		dir := filepath.Dir(path)
		for _, parent := range []string{"/usr", filepath.Dir(dir), dir} {
			if _, err := safeAgentUpgradePath(parent, 0022, true); err != nil {
				return "", errNextTraceInstall
			}
		}
		if f, err := safeAgentUpgradePath(path, 0022, false); err == nil && f.Mode().Perm()&0100 != 0 {
			return path, nil
		}
		return "", errNextTraceInstall
	}

	release, supported := serviceNextTraceRelease(runtime.GOARCH)
	if !supported || os.Geteuid() != 0 || !isOfficialAgentUpgradeProcess() {
		return "", errNextTraceInstall
	}
	if _, err := safeAgentUpgradePath(agentUpgradeStateDir, 0077, true); err != nil {
		return "", errNextTraceInstall
	}
	dir := filepath.Join(agentUpgradeStateDir, "tools")
	if err := os.Mkdir(dir, 0700); err != nil && !os.IsExist(err) {
		return "", errNextTraceInstall
	}
	if _, err := safeAgentUpgradePath(dir, 0077, true); err != nil {
		return "", errNextTraceInstall
	}
	dest := filepath.Join(dir, "nexttrace-"+nextTraceVersion)
	if f, err := safeAgentUpgradePath(dest, 0077, false); err == nil && f.Mode().Perm() == 0700 && f.Size() == release.size {
		return dest, nil
	} else if _, err := os.Lstat(dest); !os.IsNotExist(err) {
		return "", errNextTraceInstall // Leave existing unexpected content intact.
	}
	if !nextTraceInstallLock.TryLock() {
		return "", errNextTraceInstall
	}
	defer nextTraceInstallLock.Unlock()
	if f, err := safeAgentUpgradePath(dest, 0077, false); err == nil && f.Mode().Perm() == 0700 && f.Size() == release.size {
		return dest, nil
	}
	if ctx.Err() != nil || time.Now().Before(nextTraceRetryAfter) {
		return "", errNextTraceInstall
	}
	if err := downloadServiceNextTrace(ctx, nextTraceDownloadClient(), nextTraceReleasePrefix+release.file, dest, release); err != nil {
		nextTraceRetryAfter = time.Now().Add(5 * time.Minute)
		return "", errNextTraceInstall
	}
	return dest, nil
}

type nextTraceHTTP interface {
	Do(*http.Request) (*http.Response, error)
}

func downloadServiceNextTrace(ctx context.Context, client nextTraceHTTP, url, dest string, release nextTraceRelease) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || (res.ContentLength >= 0 && res.ContentLength != release.size) {
		return errNextTraceInstall
	}
	tmp, err := os.CreateTemp(filepath.Dir(dest), ".nexttrace-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	h := sha256.New()
	size, err := io.Copy(io.MultiWriter(tmp, h), io.LimitReader(res.Body, release.size+1))
	if err != nil || size != release.size || hex.EncodeToString(h.Sum(nil)) != release.sha256 {
		return errNextTraceInstall
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if err = tmp.Chmod(0700); err != nil {
		return err
	}
	if err = tmp.Sync(); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	// An atomic hard link publishes the verified file without replacement.
	return os.Link(tmp.Name(), dest)
}
