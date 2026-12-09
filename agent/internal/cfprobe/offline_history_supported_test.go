//go:build linux && (amd64 || arm64)

package cfprobe

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestOfflineHistoryPrefersLocalOffAndDefaultDoesNotCreateDatabase(t *testing.T) {
	off := Config{OfflineHistoryMode: "off", OfflineHistoryRemote: true}
	if offlineHistoryEnabled(off) || offlineHistoryEnabled(defaultConfig()) {
		t.Fatal("disabled history must not start")
	}
	if !offlineHistoryEnabled(Config{OfflineHistoryMode: "on"}) ||
		!offlineHistoryEnabled(Config{OfflineHistoryMode: "auto", OfflineHistoryRemote: true}) {
		t.Fatal("manual and managed enable must work")
	}
	dir := t.TempDir()
	a := &Agent{cfg: defaultConfig(), paths: Paths{ConfigDir: dir}, log: newLogger(false), offlineHistoryWake: make(chan struct{}, 1)}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	a.runOfflineHistory(ctx)
	if _, err := os.Stat(filepath.Join(dir, "offline-history.sqlite")); !os.IsNotExist(err) {
		t.Fatalf("disabled queue created a database: %v", err)
	}
	if !strings.HasSuffix(offlineCapableVersion("v1.1.5"), "+fablehistory1") {
		t.Fatal("existing version field must carry capability")
	}
}

func TestOfflineHistoryReopensQueueAfterLostReceiptAndIgnoresFalseAcknowledgment(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "offline-history.sqlite")
	now := time.Now()
	h, err := openOfflineHistory(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	sample := offlineSample{now.Add(-time.Minute).UnixMilli(), map[string]float64{"cpu": 23.1, "ram_used": 87}}
	if err := h.add(ctx, "a", sample); err != nil {
		t.Fatal(err)
	}
	if err := h.add(ctx, "a", offlineSample{sample.TS + 1, map[string]float64{"cpu": 31}}); err != nil {
		t.Fatal(err)
	}
	if err := h.db.Close(); err != nil {
		t.Fatal(err)
	}
	h, err = openOfflineHistory(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer h.db.Close()
	if unrelated, err := h.pending(ctx, "b"); err != nil || len(unrelated) != 0 {
		t.Fatal("queue mixes destinations", unrelated, err)
	}
	rows, err := h.pending(ctx, "a")
	if err != nil || len(rows) != 1 || rows[0].TS != sample.TS || rows[0].Metrics["cpu"] != 23.1 {
		t.Fatal("bad restored data", rows, err)
	}

	// The fake durable server stores once, but the first response is lost.
	stored := map[int64]float64{}
	attempt := 0
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempt++
		defer r.Body.Close()
		var request struct{ Samples []offlineSample }
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		for _, s := range request.Samples {
			if _, ok := stored[s.TS]; !ok {
				stored[s.TS] = s.Metrics["cpu"]
			}
		}
		switch attempt {
		case 1:
			conn, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			_ = conn.Close()
		case 2:
			w.WriteHeader(404)
		case 3:
			_ = json.NewEncoder(w).Encode(map[string]any{"version": 1, "accepted": []int64{sample.TS + 20}})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{"version": 1, "accepted": []int64{sample.TS}})
		}
	}))
	defer ts.Close()
	cfg := Config{ServerID: "sample-node", Secret: "fixture", WorkerURL: ts.URL + "/update"}
	addr, key, err := offlineDestination(cfg)
	if err != nil || key == "" || addr != ts.URL+"/update/history" {
		t.Fatal(addr, key, err)
	}
	for i := 0; i < 3; i++ {
		if accepted, _, _, err := uploadOfflineHistory(ctx, ts.Client(), addr, cfg, rows); err == nil || len(accepted) != 0 {
			t.Fatal("unsafe acknowledgement", accepted, err)
		}
		if retained, err := h.pending(ctx, "a"); err != nil || len(retained) != 1 {
			t.Fatal("unacknowledged sample lost", retained, err)
		}
	}
	accepted, _, _, err := uploadOfflineHistory(ctx, ts.Client(), addr, cfg, rows)
	if err != nil || len(accepted) != 1 {
		t.Fatal(accepted, err)
	}
	if err := h.acknowledge(ctx, "a", accepted); err != nil {
		t.Fatal(err)
	}
	if retained, err := h.pending(ctx, "a"); err != nil || len(retained) != 0 {
		t.Fatal(retained, err)
	}
	if len(stored) != 1 || stored[sample.TS] != 23.1 {
		t.Fatal("retry did not stay idempotent", stored)
	}
}

