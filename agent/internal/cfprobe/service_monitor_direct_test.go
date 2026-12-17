//go:build linux && (amd64 || arm64)

package cfprobe

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestMonitorDirectPublicWorker(t *testing.T) {
	endpoint := os.Getenv("FABLE_TEST_MONITOR_DIRECT_ENDPOINT")
	if endpoint == "" {
		t.Skip("requires full local Worker")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	now := time.Now().Add(-3 * time.Second)
	node, secret := os.Getenv("FABLE_TEST_MONITOR_NODE"), os.Getenv("FABLE_TEST_MONITOR_SECRET")
	session := serviceMonitorSession{Scope: serviceMonitorScope{Endpoint: endpoint + "/update/monitors", Node: node}, Secret: secret, UserAgent: "local-test"}
	client := realServiceMonitorClient()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	legacy, err := client.load(ctx, session)
	check(err)
	if legacy.Direct != nil {
		t.Fatal("old client was enlisted")
	}
	p, err := client.loadMonitorPlan(ctx, session, true)
	check(err)
	if p.Direct == nil || len(p.Tasks) != 1 {
		t.Fatalf("unexpected plan %+v", p)
	}
	cfg := Config{WorkerURL: "https://local.invalid/update", ServerID: node, Secret: secret, ReportInterval: 60, OfflineHistoryMode: "on"}
	scope := serviceMonitorSpoolScope(serviceMonitorSessionFor(cfg))
	dir := t.TempDir()
	open := func() directMonitorSpool {
		q, err := openServiceMonitorSessionSpool(ctx, dir, scope)
		check(err)
		return q.(directMonitorSpool)
	}
	q := open()
	defer func() { q.close() }()
	qualifiedMode := monitorDirectPlanMode(ctx, q)
	if qualifiedMode != "2" {
		t.Fatalf("real fixture spool did not qualify: %s", qualifiedMode)
	}
	p, err = client.loadMonitorPlanMode(ctx, session, qualifiedMode)
	check(err)
	if p.Direct == nil || len(p.Tasks) != 1 {
		t.Fatalf("qualified network plan missing: %+v", p)
	}

	epochs, err := q.syncDirectEpochs(ctx, scope, p.Direct.Epochs)
	check(err)
	probe := p.Tasks[0]
	ok, err := q.reserveDirectProbe(ctx, scope, probe, now.UnixMilli())
	check(err)
	if !ok {
		t.Fatal("first valid reserve rejected")
	}
	tk := now.Add(-20 * time.Minute).Truncate(serviceMonitorHistoryWindow)
	epoch := monitorDirectOwner(epochs, tk.UnixMilli())
	if epoch == 0 {
		t.Fatal("missing D1 owner")
	}
	mk := func(at time.Time, ms int64) serviceMonitorResult {
		return serviceMonitorResult{serviceMonitorResultKey: serviceMonitorResultKey{ID: probe.ID, Revision: probe.Revision, CheckedAt: at.UnixMilli()},
			OK: true, Latency: &ms, Code: "ok", serviceMonitorICMPStats: &serviceMonitorICMPStats{PacketsSent: 3, PacketsLost: 1}}
	}
	hist := []serviceMonitorResult{mk(tk.Add(120*time.Second), 20), mk(tk.Add(125*time.Second), 30)}
	live := mk(now, 11)
	check(q.put(ctx, scope, hist[0], true, now))
	check(q.put(ctx, scope, hist[1], true, now))
	check(q.put(ctx, scope, live, true, now))
	if _, err := client.sendLane(ctx, session, hist, true); err == nil {
		t.Fatal("ordinary legacy accepted exclusively owned samples")
	}
	if pending, err := q.pending(ctx, scope, now, now.UnixMilli()); err != nil || len(pending) != 0 {
		t.Fatalf("old lane overlap %v %v", pending, err)
	}
	agent := &Agent{cfg: cfg, version: "1.1.5r"}
	r := newReportTransport(agent)
	first, err := q.pendingDirect(ctx, scope, now)
	check(err)
	if len(first) != 2 {
		t.Fatalf("first bucket size %d", len(first))
	}
	agent.monitorDirect.stage(scope, first, epoch, []serviceMonitorResult{live}, epoch)
	body, _, err := agent.buildReportBodyForConfig(cfg, Metrics{CPU: "17"}, now.Add(-time.Second))
	check(err)
	frame := agent.monitorDirect.attach(cfg, now.Add(-3*time.Minute), body)
	conn, _, _, _, err := r.dialEndpoint(ctx, endpoint+"/update")
	check(err)
	defer conn.Close()
	_, err = r.waitHello(conn)
	check(err)
	check(conn.WriteText(frame, time.Second))
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	seenMetrics := false
	seenDirect := false
	for i := 0; i < 5; i++ {
		raw, _, err := conn.ReadDataMessage()
		check(err)
		var ack wsServerFrame
		check(json.Unmarshal(raw, &ack))
		if ack.Type == "ack" {
			seenMetrics = true
		}
		if ack.Type == "monitor_inline_ack" {
			if !seenMetrics || ack.MonitorDirectArchive == "" || ack.MonitorDirectPreview == "" {
				t.Fatalf("unexpected WSS packet: %+v", ack)
			}
			seenDirect = true
			break // deliberately lose ACK and reopen the actual SQLite file.
		}
	}
	if !seenDirect {
		t.Fatal("missing direct WSS receipt")
	}
	check(q.close())
	q = open()
	if ok, err := q.reserveDirectProbe(ctx, scope, probe, now.Add(time.Second).UnixMilli()); err != nil || ok {
		t.Fatalf("restart lost scheduling spacing: %v %v", ok, err)
	}
	retryRows, err := q.pendingDirect(ctx, scope, now)
	check(err)
	if len(retryRows) != 2 {
		t.Fatal("missing receipt released persisted queue")
	}
	agent.monitorDirect.clear()
	agent.monitorDirect.stage(scope, retryRows, epoch, []serviceMonitorResult{mk(now.Add(time.Millisecond), 12)}, epoch)
	body, _, err = agent.buildReportBodyForConfig(cfg, Metrics{CPU: "18"}, now)
	check(err)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint+"/update", bytes.NewReader(agent.monitorDirect.attach(cfg, now, body)))
	check(err)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Agent-Version", "1.1.5r")
	res, err := client.http.Do(req)
	check(err)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("ordinary HTTP report status %d", res.StatusCode)
	}
	agent.monitorDirect.ack(cfg, "0:invalid:2", res.Header.Get(monitorDirectPreviewAckHeader))
	if arch, _, _ := agent.monitorDirect.confirmed(scope); len(arch) != 0 {
		t.Fatal("unmatched archive receipt cleared data")
	}
	agent.monitorDirect.ack(cfg, res.Header.Get(monitorDirectAckHeader), res.Header.Get(monitorDirectPreviewAckHeader))
	saved, _, _ := agent.monitorDirect.confirmed(scope)
	if len(saved) != 2 {
		t.Fatalf("missing full HTTP receipt: %+v", res.Header)
	}
	check(q.acknowledge(ctx, scope, saved, serviceMonitorReceipt{Accepted: resultKeys(saved)}))
	if left, err := q.pendingDirect(ctx, scope, now); err != nil || len(left) != 0 {
		t.Fatalf("valid full receipt did not drain the closed bucket: %v %v", left, err)
	}
	// Retrying the same latest observation after a lost preview receipt must
	// not discard either member of the accumulated shared observation ring.
	time.Sleep(15 * time.Millisecond)
	again := time.Now()
	agent.monitorDirect.clear()
	agent.monitorDirect.stage(scope, nil, 0, []serviceMonitorResult{mk(now.Add(time.Millisecond), 12)}, epoch)
	body, _, err = agent.buildReportBodyForConfig(cfg, Metrics{CPU: "19"}, again)
	check(err)
	req, err = http.NewRequestWithContext(ctx, http.MethodPost, endpoint+"/update", bytes.NewReader(agent.monitorDirect.attach(cfg, again, body)))
	check(err)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Agent-Version", "1.1.5r")
	res, err = client.http.Do(req)
	check(err)
	defer res.Body.Close()
	if (agent.monitorDirect.preview.ID == "" || res.Header.Get(monitorDirectPreviewAckHeader) != agent.monitorDirect.preview.ID) || res.StatusCode != http.StatusOK {
		t.Fatalf("same observation preview retry not confirmed: status %d", res.StatusCode)
	}

}

