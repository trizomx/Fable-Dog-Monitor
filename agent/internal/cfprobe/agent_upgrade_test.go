package cfprobe

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
)

const fixtureUpgradeID = "d207cedd-b681-40e3-a107-cf73e06a7575"

func TestAgentUpgradeTargetAndEndpointBoundaries(t *testing.T) {
	for _, target := range []string{"1.1.5h", "1.1.6g", "1.2.0g", "2.0.0g"} {
		if !newerAgentUpgradeVersion(target, "1.1.5g") {
			t.Fatalf("newer target rejected: %s", target)
		}
	}
	for _, bad := range []string{"1.1.5g", "1.1.5f", "1.0.99z", "v1.1.5h", "01.1.5h", "1.01.5h", "1.1.05h", "1.1.5h.1", "1.1.5H", "--help", "https://fake.invalid/a", "1.1.5h \n"} {
		if newerAgentUpgradeVersion(bad, "1.1.5g") {
			t.Fatalf("unsafe target: %q", bad)
		}
	}
	cfg := Config{WorkerURL: "https://Worker.example:443/route/update/", ServerID: fixtureServiceMonitorNode, Secret: "fixture-secret"}
	session := agentUpgradeSessionFor(cfg, "1.1.5g")
	if session.Scope.Endpoint != "https://worker.example/route/update/agent-upgrade" || session.Scope.Node != cfg.ServerID {
		t.Fatalf("wrong endpoint or node: %+v", session.Scope)
	}
	if agentUpgradeSessionFor(cfg, "1.1.5f").Scope.Endpoint != "" {
		t.Fatal("older version obtained upgrade support")
	}
	for _, bad := range []string{"http://worker.example/update", "https://x:y@worker.example/update", "https://worker.example/update?fake", "https://worker.example/update#fake", "https://worker.example/admin"} {
		cfg.WorkerURL = bad
		if agentUpgradeSessionFor(cfg, "1.1.5g").Scope.Endpoint != "" {
			t.Errorf("invalid endpoint accepted: %s", bad)
		}
	}
	now := time.Now()
	job := agentUpgradeJob{ID: fixtureUpgradeID, Target: "1.1.5h", Expires: now.Add(30 * time.Minute).UnixMilli(), State: "queued"}
	if !job.valid(now) {
		t.Fatal("valid job rejected")
	}
	for _, expires := range []int64{now.UnixMilli(), now.Add(2 * time.Hour).UnixMilli()} {
		job.Expires = expires
		if job.valid(now) {
			t.Fatal("bad expiry accepted")
		}
	}
}

func TestAgentUpgradeClaimsOnceAndOnlyTargetReportsAHealthyRestart(t *testing.T) {
	now := time.Now()
	job := agentUpgradeJob{ID: fixtureUpgradeID, Target: "1.1.5h", Expires: now.Add(30 * time.Minute).UnixMilli(), State: "queued"}
	enabled := false
	allowReceipt := false
	var requests, launched int
	var durable *agentUpgradeMarker
	outcome := ""
	var reports []string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.URL.Path != "/update/agent-upgrade" || r.URL.RawQuery != "" ||
			r.Header.Get("X-Server-ID") != fixtureServiceMonitorNode ||
			r.Header.Get("Authorization") != "Bearer fixture-secret" ||
			r.Header.Get("X-Agent-Upgrade-Enabled") != "1" {
			t.Errorf("wrong transport boundary: %v", r)
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Method == "GET" {
			_ = json.NewEncoder(w).Encode(map[string]any{"schema": 1, "job": job})
			return
		}
		var got map[string]any
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil || len(got) != 3 ||
			got["schema"] != float64(1) || got["id"] != job.ID {
			t.Errorf("invalid report: %+v (%v)", got, err)
		}
		state, _ := got["state"].(string)
		reports = append(reports, state+":"+r.Header.Get("X-Agent-Version"))
		if state == "running" && allowReceipt {
			job.State = "running"
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"schema": 1, "accepted": allowReceipt})
	}))
	defer server.Close()
	cfg := Config{WorkerURL: server.URL + "/update", ServerID: fixtureServiceMonitorNode, Secret: "fixture-secret"}
	source := &Agent{cfg: cfg, version: "1.1.5g"}
	target := &Agent{cfg: cfg, version: "1.1.5h"}
	client := serviceMonitorClient{http: server.Client()}
	local := agentUpgradeLocal{
		allowed: func() bool { return enabled },
		load: func() (*agentUpgradeMarker, error) {
			if durable == nil {
				return nil, nil
			}
			copy := *durable
			return &copy, nil
		},
		save: func(m agentUpgradeMarker) error { durable = &m; return nil },
		launch: func(_ context.Context, m agentUpgradeMarker) error {
			launched++
			if m.Job.ID != job.ID || m.Job.Target != "1.1.5h" || m.Source != "1.1.5g" ||
				durable.Phase != agentUpgradePhaseLaunched || job.State != "running" {
				t.Errorf("launch bypassed ACK or journal: %+v", m)
			}
			return nil
		},
		outcome: func(_ string) string { return outcome },
	}
	ctx := context.Background()
	source.stepAgentUpgrade(ctx, now, client, local)
	if requests != 0 || launched != 0 {
		t.Fatal("opted-out node accessed the Worker or executed an upgrade")
	}
	enabled = true
	source.stepAgentUpgrade(ctx, now, client, local)
	if launched != 0 || durable == nil || durable.Phase != agentUpgradePhasePrepared {
		t.Fatal("a refused ACK launched the upgrade")
	}
	allowReceipt = true
	source.stepAgentUpgrade(ctx, now, client, local)
	if launched != 1 {
		t.Fatal("did not launch exactly once after an accepted ACK")
	}
	// A process restarted at the original version must not launch again.
	restarted := &Agent{cfg: cfg, version: "1.1.5g"}
	restarted.agentUpgradeMetricsACK.Store(true)
	outcome = agentUpgradeOutcomeFinished
	restarted.stepAgentUpgrade(ctx, now, client, local)
	target.stepAgentUpgrade(ctx, now, client, local)
	if launched != 1 || len(reports) != 2 {
		t.Fatal("old process or target without ordinary receipt reported success")
	}
	target.agentUpgradeMetricsACK.Store(true)
	outcome = ""
	target.stepAgentUpgrade(ctx, now, client, local)
	if len(reports) != 2 {
		t.Fatal("target reported success before the updater committed")
	}
	outcome = agentUpgradeOutcomeFinished
	target.stepAgentUpgrade(ctx, now, client, local)
	target.stepAgentUpgrade(ctx, now, client, local)
	want := []string{"running:1.1.5g", "running:1.1.5g", "succeeded:1.1.5h"}
	if !reflect.DeepEqual(reports, want) || durable.Phase != agentUpgradePhaseReported || launched != 1 {
		t.Fatalf("wrong restart receipts: got %v want %v, journal=%+v", reports, want, durable)
	}
}