func TestOfflineHistoryRemoteConfigDoesNotOverrideExplicitLocalOff(t *testing.T) {
	cfg := defaultConfig()
	cfg.OfflineHistoryMode = "off"
	dir := t.TempDir()
	a := &Agent{cfg: cfg, paths: Paths{ConfigFile: filepath.Join(dir, "config.conf")}, log: newLogger(false)}
	body := []byte("collect_interval=0&report_interval=60&reset_day=1&schema_version=7&connection_mode=http&ping_mode=tcp&offline_history=1")
	if err := a.applyRemoteConfig(body, http.Header{"X-Agent-Config-Md5": {strings.Repeat("a", 32)}}); err != nil {
		t.Fatal(err)
	}
	next := a.configSnapshot()
	if !next.OfflineHistoryRemote || offlineHistoryEnabled(next) || next.OfflineHistoryMode != "off" {
		t.Fatal("lost local override", next)
	}
	saved, err := readConfig(a.paths.ConfigFile)
	if err != nil || saved.OfflineHistoryMode != "off" || !saved.OfflineHistoryRemote {
		t.Fatal("config not persisted", saved, err)
	}
}

func TestOfflineHistorySamplerRunsDuringLiveBackoffAndDrainsAfterRestart(t *testing.T) {
	now := time.Now()
	seen := make(chan offlineSample, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("User-Agent") != "custom-probe/1.1" {
			t.Errorf("replay did not preserve the site's User-Agent: %q", r.Header.Get("User-Agent"))
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if r.URL.Path != "/update/history" {
			t.Error("unexpected realtime request from offline worker")
			http.NotFound(w, r)
			return
		}
		var incoming struct{ Samples []offlineSample }
		if err := json.NewDecoder(r.Body).Decode(&incoming); err != nil || len(incoming.Samples) != 1 {
			t.Error(incoming.Samples, err)
			w.WriteHeader(400)
			return
		}
		_, _ = w.Write([]byte(fmt.Sprintf(`{"version":1,"accepted":[%d]}`, incoming.Samples[0].TS)))
		seen <- incoming.Samples[0]
	}))
	defer server.Close()
	dir := t.TempDir()
	cfg := defaultConfig()
	cfg.OfflineHistoryMode = "on"
	cfg.WorkerURL = server.URL + "/update"
	cfg.ServerID, cfg.Secret = "fixture-node", "fixture-secret"
	cfg.UA = "custom-probe/1.1"
	first := &Agent{cfg: cfg, paths: Paths{ConfigDir: dir}, log: newLogger(false), offlineHistoryWake: make(chan struct{}, 1), reportPausedUntil: now.Add(time.Hour)}
	startup, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	first.runOfflineHistory(startup)
	cancel()
	select {
	case <-seen:
		t.Fatal("an offline worker attempted upload")
	default:
	}
	second := &Agent{cfg: cfg, paths: first.paths, log: newLogger(false), offlineHistoryWake: make(chan struct{}, 1)}
	second.recordOfflineLiveReceipt()
	after, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { second.runOfflineHistory(after); close(done) }()
	defer func() { stop(); <-done }()
	select {
	case sample := <-seen:
		if sample.TS < now.UnixMilli() || sample.TS > now.Add(time.Second).UnixMilli() || len(sample.Metrics) == 0 {
			t.Fatal("did not replay the original collected sample", sample)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("restart did not drain queued sample")
	}
	// The HTTP response precedes deletion; wait for the queue transaction.
	db, err := openOfflineHistory(context.Background(), filepath.Join(dir, "offline-history.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.db.Close()
	_, scope, err := offlineDestination(cfg)
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(time.Second)
	for {
		pending, err := db.pending(context.Background(), scope)
		if err != nil {
			t.Fatal(err)
		}
		if len(pending) == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("successful receipt did not drain")
		}
		time.Sleep(time.Millisecond * 10)
	}
	stop()
	<-done
}

func TestEndpointMigrationReusesPendingSQLiteQueueOnlyForVerifiedTarget(t *testing.T) {
	cfg, job, _ := testMigration(t)
	old, scope, err := offlineDestination(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	h, err := openOfflineHistory(ctx, filepath.Join(t.TempDir(), "probe-replay.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer h.db.Close()
	ts := time.Now().UnixMilli()
	if err := h.add(ctx, scope, offlineSample{TS: ts, Metrics: map[string]float64{"cpu": 17.2}}); err != nil {
		t.Fatal(err)
	}
	next := cfg
	next.WorkerURL, next.EndpointMigrationTarget, next.EndpointMigrationID, next.EndpointHistoryScope = job.Target, job.Target, job.ID, cfg.WorkerURL
	current, moved, err := offlineDestination(next)
	if err != nil || current == old || moved != scope {
		t.Fatal("verified migration changed the durable queue key")
	}
	pending, err := h.pending(ctx, moved)
	if err != nil || len(pending) != 1 || pending[0].TS != ts {
		t.Fatal("old buffered metrics were not preserved")
	}
	next.WorkerURL = "https://different.example.test/update"
	_, unverified, err := offlineDestination(next)
	if err != nil || unverified == scope {
		t.Fatal("manual unrelated URL change leaked old history into a new host")
	}
}
