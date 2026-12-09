//go:build !linux

package cfprobe

import "context"

func (a *Agent) startAgentUpgradeLane(context.Context) {}
