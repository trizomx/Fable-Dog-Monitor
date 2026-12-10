package cfprobe

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var trafficExpiryKeyPattern = regexp.MustCompile(`^e1\|[a-f0-9]{32}$`)

func parseTrafficRule(day int, clock, zone, recurrence, follow string) (*trafficResetSchedule, error) {
	if follow == "" {
		return parseConfiguredTrafficSchedule(day, clock, zone, recurrence)
	}
	fields := strings.Split(follow, "|")
	if len(fields) != 4 || day != 0 || clock != "" || zone != "" || recurrence != "" {
		return nil, fmt.Errorf("invalid traffic expiry config")
	}
	key := strings.Join(fields[:2], "|")
	n, e1 := strconv.ParseInt(fields[2], 10, 64)
	d, e2 := strconv.ParseInt(fields[3], 10, 64)
	if !trafficExpiryKeyPattern.MatchString(key) || e1 != nil || e2 != nil || n < 0 || d < 0 || n > 253402300799 || d > 253402300799 ||
		(n > 0 && n <= d) {
		return nil, fmt.Errorf("invalid traffic expiry boundary")
	}
	return &trafficResetSchedule{key: key, mode: "expiry", followNext: n, followDue: d}, nil
}

func nextTrafficCheckpoint(rule *trafficResetSchedule, st trafficState) int64 {
	if rule != nil && rule.mode == "expiry" {
		if st.FollowSnapshotAt == st.FollowArmed {
			return 0
		}
		if st.FollowArmed > 0 && st.LastCheck > st.FollowArmed {
			return st.LastCheck
		}
		return st.FollowArmed
	}
	return st.NextReset
}

func calcExpiryFollowTraffic(path string, current NetBytes, rule *trafficResetSchedule, iface string, now time.Time) (trafficState, error) {
	st := readTrafficState(path)
	same := st.ScheduleKey == rule.key
	if st.Interface != iface {
		if !same {
			st = trafficState{}
		} else {
			st.RXPrev, st.TXPrev = current.RX, current.TX
			st.FollowSnapshotAt, st.FollowSnapshotRX, st.FollowSnapshotTX = 0, 0, 0
		}
	}
	at := now.Unix()
	if st.LastCheck > at {
		return st, nil
	}
	if !same {
		st.PeriodStart, st.FollowArmed, st.FollowSnapshotAt, st.FollowSnapshotRX, st.FollowSnapshotTX = 0, 0, 0, 0, 0
	}
	if st.LastCheck > 0 {
		st.RXPeriod += counterDelta(st.RXPrev, current.RX)
		st.TXPeriod += counterDelta(st.TXPrev, current.TX)
	}
	if st.FollowArmed > 0 && at >= st.FollowArmed && st.FollowSnapshotAt != st.FollowArmed {
		// Capture a baseline, not a reset, while the control plane confirms.
		st.FollowSnapshotAt, st.FollowSnapshotRX, st.FollowSnapshotTX = st.FollowArmed, current.RX, current.TX
	}
	if st.FollowArmed > 0 && rule.followDue >= st.FollowArmed && rule.followDue > st.PeriodStart && rule.followDue <= at {
		st.RXPeriod, st.TXPeriod = 0, 0
		if st.FollowSnapshotAt == rule.followDue {
			st.RXPeriod = counterDelta(st.FollowSnapshotRX, current.RX)
			st.TXPeriod = counterDelta(st.FollowSnapshotTX, current.TX)
		}
		st.PeriodStart, st.FollowArmed, st.FollowSnapshotAt, st.FollowSnapshotRX, st.FollowSnapshotTX = rule.followDue, 0, 0, 0, 0
	}
	st.NextReset = 0
	if rule.followNext > at && rule.followNext > st.PeriodStart {
		st.NextReset = rule.followNext
		if st.FollowArmed == 0 {
			st.FollowArmed = rule.followNext
		}
	}
	st.ScheduleKey, st.LastCheck, st.Interface = rule.key, at, iface
	st.RXPrev, st.TXPrev = current.RX, current.TX
	return st, writeTrafficState(path, st)
}
