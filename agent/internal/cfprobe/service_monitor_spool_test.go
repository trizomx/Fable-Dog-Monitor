//go:build linux && (amd64 || arm64)

package cfprobe

import (
	"bytes"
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

// Actual Agent envelope + WSS client -> Miniflare /update -> SQLite DO,
// then the same old block through the HTTP fallback entry point.
func TestMonitorInlineReplayWorkerd(t *testing.T) {
	endpoint := os.Getenv("FABLE_TEST_MONITOR_ENDPOINT")
	if endpoint == "" {
		t.Skip("local Worker fixture not configured")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	node, secret := os.Getenv("FABLE_TEST_MONITOR_NODE"), os.Getenv("FABLE_TEST_MONITOR_SECRET")
	nowMS, err := strconv.ParseInt(os.Getenv("FABLE_TEST_MONITOR_NOW"), 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	now := time.UnixMilli(nowMS)
	client := serviceMonitorClient{http: &http.Client{Timeout: 8 * time.Second}}
	requestSession := serviceMonitorSession{Scope: serviceMonitorScope{Endpoint: endpoint + "/update/monitors", Node: node}, Secret: secret, UserAgent: "local-test"}
	plan, err := client.load(ctx, requestSession)
	if err != nil || plan.HistoryInline != 1 || plan.HistoryReplay != 1 || plan.OfflineGraceSeconds != 10800 {
		t.Fatalf("plan=%+v: %v", plan, err)
	}
	cfg := Config{WorkerURL: "https://local.invalid/update", ServerID: node, Secret: secret, ReportInterval: 60, OfflineHistoryMode: "on"}
	scope := serviceMonitorSpoolScope(serviceMonitorSessionFor(cfg))
	agent := &Agent{cfg: cfg, version: "1.1.5r"}
	r := newReportTransport(agent)
	makeBatch := func(stamp time.Time, del int64) []serviceMonitorResult {
		var out []serviceMonitorResult
		for _, task := range plan.Tasks {
			res := serviceMonitorResult{serviceMonitorResultKey: serviceMonitorResultKey{ID: task.ID, Revision: task.Revision, CheckedAt: stamp.UnixMilli()}, Latency: &del, OK: true, Code: "ok"}
			if task.Kind != "tcp" {
				res.serviceMonitorICMPStats = &serviceMonitorICMPStats{PacketsSent: 2, PacketsLost: 1}
			}
			out = append(out, res)
		}
		return out
	}
	start := now.Add(-2 * time.Hour).Truncate(5 * time.Minute).Add(time.Minute)
	hist := append(makeBatch(start, 80), makeBatch(start.Add(time.Minute), 90)...)
	q, err := openServiceMonitorSpool(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer q.close()
	for _, result := range hist {
		if err = q.put(ctx, scope, result, true, now); err != nil {
			t.Fatal(err)
		}
	}
	hist, err = q.pending(ctx, scope, now, plan.ReplayFloorMS)
	if err != nil || len(hist) != 6 {
		t.Fatalf("history %d %v", len(hist), err)
	}
	agent.monitorInlineReplay.stage(scope, hist, now.Add(-3*time.Minute), now.Add(time.Minute))
	agent.monitorInlineReplay.stageLive(scope, makeBatch(now.Add(-time.Minute), 24), now.Add(-3*time.Minute), now.Add(time.Minute))
	body, _, err := agent.buildReportBodyForConfig(cfg, Metrics{CPU: "17"}, now.Add(-time.Second))
	if err != nil {
		t.Fatal(err)
	}
	frame := agent.monitorInlineReplay.attach(cfg, now.Add(-3*time.Minute), body)
	if len(frame) <= len(body) {
		t.Fatal("no staged data")
	}
	conn, _, _, _, err := r.dialEndpoint(ctx, endpoint+"/update")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err = r.waitHello(conn); err != nil {
		t.Fatal(err)
	}
	if err = conn.WriteText(frame, time.Second); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(4 * time.Second))
	seenLive := false
	for attempts := 0; attempts < 5; attempts++ {
		data, _, err := conn.ReadDataMessage()
		if err != nil {
			t.Fatal(err)
		}
		var a wsServerFrame
		if err = json.Unmarshal(data, &a); err != nil {
			t.Fatal(err)
		}
		if a.Type == "ack" {
			seenLive = true
		}
		if a.Type == "monitor_inline_ack" {
			if !seenLive || !a.MonitorLiveAccepted || a.MonitorReplayID != "" {
				t.Fatalf("unexpected WSS ack: %+v", a)
			}
			break // deliberately lose that receipt
		}
		if attempts == 4 {
			t.Fatal("monitor_inline_ack not received")
		}
	}
	if len(agent.monitorInlineReplay.confirmed(scope)) != 0 {
		t.Fatal("cannot acknowledge on send")
	}
	if repeated := agent.monitorInlineReplay.attach(cfg, now.Add(-2*time.Minute), body); !bytes.Equal(repeated, body) {
		t.Fatal("immediate retry unexpectedly emitted another monitoring request")
	}
	if !agent.monitorInlineReplay.releaseExpiredLive(scope, now) {
		t.Fatal("lost live receipt did not expire")
	}
	agent.monitorInlineReplay.stageLive(scope, makeBatch(now, 25), now, now.Add(time.Minute))
	body, _, err = agent.buildReportBodyForConfig(cfg, Metrics{CPU: "18"}, now)
	if err != nil {
		t.Fatal(err)
	}
	retry := agent.monitorInlineReplay.attach(cfg, now, body)
	// The loopback listener is HTTP; the Agent's pinned identity remains HTTPS.
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint+"/update", bytes.NewReader(retry))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Agent-Version", "1.1.5r")
	resp, err := client.http.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("POST status %d", resp.StatusCode)
	}
	agent.monitorInlineReplay.ackHTTP(cfg, resp.Header.Get(monitorLiveAckHeader), resp.Header.Get(monitorReplayAckHeader))
	ok := agent.monitorInlineReplay.confirmed(scope)
	if len(ok) != len(hist) {
		t.Fatalf("history ACK missing: status=%d %v %v", resp.StatusCode, resp.Header, ok)
	}
	if err = q.acknowledge(ctx, scope, ok, serviceMonitorReceipt{Accepted: resultKeys(ok)}); err != nil {
		t.Fatal(err)
	}
	if left, err := q.pending(ctx, scope, now, 0); err != nil || len(left) != 0 {
		t.Fatalf("spool: %v %v", left, err)
	}
}

func TestMonitorInlineDelayedAckSurvivesNewProbeAndDoesNotTimeOut(t *testing.T) {
	ctx := context.Background()
	now := time.Now().Truncate(time.Minute)
	cfg := Config{WorkerURL: "https://local.invalid/update", ServerID: "00000000-0000-0000-0000-000000000001", Secret: "local", ReportInterval: 60, OfflineHistoryMode: "on"}
	scope := serviceMonitorSpoolScope(serviceMonitorSessionFor(cfg))
	store, err := openServiceMonitorSpool(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.close()
	value := int64(17)
	makeResult := func(at time.Time) serviceMonitorResult {
		return serviceMonitorResult{serviceMonitorResultKey: serviceMonitorResultKey{ID: "00000000-0000-0000-0000-000000000002", Revision: 1, CheckedAt: at.UnixMilli()}, Latency: &value, OK: true, Code: "ok"}
	}
	first := makeResult(now)
	second := makeResult(now.Add(30 * time.Second))
	if err = store.put(ctx, scope, first, false, now); err != nil {
		t.Fatal(err)
	}
	if err = store.put(ctx, scope, first, true, now); err != nil {
		t.Fatal(err)
	}
	var mailbox monitorInlineReplay
	lease := now.Add(5 * time.Minute)
	mailbox.stageLive(scope, []serviceMonitorResult{first}, now, lease)
	if err = store.put(ctx, scope, second, false, now.Add(30*time.Second)); err != nil {
		t.Fatal(err)
	}
	mailbox.stageLive(scope, []serviceMonitorResult{second}, now.Add(60*time.Second), lease)
	var carried struct {
		Live inlineMonitorBatch `json:"monitor_live"`
	}
	frame := mailbox.attach(cfg, now.Add(time.Minute), []byte(`{"metrics":{"cpu":17}}`))
	if err = json.Unmarshal(frame, &carried); err != nil || len(carried.Live.Results) != 1 || carried.Live.Results[0].CheckedAt != first.CheckedAt {
		t.Fatalf("unsent first batch was overwritten: %s %v", frame, err)
	}
	mailbox.stageLive(scope, []serviceMonitorResult{second}, now.Add(90*time.Second), lease)
	pending, err := store.pending(ctx, scope, now.Add(3*time.Minute), 0)
	if err != nil || len(pending) != 2 || pending[0].CheckedAt != first.CheckedAt {
		t.Fatalf("SQLite lost unsettled sample: %v %v", pending, err)
	}
	mailbox.ackLive(cfg, carried.Live.ID, true)
	keys, healthy := mailbox.takeLive(scope)
	if !healthy || len(keys) != 1 || keys[0].CheckedAt != first.CheckedAt || mailbox.livePending() || mailbox.releaseExpiredLive(scope, now.Add(3*time.Minute)) {
		t.Fatalf("completed prior batch stayed armed: %v %v", keys, healthy)
	}
	if err = store.acknowledge(ctx, scope, keys, serviceMonitorReceipt{Accepted: resultKeys(keys)}); err != nil {
		t.Fatal(err)
	}
	pending, err = store.pending(ctx, scope, now.Add(3*time.Minute), 0)
	if err != nil || len(pending) != 1 || pending[0].CheckedAt != second.CheckedAt {
		t.Fatalf("new sample not preserved: %v %v", pending, err)
	}
}

func TestMonitorInlineSQLiteFailureLeavesLiveAvailableAndRecovers(t *testing.T) {
	ctx := context.Background()
	now := time.Now()
	spool, err := openServiceMonitorSpool(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer spool.close()
	db := spool.(*sqliteServiceMonitorSpool).db
	scope := "synthetic-scope"
	value := int64(21)
	sample := serviceMonitorResult{serviceMonitorResultKey: serviceMonitorResultKey{ID: "00000000-0000-0000-0000-000000000009", Revision: 1, CheckedAt: now.UnixMilli()}, Latency: &value, OK: true, Code: "ok"}
	if err = spool.put(ctx, scope, sample, false, now); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`CREATE TEMP TRIGGER fail_protection BEFORE UPDATE ON monitor_replay WHEN new.historical=1 BEGIN SELECT RAISE(ABORT,'synthetic storage I/O'); END`); err != nil {
		t.Fatal(err)
	}
	var mailbox monitorInlineReplay
	var q serviceMonitorQueue
	q.result = map[string]serviceMonitorResult{sample.ID: sample}
	if stageInlineMonitorLive(ctx, &mailbox, spool, scope, q.batch(), now, now, now.Add(time.Minute)) || mailbox.livePending() || len(q.batch()) != 1 {
		t.Fatal("failed SQLite write must leave the live sample exclusively available to legacy send")
	}
	if _, err = db.Exec(`DROP TRIGGER fail_protection`); err != nil {
		t.Fatal(err)
	}
	later := now.Add(2 * serviceMonitorLease)
	if !stageInlineMonitorLive(ctx, &mailbox, spool, scope, q.batch(), later, later, later.Add(time.Minute)) || !mailbox.livePending() {
		t.Fatal("inline could not resume after storage recovered")
	}
	mailbox.stage(scope, []serviceMonitorResult{sample}, later, later.Add(2*serviceMonitorHistoryWindow))
	if mailbox.historyTimedOut(scope, later) || !mailbox.historyTimedOut(scope, later.Add(serviceMonitorHistoryWindow)) {
		t.Fatal("healthy live with no historical receipt is not bounded")
	}
}
