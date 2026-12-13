//go:build linux && (amd64 || arm64)

package cfprobe

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestServiceMonitorSpoolKeepsBacklogAfterRestartAndFiltersReceipts(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	session := serviceMonitorSession{Scope: serviceMonitorScope{Endpoint: "https://local.invalid/update/monitors", Node: "node"}, Secret: "test-a"}
	key := serviceMonitorSpoolScope(session)
	now := time.Now().Truncate(5 * time.Minute)
	makeResult := func(at time.Time) serviceMonitorResult {
		v := int64(9)
		return serviceMonitorResult{
			serviceMonitorResultKey: serviceMonitorResultKey{ID: "task", Revision: 1, CheckedAt: at.UnixMilli()}, OK: true, Latency: &v, Code: "ok",
		}
	}
	a, b, c := makeResult(now.Add(-2*time.Hour)), makeResult(now.Add(-2*time.Hour+time.Minute)), makeResult(now.Add(-119*time.Minute+5*time.Second))
	q, err := openServiceMonitorSpool(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if err = q.put(ctx, key, a, false, now); err != nil {
		t.Fatal(err)
	}
	if err = q.promote(ctx, key); err != nil {
		t.Fatal(err)
	}
	for _, r := range []serviceMonitorResult{b, c, c} {
		if err = q.put(ctx, key, r, true, now); err != nil {
			t.Fatal(err)
		}
	}
	if err = q.close(); err != nil {
		t.Fatal(err)
	}
	q, err = openServiceMonitorSpool(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer q.close()
	session.Secret = "test-b"
	if wrong, err := q.pending(ctx, serviceMonitorSpoolScope(session), now, 0); err != nil || len(wrong) != 0 {
		t.Fatalf("cross-credential replay: %v %v", wrong, err)
	}
	got, err := q.pending(ctx, key, now, 0)
	if err != nil || len(got) != 3 || got[0].CheckedAt != a.CheckedAt {
		t.Fatalf("reopened: %v %v", got, err)
	}
	forged := serviceMonitorResultKey{ID: "task", Revision: 2, CheckedAt: b.CheckedAt}
	if err = q.acknowledge(ctx, key, got, serviceMonitorReceipt{Accepted: []serviceMonitorResultKey{a.serviceMonitorResultKey, forged}}); err != nil {
		t.Fatal(err)
	}
	got, err = q.pending(ctx, key, now, 0)
	if err != nil || len(got) != 2 || got[0].CheckedAt != b.CheckedAt {
		t.Fatalf("after ACK: %v %v", got, err)
	}
	if got, err = q.pending(ctx, key, now, b.CheckedAt+1); err != nil || len(got) != 1 || got[0].CheckedAt != c.CheckedAt {
		t.Fatalf("floor: %v %v", got, err)
	}
}

// Driven by the bundled Worker in local workerd with actual D1 and SQLite DO.
func TestServiceMonitorReplayWorkerd(t *testing.T) {
	endpoint := os.Getenv("FABLE_TEST_MONITOR_ENDPOINT")
	if endpoint == "" {
		t.Skip("local Worker fixture not configured")
	}
	node := os.Getenv("FABLE_TEST_MONITOR_NODE")
	secret := os.Getenv("FABLE_TEST_MONITOR_SECRET")
	realNowMS, err := strconv.ParseInt(os.Getenv("FABLE_TEST_MONITOR_NOW"), 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	now := time.UnixMilli(realNowMS)
	session := serviceMonitorSession{Scope: serviceMonitorScope{Endpoint: strings.TrimRight(endpoint, "/") + "/update/monitors", Node: node}, Secret: secret, UserAgent: "Fable monitor local fixture"}
	ctx := context.Background()
	client := serviceMonitorClient{http: &http.Client{Timeout: 10 * time.Second}}
	plan, err := client.load(ctx, session)
	if err != nil || plan.HistoryReplay != 1 || plan.OfflineGraceSeconds != 10800 || len(plan.Tasks) != 3 {
		t.Fatalf("plan=%+v err=%v", plan, err)
	}
	makeResult := func(task serviceMonitorTask, at time.Time, delay int64) serviceMonitorResult {
		r := serviceMonitorResult{serviceMonitorResultKey: serviceMonitorResultKey{ID: task.ID, Revision: task.Revision, CheckedAt: at.UnixMilli()}, OK: true, Latency: &delay, Code: "ok"}
		if task.Kind != "tcp" {
			r.serviceMonitorICMPStats = &serviceMonitorICMPStats{PacketsSent: 2, PacketsLost: 1}
		}
		return r
	}
	var live, history []serviceMonitorResult
	start := now.Add(-2 * time.Hour).Truncate(serviceMonitorHistoryWindow).Add(time.Minute)
	for _, task := range plan.Tasks {
		live = append(live, makeResult(task, now, 25))
		history = append(history, makeResult(task, start, 88), makeResult(task, start.Add(time.Minute), 99))
	}
	scope := serviceMonitorSpoolScope(session)
	dir := t.TempDir()
	q, err := openServiceMonitorSpool(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, sample := range history {
		if err = q.put(ctx, scope, sample, true, now); err != nil {
			t.Fatal(err)
		}
	}
	if err = q.close(); err != nil {
		t.Fatal(err)
	}
	q, err = openServiceMonitorSpool(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer q.close()
	if response, err := client.send(ctx, session, live); err != nil || len(response.Accepted) != 3 {
		t.Fatalf("live ACK=%+v err=%v", response, err)
	}
	batch, err := q.pending(ctx, scope, now, plan.ReplayFloorMS)
	if err != nil || len(batch) != 6 {
		t.Fatalf("pending=%+v err=%v", batch, err)
	}
	if receipt, err := client.send(ctx, session, history[:1]); err != nil || len(receipt.Rejected) != 1 {
		t.Fatalf("old samples cannot use live: %+v %v", receipt, err)
	}
	first, err := client.sendLane(ctx, session, batch, true)
	if err != nil || len(first.Accepted) != 6 {
		t.Fatalf("first replay ACK=%+v err=%v", first, err)
	}
	retry, err := client.sendLane(ctx, session, batch, true)
	if err != nil || len(retry.Accepted) != 6 {
		t.Fatalf("retry replay ACK=%+v err=%v", retry, err)
	}
	if err = q.acknowledge(ctx, scope, batch, retry); err != nil {
		t.Fatal(err)
	}
	if pending, err := q.pending(ctx, scope, now, 0); err != nil || len(pending) != 0 {
		t.Fatalf("queue not drained: %+v %v", pending, err)
	}
}

func TestServiceMonitorCrashPreservesUnacknowledgedLiveStaging(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	now := time.Now().Truncate(time.Minute)
	scope := "fixture-same-identity"
	sample := func(at time.Time) serviceMonitorResult {
		v := int64(23)
		return serviceMonitorResult{serviceMonitorResultKey: serviceMonitorResultKey{ID: "task", Revision: 1, CheckedAt: at.UnixMilli()}, OK: true, Latency: &v, Code: "ok"}
	}
	old := sample(now.Add(-4 * time.Minute))
	pre, err := openServiceMonitorSessionSpool(ctx, dir, scope)
	if err != nil {
		t.Fatal(err)
	}
	if err = pre.put(ctx, scope, old, false, now); err != nil {
		t.Fatal(err)
	}
	if err = pre.close(); err != nil {
		t.Fatal(err)
	}
	j, err := openServiceMonitorSessionSpool(ctx, dir, scope)
	if err != nil {
		t.Fatal(err)
	}
	defer j.close()
	first, current := sample(now.Add(-30*time.Second)), sample(now)
	for _, r := range []serviceMonitorResult{first, current} {
		if err = j.put(ctx, scope, r, false, now); err != nil {
			t.Fatal(err)
		}
	}
	if err = j.acknowledge(ctx, scope, []serviceMonitorResult{current}, serviceMonitorReceipt{Accepted: []serviceMonitorResultKey{current.serviceMonitorResultKey}}); err != nil {
		t.Fatal(err)
	}
	got, err := j.pending(ctx, scope, now.Add(3*time.Minute), 0)
	if err != nil || len(got) != 1 || got[0].CheckedAt != old.CheckedAt {
		t.Fatalf("unacked pre-crash sample was not preserved, or healthy coalescing changed: %+v %v", got, err)
	}
}

func TestServiceMonitorPacketCountsSurviveMixedQueueRestart(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	now := time.Now().Truncate(serviceMonitorHistoryWindow)
	q, err := openServiceMonitorSpool(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	for i, id := range []string{"icmp", "tcp", "nexttrace"} {
		at := now.Add(-9 * time.Minute).Add(time.Duration(i) * time.Second).UnixMilli()
		ms := int64(9)
		r := serviceMonitorResult{serviceMonitorResultKey: serviceMonitorResultKey{ID: id, Revision: 1, CheckedAt: at}, OK: true, Latency: &ms, Code: "ok"}
		switch id {
		case "icmp":
			r.serviceMonitorICMPStats = &serviceMonitorICMPStats{PacketsSent: 2, PacketsLost: 1}
		case "nexttrace":
			r.serviceMonitorICMPStats = &serviceMonitorICMPStats{PacketsSent: 2, PacketsLost: 0}
		}
		if err = q.put(ctx, "scope", r, true, now); err != nil {
			t.Fatal(err)
		}
	}
	if err = q.close(); err != nil {
		t.Fatal(err)
	}
	q, err = openServiceMonitorSpool(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer q.close()
	got, err := q.pending(ctx, "scope", now, 0)
	if err != nil || len(got) != 3 {
		t.Fatalf("cannot drain mixed queue: %+v %v", got, err)
	}
	for _, r := range got {
		body, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		switch r.ID {
		case "tcp":
			if r.serviceMonitorICMPStats != nil || strings.Contains(string(body), "packets_") {
				t.Fatalf("TCP must omit packet counters: %s", body)
			}
		case "icmp":
			if r.serviceMonitorICMPStats == nil || r.PacketsSent != 2 || r.PacketsLost != 1 {
				t.Fatalf("wrong ICMP: %s", body)
			}
		case "nexttrace":
			if r.serviceMonitorICMPStats == nil || r.PacketsSent != 2 || r.PacketsLost != 0 {
				t.Fatalf("wrong NextTrace: %s", body)
			}
		}
	}
}
