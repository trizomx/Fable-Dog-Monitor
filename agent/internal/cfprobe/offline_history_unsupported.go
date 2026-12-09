//go:build !linux || (!amd64 && !arm64)

package cfprobe

import "context"

const offlineHistorySupported = false

func (a *Agent) runOfflineHistory(context.Context) {}
