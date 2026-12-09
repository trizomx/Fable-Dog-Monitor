package cfprobe

import (
	"fmt"
	"strings"
	"time"
)

const offlineCapabilityMarker = "fablehistory1"
const fableReleaseVersion = "1.1.5e"
const previousFableReleaseVersion = "1.1.5d"
const legacyFableReleaseVersion = "1.1.5c"

// Published Fable builds expose the exact version in the existing Agent
// version field. The matching Worker understands this version directly.
func isFableReleaseVersion(version string) bool {
	version = strings.TrimPrefix(strings.TrimSpace(version), "v")
	return version == fableReleaseVersion || version == previousFableReleaseVersion || version == legacyFableReleaseVersion
}

func offlineCapableVersion(version string) string {
	if !offlineHistorySupported || isFableReleaseVersion(version) || strings.Contains(version, offlineCapabilityMarker) {
		return version
	}
	separator := "+"
	if strings.Contains(version, "+") {
		separator = "."
	}
	return version + separator + offlineCapabilityMarker
}

func normalizeOfflineHistoryMode(value string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "", "auto":
		return "auto", nil
	case "on", "1":
		return "on", nil
	case "off", "0":
		return "off", nil
	default:
		return "", fmt.Errorf("offline_history expects auto, on, or off")
	}
}

func offlineHistoryEnabled(cfg Config) bool {
	if !offlineHistorySupported {
		return false
	}
	switch cfg.OfflineHistoryMode {
	case "off":
		return false
	case "on":
		return true
	default:
		return cfg.OfflineHistoryRemote
	}
}

func (a *Agent) wakeOfflineHistory() {
	if !offlineHistorySupported || a.offlineHistoryWake == nil {
		return
	}
	select {
	case a.offlineHistoryWake <- struct{}{}:
	default:
	}
}

func (a *Agent) recordOfflineLiveReceipt() {
	if !offlineHistorySupported {
		return
	}
	a.offlineLiveReceipt.Store(time.Now().UnixMilli())
	if offlineHistoryEnabled(a.configSnapshot()) {
		a.wakeOfflineHistory()
	}
}

func (a *Agent) markOfflineTransportUnavailable() {
	if !offlineHistorySupported {
		return
	}
	a.offlineLiveReceipt.Store(0)
	if offlineHistoryEnabled(a.configSnapshot()) {
		a.wakeOfflineHistory()
	}
}