func TestMonitorDirectRollbackSlotKeepsBothSpoolLanes(t *testing.T) {
	ctx := context.Background()
	const scope = "local"
	dir := t.TempDir()
	open := func() directMonitorSpool {
		t.Helper()
		q, err := openServiceMonitorSessionSpool(ctx, dir, scope)
		if err != nil {
			t.Fatal(err)
		}
		return q.(directMonitorSpool)
	}
	q := open()
	defer func() { q.close() }()
	start := time.UnixMilli(1800000000000)
	epochs := make([]monitorDirectEpoch, 128)
	for i := range epochs {
		epochs[i] = monitorDirectEpoch{Starts: start.Add(time.Duration(i) * serviceMonitorHistoryWindow).UnixMilli(), D1: i%2 == 0}
	}
	if a, err := q.syncDirectEpochs(ctx, scope, epochs[:127]); err != nil || len(a) != 127 {
		t.Fatalf("enrollment capacity: %d %v", len(a), err)
	}
	makeResult := func(stamp int64) serviceMonitorResult {
		return serviceMonitorResult{serviceMonitorResultKey: serviceMonitorResultKey{ID: "00000000-0000-0000-0000-000000000001", Revision: 1, CheckedAt: stamp}, Code: "timeout"}
	}
	archived, old := makeResult(epochs[126].Starts+1000), makeResult(epochs[127].Starts+1000)
	now := time.UnixMilli(epochs[127].Starts).Add(8 * time.Minute)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(q.put(ctx, scope, archived, true, now))
	if a, err := q.syncDirectEpochs(ctx, scope, epochs[127:]); err != nil || len(a) != 128 {
		t.Fatalf("reserved rollback denied: %d %v", len(a), err)
	}
	check(q.put(ctx, scope, old, true, now))
	check(q.close())
	q = open()
	rows, err := q.pendingDirect(ctx, scope, now)
	check(err)
	if len(rows) != 1 || rows[0].CheckedAt != archived.CheckedAt {
		t.Fatalf("rollback trapped former D1 result: %+v", rows)
	}
	check(q.acknowledge(ctx, scope, rows, serviceMonitorReceipt{Accepted: resultKeys(rows)}))
	rows, err = q.pending(ctx, scope, now, 0)
	check(err)
	if len(rows) != 1 || rows[0].CheckedAt != old.CheckedAt {
		t.Fatalf("legacy queue crossed ownership boundary: %+v", rows)
	}
}

