package cfprobe

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/netip"
	"os/exec"
	"strconv"
	"time"
)

func isNextTraceKind(kind string) bool {
	switch kind {
	case "nexttrace_tcp", "nexttrace_icmp", "nexttrace_udp":
		return true
	}
	return false
}

func nextTraceTargetKind(kind string) string {
	switch kind {
	case "nexttrace_tcp", "nexttrace_udp":
		return "tcp" // Same strict host:port parser; no TCP dial is performed.
	case "nexttrace_icmp":
		return "icmp"
	}
	return kind
}

const nextTraceProbeCount = 2

func serviceNextTraceArgs(kind string, ip netip.Addr, port string) []string {
	// Finite JSON report with no PTR or GeoIP lookups. Only a previously
	// validated, DNS-pinned numeric target ever reaches the executable.
	args := []string{"-r", "--json", "-q", strconv.Itoa(nextTraceProbeCount), "--max-hops", "30", "--timeout", "2000", "--no-rdns", "--data-provider", "disable-geoip", "--disable-mpls"}
	switch kind {
	case "nexttrace_tcp":
		args = append(args, "--tcp", "--port", port)
	case "nexttrace_udp":
		args = append(args, "--udp", "--port", port)
	}
	return append(args, ip.String())
}

type nextTraceLimitedOutput struct{ bytes.Buffer }

func (w *nextTraceLimitedOutput) Write(p []byte) (int, error) {
	if len(p) > (256<<10)-w.Len() {
		return 0, errors.New("NextTrace output limit")
	}
	return w.Buffer.Write(p)
}

func runServiceNextTrace(ctx context.Context, budget time.Duration, kind string, ip netip.Addr, port string) (time.Duration, string, *serviceMonitorICMPStats) {
	path, err := findServiceNextTrace(ctx)
	if err != nil {
		return 0, "trace_unavailable", nil
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	// Use a fixed locally installed binary, not PATH or a dashboard-provided command.
	cmd := exec.CommandContext(ctx, path, serviceNextTraceArgs(kind, ip, port)...)
	cmd.Dir = "/"
	// Do not inherit the Agent's keys, proxy variables, or per-user CLI config.
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/nonexistent", "XDG_CONFIG_HOME=/nonexistent", "LANG=C"}
	cmd.WaitDelay = time.Second
	var output nextTraceLimitedOutput
	cmd.Stdout = &output
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return 0, "timeout", nil
		}
		return 0, "trace_unavailable", nil
	}
	return serviceNextTraceLatency(output.Bytes(), ip, kind[len("nexttrace_"):])
}

func serviceNextTraceLatency(data []byte, target netip.Addr, protocol string) (time.Duration, string, *serviceMonitorICMPStats) {
	var report struct {
		Schema   int    `json:"schema_version"`
		End      string `json:"end_reason"`
		Protocol string `json:"protocol"`
		Resolved string `json:"resolved_ip"`
		PathEnd  *struct {
			Hop    int    `json:"hop"`
			Reason string `json:"reason"`
		} `json:"path_end"`
		Stats []struct {
			TTL      int      `json:"ttl"`
			IP       string   `json:"ip"`
			Sent     int      `json:"snt"`
			Received int      `json:"received"`
			Avg      *float64 `json:"avg_ms"`
		} `json:"stats"`
	}
	if json.Unmarshal(data, &report) != nil || report.Schema != 1 || report.End != "completed" || report.Protocol != protocol {
		return 0, "trace_unavailable", nil
	}
	ip, err := netip.ParseAddr(report.Resolved)
	if err != nil || ip.Unmap() != target.Unmap() {
		return 0, "trace_unavailable", nil
	}
	if report.PathEnd == nil || report.PathEnd.Reason != "destination_reached" || report.PathEnd.Hop < 1 || report.PathEnd.Hop > 30 {
		return 0, "trace_no_destination", nil
	}
	// A mixed responder TTL is not an unambiguous endpoint-loss sample.
	rowsAtDestination := 0
	for _, stat := range report.Stats {
		if stat.TTL == report.PathEnd.Hop && (stat.Sent > 0 || stat.Received > 0) {
			rowsAtDestination++
		}
	}
	for _, stat := range report.Stats {
		ip, err := netip.ParseAddr(stat.IP)
		if stat.TTL == report.PathEnd.Hop && err == nil && ip.Unmap() == target.Unmap() &&
			stat.Received > 0 && stat.Avg != nil && !math.IsNaN(*stat.Avg) && *stat.Avg >= 0 && *stat.Avg <= 10000 {
			var counts *serviceMonitorICMPStats
			// NextTrace folds timeouts into the sole identified responder.
			// Count only complete rounds; interrupted, inconsistent or mixed
			// rows must not produce an invented percentage.
			if rowsAtDestination == 1 && stat.Sent == nextTraceProbeCount && stat.Received <= stat.Sent {
				counts = &serviceMonitorICMPStats{PacketsSent: stat.Sent, PacketsLost: stat.Sent - stat.Received}
			}
			return time.Duration(math.Round(*stat.Avg * float64(time.Millisecond))), "ok", counts
		}
	}
	return 0, "trace_no_destination", nil
}