func TestAgentUpgradeNeverRestartsRunningUnownedOrExpiredJobAndRetriesFailure(t *testing.T) {
	now := time.Now()
	job := agentUpgradeJob{ID: fixtureUpgradeID, Target: "1.1.5h", Expires: now.Add(30 * time.Minute).UnixMilli(), State: "running"}
	mode := "job"
	var requests []string
	var journal *agentUpgradeMarker
	accepted := true
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if mode == "old-worker" {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html>older Worker</html>"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Method == "GET" {
			_ = json.NewEncoder(w).Encode(map[string]any{"schema": 1, "job": job})
			return
		}
		var p struct{ State string }
		_ = json.NewDecoder(r.Body).Decode(&p)
		requests = append(requests, p.State)
		if p.State == "running" && accepted {
			job.State = "running"
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"schema": 1, "accepted": accepted})
	}))
	defer srv.Close()
	a := &Agent{version: "1.1.5g", cfg: Config{WorkerURL: srv.URL + "/update", ServerID: fixtureServiceMonitorNode, Secret: "fixture"}}
	client := serviceMonitorClient{http: srv.Client()}
	count := 0
	local := agentUpgradeLocal{
		allowed: func() bool { return true },
		load:    func() (*agentUpgradeMarker, error) { return journal, nil },
		save:    func(m agentUpgradeMarker) error { journal = &m; return nil },
		outcome: func(string) string { return "" },
		launch: func(context.Context, agentUpgradeMarker) error {
			count++
			accepted = false
			return errors.New("fixture launch fails")
		},
	}
	ctx := context.Background()
	a.stepAgentUpgrade(ctx, now, client, local)
	if count != 0 || len(requests) != 0 {
		t.Fatal("running job without any persisted claim attempted to execute")
	}
	job.State = "queued"
	expiry := job.Expires
	job.Expires = now.UnixMilli()
	a.stepAgentUpgrade(ctx, now, client, local)
	if count != 0 || len(requests) != 0 {
		t.Fatal("expired job attempted to execute")
	}
	job.Expires = expiry
	a.stepAgentUpgrade(ctx, now, client, local)
	if count != 1 || journal.Phase != agentUpgradePhaseLaunchFailed {
		t.Fatalf("launch failure not persisted: %+v", journal)
	}
	accepted = true
	a.stepAgentUpgrade(ctx, now, client, local)
	if count != 1 || !reflect.DeepEqual(requests, []string{"running", "failed", "failed"}) ||
		journal.Phase != agentUpgradePhaseReported {
		t.Fatalf("did not retry terminal receipt without re-launch: %v", requests)
	}
	mode = "old-worker"
	if a.stepAgentUpgrade(ctx, now, client, local) != agentUpgradeOldWorkerPoll {
		t.Fatal("SPA fallback did not trigger the older-Worker backoff")
	}
}

func TestAgentUpgradeDoesNotFollowRedirects(t *testing.T) {
	var seen bool
	destination := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { seen = true }))
	defer destination.Close()
	redirect := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, destination.URL, http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	cfg := Config{WorkerURL: redirect.URL + "/update", ServerID: fixtureServiceMonitorNode, Secret: "fixture-secret"}
	session := agentUpgradeSessionFor(cfg, "1.1.5g")
	client := realServiceMonitorClient()
	client.http.Transport = redirect.Client().Transport
	_, err := fetchAgentUpgrade(context.Background(), client, session)
	if err == nil || seen || strings.Contains(err.Error(), cfg.Secret) {
		t.Fatalf("redirect followed or secret leaked: seen=%v, err=%v", seen, err)
	}
}
