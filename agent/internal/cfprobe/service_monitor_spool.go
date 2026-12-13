package cfprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"time"
)

const (
	serviceMonitorHistoryLimit  = 120
	serviceMonitorHistoryTTL    = 24 * time.Hour
	serviceMonitorOfflineLimit  = 3 * time.Hour
	serviceMonitorHistoryWindow = 5 * time.Minute
)

type serviceMonitorSpool interface {
	put(context.Context, string, serviceMonitorResult, bool, time.Time) error
	promote(context.Context, string) error
	pending(context.Context, string, time.Time, int64) ([]serviceMonitorResult, error)
	acknowledge(context.Context, string, []serviceMonitorResult, serviceMonitorReceipt) error
	close() error
}

func serviceMonitorSpoolScope(s serviceMonitorSession) string {
	sum := sha256.Sum256([]byte(s.Scope.Endpoint + "\x00" + s.Scope.Node + "\x00" + s.Secret))
	return hex.EncodeToString(sum[:])
}

func serviceMonitorTerminal(batch []serviceMonitorResult, receipt serviceMonitorReceipt) []serviceMonitorResultKey {
	remaining := make(map[serviceMonitorResultKey]bool, len(batch))
	for _, sample := range batch {
		remaining[sample.serviceMonitorResultKey] = true
	}
	out := make([]serviceMonitorResultKey, 0, len(batch))
	for _, keys := range [][]serviceMonitorResultKey{receipt.Accepted, receipt.Rejected} {
		for _, key := range keys {
			if remaining[key] {
				out = append(out, key)
				delete(remaining, key)
			}
		}
	}
	return out
}

// A previous process may have persisted a live sample and crashed before its
// receipt. Promote that exact session's staging records before newer probes
// resume normal per-task coalescing.
func openServiceMonitorSessionSpool(ctx context.Context, dir, scope string) (serviceMonitorSpool, error) {
	spool, err := openServiceMonitorSpool(ctx, dir)
	if err != nil {
		return nil, err
	}
	if err = spool.promote(ctx, scope); err != nil {
		_ = spool.close()
		return nil, err
	}
	return spool, nil
}
