package cfprobe

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

func TestExpiryTrafficConfirmationIsRequiredAndSurvivesReboot(t *testing.T) {
	const rev = "11111111111111111111111111111111"
	first := time.Date(2027, 2, 2, 10, 9, 8, 0, time.UTC).Unix()
	next := first + 30*86400
	p := filepath.Join(t.TempDir(), "traffic.dat")
	st := trafficState{RXPrev: 100, RXPeriod: 800, LastCheck: first - 20, Interface: "eth0"}
	if e := writeTrafficState(p, st); e != nil {
		t.Fatal(e)
	}
	checked := func(at, n, d int64, rx uint64, rev string) trafficState {
		t.Helper()
		r, e := parseTrafficRule(0, "", "", "", fmt.Sprintf("e1|%s|%d|%d", rev, n, d))
		if e != nil {
			t.Fatal(e)
		}
		result, e := calcPreciseTraffic(p, NetBytes{RX: rx}, r, "eth0", time.Unix(at, 0))
		if e != nil {
			t.Fatal(e)
		}
		return result
	}
	armed := checked(first-1, first, 0, 110, rev)
	if armed.RXPeriod != 810 || armed.FollowArmed != first {
		t.Fatalf("arming changed totals: %+v", armed)
	}
	snapshot := checked(first, first, 0, 120, rev)
	if snapshot.RXPeriod != 820 || snapshot.PeriodStart != 0 || snapshot.FollowSnapshotAt != first {
		t.Fatalf("cleared without Worker: %+v", snapshot)
	}
	applied := checked(first+3, next, first, 150, rev)
	if applied.RXPeriod != 30 || applied.PeriodStart != first || applied.FollowArmed != next {
		t.Fatalf("lost unsettled traffic or renewal: %+v", applied)
	}
	resumed := checked(first+4, next, first, 160, rev)
	if resumed.RXPeriod != 40 || resumed.PeriodStart != first {
		t.Fatalf("duplicate reset: %+v", resumed)
	}
	// Manual edit changes revision and never applies that revoked previous boundary.
	edited := checked(first+5, next+86400, first, 170, "22222222222222222222222222222222")
	if edited.RXPeriod != 50 || edited.PeriodStart != 0 || edited.FollowArmed != next+86400 {
		t.Fatalf("old revision applied: %+v", edited)
	}
}

func TestExpiryTrafficNeverReplaysUnarmedBoundary(t *testing.T) {
	const rev = "11111111111111111111111111111111"
	first := time.Date(2027, 2, 2, 10, 9, 8, 0, time.UTC).Unix()
	for _, tc := range []struct {
		next  int64
		armed bool
	}{{0, false}, {0, true}, {first + 86400, false}} {
		p := filepath.Join(t.TempDir(), "traffic.dat")
		st := trafficState{RXPrev: 100, RXPeriod: 800, LastCheck: first - 20, Interface: "eth0"}
		if e := writeTrafficState(p, st); e != nil {
			t.Fatal(e)
		}
		apply := func(n, d, at int64, rx uint64) trafficState {
			t.Helper()
			r, e := parseTrafficRule(0, "", "", "", fmt.Sprintf("e1|%s|%d|%d", rev, n, d))
			if e != nil {
				t.Fatal(e)
			}
			x, e := calcPreciseTraffic(p, NetBytes{RX: rx}, r, "eth0", time.Unix(at, 0))
			if e != nil {
				t.Fatal(e)
			}
			return x
		}
		if tc.armed {
			apply(first, 0, first-1, 105)
		}
		got := apply(tc.next, first, first+10, 130)
		if tc.armed {
			if got.RXPeriod != 0 || got.PeriodStart != first || got.NextReset != 0 {
				t.Fatalf("paused renewal did not complete once: %+v", got)
			}
			again := apply(0, first, first+12, 150)
			if again.RXPeriod != 20 || again.PeriodStart != first {
				t.Fatalf("paused renewal reset again: %+v", again)
			}
		} else if got.RXPeriod != 830 || got.PeriodStart != 0 {
			t.Fatalf("unarmed historical boundary reset: %+v", got)
		}
	}
}
