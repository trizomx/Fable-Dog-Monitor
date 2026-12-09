//go:build !linux

package cfprobe

import (
	"context"
	"errors"
)

func findServiceNextTrace(context.Context) (string, error) {
	return "", errors.New("NextTrace installer only supports Linux")
}
