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
		delay, code, counts := serviceNextTraceLatency([]byte(tc.r), target, "tcp")
		if delay != tc.delay || code != tc.code || counts != nil {
			t.Errorf("got %s %s, want %s %s for %s", delay, code, tc.delay, tc.code, tc.r)
		}
	}
}

func TestServiceMonitorNextTraceLossOnlyFromCompleteDestinationRound(t *testing.T) {
	target := netip.MustParseAddr("1.1.1.1")
	report := `{"schema_version":1,"end_reason":"completed","protocol":"tcp","resolved_ip":"1.1.1.1","path_end":{"hop":2,"reason":"destination_reached"},"stats":[{"ttl":1,"ip":"192.168.4.1","snt":2,"received":1,"avg_ms":1},{"ttl":2,"ip":"1.1.1.1","snt":2,"received":1,"avg_ms":23.6}]}`
	for _, tc := range []struct {
		name, report, code string
		lost               int // -1 represents missing data.
	}{
		{"one of two lost", report, "ok", 1},
		{"real zero", strings.Replace(report, `"received":1,"avg_ms":23.6`, `"received":2,"avg_ms":23.6`, 1), "ok", 0},
		{"incomplete round", strings.Replace(report, `"snt":2,"received":1,"avg_ms":23.6`, `"snt":1,"received":1,"avg_ms":23.6`, 1), "ok", -1},
		{"ambiguous responder", strings.Replace(report, `{"ttl":2,"ip":"1.1.1.1"`, `{"ttl":2,"ip":"1.0.0.1","snt":1,"received":1,"avg_ms":22},{"ttl":2,"ip":"1.1.1.1"`, 1), "ok", -1},
		{"not the destination", strings.Replace(report, "destination_reached", "max_hops", 1), "trace_no_destination", -1},
		{"interrupted", strings.Replace(report, "completed", "interrupted", 1), "trace_unavailable", -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, code, counts := serviceNextTraceLatency([]byte(tc.report), target, "tcp")
			if code != tc.code {
				t.Fatalf("got %q, want %q", code, tc.code)
			}
			if tc.lost < 0 {
				if counts != nil {
					t.Fatalf("unexpected counts: %+v", counts)
				}
			} else if counts == nil || counts.PacketsSent != 2 || counts.PacketsLost != tc.lost {
				t.Fatalf("unexpected counts: %+v", counts)
			}
		})
	}
}
