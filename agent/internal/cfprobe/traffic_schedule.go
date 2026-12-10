package cfprobe

import (
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
	_ "time/tzdata" // Precise cycles also work on minimal images without zoneinfo installed.
)

var trafficZonePattern = regexp.MustCompile(`^(UTC|[A-Za-z_+-]+(/[A-Za-z0-9_+-]+)+)$`)

type trafficResetSchedule struct {
	day            int
	hour, min, sec int
	loc            *time.Location
	key            string
}

func parseTrafficResetSchedule(day int, clock, zone string) (*trafficResetSchedule, error) {
	if clock == "" && zone == "" {
		return nil, nil
	}
	if day < 1 || day > 31 || !trafficZonePattern.MatchString(zone) || len(zone) > 64 {
		return nil, fmt.Errorf("invalid traffic reset day or provider time zone")
	}
	parsed, err := time.Parse("15:04:05", clock)
	if err != nil || parsed.Format("15:04:05") != clock {
		return nil, fmt.Errorf("invalid traffic reset time")
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		return nil, fmt.Errorf("invalid traffic reset time zone: %w", err)
	}
	return &trafficResetSchedule{day: day, hour: parsed.Hour(), min: parsed.Minute(), sec: parsed.Second(),
		loc: loc, key: fmt.Sprintf("%d|%s|%s", day, clock, zone)}, nil
}

func monthlyTrafficBoundary(y int, m time.Month, r *trafficResetSchedule) time.Time {
	last := time.Date(y, m+1, 0, 0, 0, 0, 0, time.UTC).Day()
	d := r.day
	if d > last {
		d = last
	}
	wall := time.Date(y, m, d, r.hour, r.min, r.sec, 0, time.UTC)
	offsets := map[int]bool{}
	for _, h := range []time.Duration{-48, -24, 0, 24, 48} {
		_, offset := wall.Add(h * time.Hour).In(r.loc).Zone()
		offsets[offset] = true
	}
	var same, after []time.Time
	for offset := range offsets {
		candidate := wall.Add(-time.Duration(offset) * time.Second)
		local := candidate.In(r.loc)
		converted := time.Date(local.Year(), local.Month(), local.Day(), local.Hour(), local.Minute(), local.Second(), 0, time.UTC)
		if converted.Equal(wall) {
			same = append(same, candidate)
		}
		if converted.After(wall) {
			after = append(after, candidate)
		}
	}
	// Use the first occurrence on a repeated clock hour; for a gap the time moves forward by the gap.
	for _, group := range [][]time.Time{same, after} {
		if len(group) > 0 {
			sort.Slice(group, func(i, j int) bool { return group[i].Before(group[j]) })
			return group[0]
		}
	}
	return time.Date(y, m, d, r.hour, r.min, r.sec, 0, r.loc)
}

func (r *trafficResetSchedule) bounds(now time.Time) (time.Time, time.Time) {
	y, m, _ := now.In(r.loc).Date()
	this := monthlyTrafficBoundary(y, m, r)
	if now.Before(this) {
		return monthlyTrafficBoundary(y, m-1, r), this
	}
	return this, monthlyTrafficBoundary(y, m+1, r)
}

func calcPreciseTraffic(path string, current NetBytes, rule *trafficResetSchedule, iface string, now time.Time) (trafficState, error) {
	st := readTrafficState(path)
	if st.Interface != iface {
		st = trafficState{}
	}
	previous, next := rule.bounds(now)
	same := st.ScheduleKey == rule.key && st.NextReset > 0
	if st.LastCheck > 0 && now.Unix() < st.LastCheck {
		// Do not double count on an NTP step backwards.
		return st, nil
	}
	if st.LastCheck == 0 {
		st.PeriodStart = previous.Unix()
	} else if same && now.Unix() >= st.NextReset {
		// The aggregate delta can cross the boundary (or an Agent outage). Take a new
		// baseline instead of charging an unidentifiable part of the old period to the new one.
		st.RXPeriod, st.TXPeriod = 0, 0
		st.PeriodStart = previous.Unix()
	} else {
		// On the first sample after enabling/editing a rule, keep the existing totals;
		// the chosen new boundary takes effect the next time it is reached.
		st.RXPeriod += counterDelta(st.RXPrev, current.RX)
		st.TXPeriod += counterDelta(st.TXPrev, current.TX)
	}
	st.RXPrev, st.TXPrev = current.RX, current.TX
	st.LastCheck, st.Interface = now.Unix(), iface
	st.ScheduleKey, st.NextReset = rule.key, next.Unix()
	return st, writeTrafficState(path, st)
}

func trafficReleaseSupported(version string) bool {
	v := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(version)), "v")
	return len(v) == 6 && strings.HasPrefix(v, "1.1.5") && v[5] >= 'n' && v[5] <= 'z'
}
