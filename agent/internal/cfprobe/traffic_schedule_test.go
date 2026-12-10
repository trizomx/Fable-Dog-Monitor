package cfprobe

import (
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
