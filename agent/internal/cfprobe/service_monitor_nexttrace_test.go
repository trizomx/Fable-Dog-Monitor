package cfprobe

import (
	"net/netip"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestServiceMonitorNextTraceProtocolFlags(t *testing.T) {
	ip := netip.MustParseAddr("2606:4700::1111")
	for _, tc := range []struct{ kind, flag string }{
		{"nexttrace_tcp", "--tcp"}, {"nexttrace_udp", "--udp"}, {"nexttrace_icmp", ""},
	} {
		args := serviceNextTraceArgs(tc.kind, ip, "443")
		if !slices.Contains(args, "-r") || !slices.Contains(args, "--json") || args[len(args)-1] != ip.String() {
			t.Fatalf("unsafe or invalid args %v", args)
		}
		if tc.flag == "" {
			if slices.Contains(args, "--tcp") || slices.Contains(args, "--udp") || slices.Contains(args, "--port") {
				t.Fatalf("unexpected transport/port in ICMP: %v", args)
			}
		} else if i := slices.Index(args, tc.flag); i < 0 || !slices.Equal(args[i+1:i+3], []string{"--port", "443"}) {
			t.Fatalf("missing transport/port: %v", args)
		}
	}
}

func TestServiceMonitorNextTraceUsesOnlyDestinationLatency(t *testing.T) {
	target := netip.MustParseAddr("1.1.1.1")
	report := `{"schema_version":1,"end_reason":"completed","protocol":"tcp","resolved_ip":"1.1.1.1","path_end":{"hop":2,"reason":"destination_reached"},"stats":[{"ttl":1,"ip":"192.168.4.1","received":2,"avg_ms":1},{"ttl":2,"ip":"1.0.0.1","received":2,"avg_ms":555},{"ttl":2,"ip":"1.1.1.1","received":2,"avg_ms":23.6}]}`
	for _, tc := range []struct {
		r     string
		code  string
		delay time.Duration
	}{
		{report, "ok", 23600 * time.Microsecond},
		{strings.Replace(report, "23.6", "0", 1), "ok", 0},
		{strings.Replace(report, "destination_reached", "max_hops", 1), "trace_no_destination", 0},
		{strings.Replace(report, "1.1.1.1\",\"received\":2", "1.1.1.1\",\"received\":0", 1), "trace_no_destination", 0},
		{strings.Replace(report, "\"completed\"", "\"error\"", 1), "trace_unavailable", 0},
		{strings.Replace(report, "\"protocol\":\"tcp\"", "\"protocol\":\"udp\"", 1), "trace_unavailable", 0},
	} {
		delay, code := serviceNextTraceLatency([]byte(tc.r), target, "tcp")
		if delay != tc.delay || code != tc.code {
			t.Errorf("got %s %s, want %s %s for %s", delay, code, tc.delay, tc.code, tc.r)
		}
	}
}
