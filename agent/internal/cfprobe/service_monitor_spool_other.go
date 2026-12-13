//go:build !linux || (!amd64 && !arm64)

package cfprobe

import (
	"context"
	"errors"
)

func openServiceMonitorSpool(context.Context, string) (serviceMonitorSpool, error) {
	return nil, errors.New("service monitor history is unavailable on this platform")
}
