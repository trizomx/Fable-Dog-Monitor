package cfprobe

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

func TestPreciseTrafficBoundary(t *testing.T) {
	for _, tc := range []struct {
		day         int
		clock, zone string
		year        int
		month       time.Month
		expected    string
	}{
		{31, "09:30:45", "Asia/Tokyo", 2028, time.February, "2028-02-29T00:30:45Z"},
		{31, "09:30:45", "Asia/Tokyo", 2028, time.March, "2028-03-31T00:30:45Z"},
		{8, "02:30:00", "America/New_York", 2026, time.March, "2026-03-08T07:30:00Z"},
		{1, "01:30:00", "America/New_York", 2026, time.November, "2026-11-01T05:30:00Z"},
	} {
		r, err := parseTrafficResetSchedule(tc.day, tc.clock, tc.zone)
		if err != nil {
			t.Fatal(err)
		}
		if got := monthlyTrafficBoundary(tc.year, tc.month, r).UTC().Format(time.RFC3339); got != tc.expected {
			t.Errorf("got %s want %s", got, tc.expected)
		}
	}
}

func TestPreciseTrafficPreservesLegacyTotalsThenResetsOnce(t *testing.T) {
	p := filepath.Join(t.TempDir(), "traffic.dat")
	r, err := parseTrafficResetSchedule(31, "08:00:30", "Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	reset := monthlyTrafficBoundary(2028, time.February, r)
	pre := reset.Add(-time.Second)
	if err := writeTrafficState(p, trafficState{Interface: "eth0", RXPrev: 100, TXPrev: 200, RXPeriod: 1000, TXPeriod: 2000, LastCheck: pre.Add(-time.Second).Unix(), PeriodStart: pre.AddDate(0, -1, 0).Unix()}); err != nil {
		t.Fatal(err)
	}
	check := func(at time.Time, rx, tx, wantRX, wantTX uint64) trafficState {
		t.Helper()
		st, err := calcPreciseTraffic(p, NetBytes{RX: rx, TX: tx}, r, "eth0", at)
		if err != nil || st.RXPeriod != wantRX || st.TXPeriod != wantTX {
			t.Fatalf("got %+v %v, want %d/%d", st, err, wantRX, wantTX)
		}
		return st
	}
	check(pre, 110, 220, 1010, 2020)
	s := check(reset, 120, 240, 0, 0)
	if s.PeriodStart != reset.Unix() || s.NextReset != monthlyTrafficBoundary(2028, time.March, r).Unix() {
		t.Fatalf("wrong reset bounds %+v", s)
	}
	check(reset.Add(time.Second), 130, 260, 10, 20)
	check(pre, 999, 999, 10, 20)
	check(reset.Add(2*time.Second), 140, 280, 20, 40)
}

func TestRecurringTrafficCalendarAndFixedDays(t *testing.T) {
	first := time.Date(2027, 1, 31, 12, 34, 56, 0, time.UTC)
	for _, tc := range []struct {
		mode     string
		interval int
		now      time.Time
		want     time.Time
	}{
		{"months", 1, time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 2, 28, 12, 34, 56, 0, time.UTC)},
		{"months", 1, time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 3, 31, 12, 34, 56, 0, time.UTC)},
		{"days", 30, time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 3, 2, 12, 34, 56, 0, time.UTC)},
		{"months", 3, time.Date(2027, 4, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 4, 30, 12, 34, 56, 0, time.UTC)},
	} {
		r, err := parseConfiguredTrafficSchedule(0, "", "", fmt.Sprintf("r1|%s|%d|UTC|%d", tc.mode, first.Unix(), tc.interval))
		if err != nil {
			t.Fatal(err)
		}
		_, n := r.bounds(tc.now)
		if !n.Equal(tc.want) {
			t.Fatalf("%s next %v, want %v", tc.mode, n, tc.want)
		}
	}
}

func TestOnceTrafficPersistsCompletionAndNeverCatchesUpUnarmed(t *testing.T) {
	first := time.Date(2027, 2, 2, 12, 0, 0, 0, time.UTC)
	r, err := parseConfiguredTrafficSchedule(0, "", "", fmt.Sprintf("r1|once|%d|UTC|0", first.Unix()))
	if err != nil {
		t.Fatal(err)
	}
	for _, arm := range []bool{false, true} {
		p := filepath.Join(t.TempDir(), "traffic.dat")
		if err := writeTrafficState(p, trafficState{Interface: "eth0", RXPrev: 100, RXPeriod: 1000, LastCheck: first.Unix() - 20}); err != nil {
			t.Fatal(err)
		}
		if arm {
			state, e := calcPreciseTraffic(p, NetBytes{RX: 110}, r, "eth0", first.Add(-time.Second))
			if e != nil || state.NextReset != first.Unix() || state.RXPeriod != 1010 {
				t.Fatalf("arm %+v %v", state, e)
			}
		}
		state, e := calcPreciseTraffic(p, NetBytes{RX: 200}, r, "eth0", first.Add(time.Second))
		if e != nil || state.NextReset != 0 {
			t.Fatalf("done %+v %v", state, e)
		}
		start := int64(0)
		total := uint64(1100)
		if arm {
			start = first.Unix()
			total = 0
		}
		if state.PeriodStart != start || state.RXPeriod != total {
			t.Fatalf("arm=%v done=%+v", arm, state)
		}
		// Simulate restart by reading the persisted state again with a new sample.
		state, e = calcPreciseTraffic(p, NetBytes{RX: 210}, r, "eth0", first.Add(2*time.Second))
		if e != nil || state.NextReset != 0 || state.PeriodStart != start || state.RXPeriod != total+10 {
			t.Fatalf("reopen %+v %v", state, e)
		}
	}
}
