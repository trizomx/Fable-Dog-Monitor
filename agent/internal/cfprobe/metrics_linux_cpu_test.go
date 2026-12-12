//go:build linux

package cfprobe

import (
	"testing"
	"time"
)

func TestLinuxCPUUsesMeasuredStartupWindow(t *testing.T) {
	state := linuxCPUSampler{}
	now := time.Unix(123, 0)
	start := now
	samples := []cpuTimes{
		{Total: 300, Idle: 200},
		{Total: 310, Idle: 208},
		{Total: 320, Idle: 208},
		{Total: 321, Idle: 207}, // Counter reset: retain the last valid reading.
		{Total: 332, Idle: 218}, // Fully idle after the new baseline.
	}
	read := func() (cpuTimes, bool) {
		if len(samples) == 0 {
			return cpuTimes{}, false
		}
		v := samples[0]
		samples = samples[1:]
		return v, true
	}
	readNow := func() time.Time { return now }
	waits := 0
	sleep := func(d time.Duration) { waits++; now = now.Add(d) }
	got, ok := state.read(read, readNow, sleep)
	if !ok || got != 20 || now.Sub(start) != linuxCPUWindow {
		t.Fatalf("startup sample = %v, %v after %s", got, ok, now.Sub(start))
	}
	// A timer or config wake within that window must not consume the baseline.
	if got, ok := state.read(read, readNow, sleep); !ok || got != 20 || len(samples) != 3 {
		t.Fatalf("rapid read = %v, %v (%d unread samples)", got, ok, len(samples))
	}
	for _, want := range []float64{100, 100, 0} {
		now = now.Add(linuxCPUWindow)
		if got, ok := state.read(read, readNow, sleep); !ok || got != want {
			t.Fatalf("later sample = %v, %v; want %v", got, ok, want)
		}
	}
	if waits != 1 {
		t.Fatalf("only startup should wait: %d waits", waits)
	}
}

func TestLinuxCPURejectsInvalidStartupDelta(t *testing.T) {
	state := linuxCPUSampler{}
	now := time.Unix(123, 0)
	samples := []cpuTimes{{Total: 300, Idle: 200}, {Total: 299, Idle: 198}, {Total: 309, Idle: 206}}
	read := func() (cpuTimes, bool) {
		v := samples[0]
		samples = samples[1:]
		return v, true
	}
	readNow := func() time.Time { return now }
	sleep := func(d time.Duration) { now = now.Add(d) }
	if got, ready := state.read(read, readNow, sleep); ready {
		t.Fatalf("invalid startup sample reported as ready: %v", got)
	}
	now = now.Add(linuxCPUWindow)
	if got, ready := state.read(read, readNow, sleep); !ready || got != 20 {
		t.Fatalf("did not recover from new baseline: %v, %v", got, ready)
	}
}