func TestMonitorDirectAnnouncesQualifiedSpoolOrDrain(t *testing.T) {
	for _, tc := range []struct {
		name   string
		usable bool
		mode   string
	}{{"verified write", true, "2"}, {"unopenable SQLite", false, "drain"}} {
		t.Run(tc.name, func(t *testing.T) {
			requests := make(chan string, 4)
			fixture := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests <- r.Header.Get("X-Monitor-Blocks")
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte("{\"schema\":1,\"lease_seconds\":10,\"tasks\":[]}"))
			}))
			defer fixture.Close()
			a := &Agent{cfg: Config{WorkerURL: fixture.URL + "/update", ServerID: fixtureServiceMonitorNode, Secret: "sandbox", ReportInterval: 60, OfflineHistoryMode: "on"}}
			a.paths.ConfigDir = t.TempDir()
			if !tc.usable {
				if err := os.WriteFile(filepath.Join(a.paths.ConfigDir, "monitor-history.sqlite"), []byte("not SQLite"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithCancel(context.Background())
			ticks := make(chan time.Time, 4)
			done := make(chan struct{})
			go func() {
				defer close(done)
				a.runServiceMonitorsWith(ctx, serviceMonitorClient{http: fixture.Client()}, serviceMonitorProbeDeps{}, ticks, func() time.Duration { return 0 })
			}()
			defer func() { cancel(); <-done }()
			ticks <- time.Now()
			select {
			case got := <-requests:
				if got != tc.mode {
					t.Fatalf("capability %q, want %q", got, tc.mode)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("Agent did not fetch an ordinary plan")
			}
		})
	}
}

func TestMonitorDirectProofChecksCommittedWrite(t *testing.T) {
	ctx := context.Background()
	q, err := openServiceMonitorSpool(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer q.close()
	if got := monitorDirectPlanMode(ctx, q); got != "2" {
		t.Fatalf("healthy journal: %s", got)
	}
	if _, err = q.(*sqliteServiceMonitorSpool).db.ExecContext(ctx, "CREATE TRIGGER simulate_busy BEFORE UPDATE ON monitor_direct_writable BEGIN SELECT raise(ABORT,'fixture write failed'); END"); err != nil {
		t.Fatal(err)
	}
	if got := monitorDirectPlanMode(ctx, q); got != "drain" {
		t.Fatalf("readable but non-writable journal: %s", got)
	}
}
