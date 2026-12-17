//go:build !linux

package cfprobe

import (
	"context"
	"errors"
)

func (a *Agent) startAgentUninstallLane(context.Context) {}

func runAgentUninstallCompletion([]string) error {
	return errors.New("managed Agent uninstall is supported only on paired Linux installations")
}
