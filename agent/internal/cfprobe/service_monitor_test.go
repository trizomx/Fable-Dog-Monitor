package cfprobe

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const fixtureServiceMonitorNode = "77ee0c92-0799-4977-b58c-c8a58e1f5ad7"

func fixtureMonitorTask(id, kind, target string) serviceMonitorTask {
	return serviceMonitorTask{ID: id, Revision: 1, Kind: kind, Target: target, IntervalSeconds: 60, TimeoutSeconds: 2}
}

func TestServiceMonitorDestinationsAndAddressBoundary(t *testing.T) {
	for _, addr := range []string{"8.8.8.8", "93.184.216.34", "2606:4700::1111", "::ffff:8.8.8.8"} {
		if !publicServiceMonitorIP(netip.MustParseAddr(addr)) {
			t.Errorf("public address rejected: %s", addr)
		}
	}
	for _, addr := range []string{"0.0.0.0", "127.0.0.1", "10.2.3.4", "169.254.169.254", "100.100.100.200", "168.63.129.16", "172.31.1.1", "192.168.57.1", "192.0.0.1", "192.0.2.1", "198.18.0.1", "224.0.0.1", "240.0.0.1", "::1", "::ffff:169.254.169.254", "fc00::1", "fe80::1%eth0", "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "2001:db8::1", "3fff::1"} {
		if publicServiceMonitorIP(netip.MustParseAddr(addr)) {
			t.Errorf("disallowed address accepted: %s", addr)
		}
	}
	tests := []struct {
		kind, target string
		valid        bool
	}{
		{"http", "https://fixture.example/path", true},
		{"http", "https://[2606:4700::1111]:8443/path", true},
		{"http", "https://fixture.example:0", false},
		{"http", "https://fixture.example:", false},
		{"http", "https://fixture.example/home?secret=x", false},
		{"http", "https://fixture.example/home?", false},
		{"http", "https://fixture.example/home#", false},
		{"http", "https://user:secret@fixture.example/path", false},
		{"http", "ftp://fixture.example/path", false},
		{"http", "https://fe80::1", false},
		{"tcp", "fixture.example:443", true},
		{"tcp", "[2606:4700::1111]:443", true},
		{"tcp", "fixture.example", false},
		{"tcp", "fixture.example:65536", false},
		{"tcp", "fixture.example:+40", false},
		{"icmp", "fixture.example.", true},
		{"icmp", "127.0.0.1", true}, // syntax OK; the independent IP check blocks it
		{"icmp", "fixture.example:80", false},
		{"icmp", "fe80::1%eth0", false},
		{"icmp", "localhost", false},
		{"shell", "fixture.example", false},
	}
	for _, tc := range tests {
		if _, got := parseServiceMonitorDestination(tc.kind, tc.target); got != tc.valid {
			t.Errorf("parse %s %s: %v, want %v", tc.kind, tc.target, got, tc.valid)
		}
	}
}

func TestServiceMonitorDNSAllAnswersMustBePublicAndDialIsPinned(t *testing.T) {
	var dials int
	ip := netip.MustParseAddr("93.184.216.34") // used as a simulated address, never opened
	deps := serviceMonitorProbeDeps{
		lookup: func(_ context.Context, network, name string) ([]netip.Addr, error) {
			if network != "ip" || name != "fixture.example." {
				t.Fatalf("resolution did not use an absolute name: %q %q", network, name)
			}
			return []netip.Addr{ip, netip.MustParseAddr("::ffff:10.2.3.4")}, nil
		},
		dial: func(_ context.Context, network, addr string) (net.Conn, error) {
			dials++
			if network != "tcp" || addr != "93.184.216.34:8443" {
				t.Fatalf("unexpected selected address: %s %s", network, addr)
			}
			a, b := net.Pipe()
			_ = b.Close()
			return a, nil
		},
	}
	task := fixtureMonitorTask("tcp-test", "tcp", "fixture.example:8443")
	if _, code, _ := deps.run(context.Background(), task); code != "blocked" || dials != 0 {
		t.Fatalf("mix of public/private addresses was not rejected: %q dials=%d", code, dials)
	}
	deps.lookup = func(context.Context, string, string) ([]netip.Addr, error) { return []netip.Addr{ip}, nil }
	if _, code, _ := deps.run(context.Background(), task); code != "ok" || dials != 1 {
		t.Fatalf("TCP check failed: %s dials=%d", code, dials)
	}
	deps.echo = func(_ context.Context, addr netip.Addr) (time.Duration, string, *serviceMonitorICMPStats) {
		if addr != ip {
			t.Fatalf("ICMP was not pinned to the validated address: %s", addr)
		}
		return time.Millisecond, "ok", &serviceMonitorICMPStats{PacketsSent: 1}
	}
	if delay, code, stats := deps.run(context.Background(), fixtureMonitorTask("icmp-test", "icmp", "fixture.example")); code != "ok" || delay != time.Millisecond || stats == nil || stats.PacketsSent != 1 || stats.PacketsLost != 0 {
		t.Fatalf("simulated ICMP check failed: %s %s", code, delay)
	}
}

func TestServiceMonitorHTTPDoesNotReadBodyFollowRedirectOrPassCredentials(t *testing.T) {
	var requests atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Method != "GET" || !strings.HasPrefix(r.Host, "fixture.example:") || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Errorf("unexpected probe request: %s %s", r.Method, r.Host)
		}
		switch r.URL.Path {
		case "/redirect":
			w.Header().Set("Location", "http://169.254.169.254/")
			w.WriteHeader(http.StatusFound)
		case "/slow-body":
			w.WriteHeader(http.StatusOK)
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-time.After(3 * time.Second):
			}
		case "/large-headers":
			w.Header().Set("X-Fill", strings.Repeat("a", 24<<10))
			w.WriteHeader(http.StatusOK)
		default:
			t.Errorf("probe followed an unexpected URL: %s", r.URL.Path)
		}
	}))
	defer srv.Close()
	_, port, _ := net.SplitHostPort(srv.Listener.Addr().String())
	deps := serviceMonitorProbeDeps{
		lookup: func(context.Context, string, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
		dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			if address != "93.184.216.34:"+port {
				t.Fatalf("unvetted dial: %s", address)
			}
			return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
		},
	}
	target := "http://fixture.example:" + port
	started := time.Now()
	if _, code, _ := deps.run(context.Background(), fixtureMonitorTask("http-test", "http", target+"/slow-body")); code != "ok" || time.Since(started) >= time.Second {
		t.Fatalf("must complete after response headers without reading the delayed body: %s", code)
	}
	if _, code, _ := deps.run(context.Background(), fixtureMonitorTask("http-test", "http", target+"/redirect")); code != "http_status" {
		t.Fatalf("redirect outcome = %s", code)
	}
	if _, code, _ := deps.run(context.Background(), fixtureMonitorTask("http-test", "http", target+"/large-headers")); code == "ok" {
		t.Fatal("oversized response headers were accepted")
	}
	if n := requests.Load(); n != 3 {
		t.Fatalf("unexpected request count: %d", n)
	}
}

func TestServiceMonitorHTTPSUsesOriginalTLSNameAndDoesNotDisableVerification(t *testing.T) {
	names := make(chan string, 1)
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("a server with no trusted certificate was accepted")
	}))
	srv.TLS = &tls.Config{GetConfigForClient: func(info *tls.ClientHelloInfo) (*tls.Config, error) {
		names <- info.ServerName
		return nil, nil
	}}
	srv.StartTLS()
	defer srv.Close()
	_, port, _ := net.SplitHostPort(srv.Listener.Addr().String())
	deps := serviceMonitorProbeDeps{
		lookup: func(context.Context, string, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
		dial: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if addr != "93.184.216.34:"+port {
				return nil, errors.New("unvetted address")
			}
			return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
		},
	}
	if _, code, _ := deps.run(context.Background(), fixtureMonitorTask("https-test", "http", "https://fixture.example:"+port)); code != "tls" {
		t.Fatalf("outcome = %s", code)
	}
	select {
	case name := <-names:
		if name != "fixture.example" {
			t.Fatalf("TLS used %s instead of original name", name)
		}
	default:
		t.Fatal("no TLS client hello")
	}
}

func TestServiceMonitorEndpointAndTakeoverSurviveRestartsWithoutChangingMetricShape(t *testing.T) {
	cfg := Config{ServerID: fixtureServiceMonitorNode, WorkerURL: "https://worker.example/update/", Secret: "fixture-only", CTNode: "fixture.example:443", Node4: "fixture.example:80"}
	session := serviceMonitorSessionFor(cfg)
	if got := session.Scope.Endpoint; got != "https://worker.example/update/monitors" || session.Scope.Node != cfg.ServerID {
		t.Fatalf("wrong endpoint or node scope: %v", session.Scope)
	}
	upper := cfg
	upper.ServerID = strings.ToUpper(cfg.ServerID)
	if scoped := serviceMonitorSessionFor(upper).Scope; scoped.Node != upper.ServerID {
		t.Fatalf("imported uppercase UUID was changed: %s", scoped.Node)
	}
	for _, value := range []string{"http://worker.example/update", "https://user:password@worker.example/update", "https://worker.example/update?q=token", "https://worker.example/update#", "https://worker.example/wrong"} {
		bad := cfg
		bad.WorkerURL = value
		if serviceMonitorSessionFor(bad).Scope.Endpoint != "" {
			t.Errorf("permissions/credentials could escape to an unexpected URL: %s", value)
		}
	}
	unbound := cfg
	unbound.ServerID = ""
	if serviceMonitorSessionFor(unbound).Scope.Endpoint != "" {
		t.Fatal("unbound Agent attempted to use the monitor-only endpoint")
	}

	var a Agent
	a.paths.ConfigDir = t.TempDir()
	a.probes.CT = ProbeResult{OK: true, RTTMs: 18, Loss: 0}
	a.probes.IPv4 = "198.51.100.9"
	if before := a.buildMetrics(cfg, "22", NetBytes{}, 0, 0, 0, 0, DiskIOStats{}); before.PingCT != "18" {
		t.Fatal("existing legacy metrics were altered before a valid plan")
	}
	if !validServiceMonitorPlan(serviceMonitorPlan{Schema: 1, Tasks: []serviceMonitorTask{}}) {
		t.Fatal("a legitimate empty plan must be valid and take ownership")
	}
	a.markServiceMonitorOwnership(session.Scope)
	after := a.buildMetrics(cfg, "22", NetBytes{}, 0, 0, 0, 0, DiskIOStats{})
	if after.PingCT != false || after.LossCT != false || after.PingNode4 != false ||
		after.IPv4 != "198.51.100.9" || after.CPU != "22" || cfg.CTNode == "" {
		t.Fatalf("unexpected wire legacy shape or host stats: %+v", after)
	}
	info, err := os.Stat(a.serviceMonitorOwnershipFile())
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("ownership marker missing or improperly shared: %v", err)
	}
	body, _ := os.ReadFile(a.serviceMonitorOwnershipFile())
	if len(body) != 65 || strings.Contains(string(body), cfg.Secret) || strings.Contains(string(body), cfg.ServerID) {
		t.Fatalf("stored anything other than a scope digest: %s", body)
	}
	restarted := &Agent{paths: a.paths}
	restarted.loadServiceMonitorOwnership(cfg)
	if !restarted.legacyServiceProbesDisabled(cfg) {
		t.Fatal("restart forgot that the Worker had already assumed ownership")
	}
	other := cfg
	other.ServerID = "2d870eed-4891-41b3-bcc4-05df875ed966"
	if restarted.legacyServiceProbesDisabled(other) {
		t.Fatal("different node inherited ownership")
	}
	other = cfg
	other.WorkerURL = "https://older-worker.example/update"
	if restarted.legacyServiceProbesDisabled(other) {
		t.Fatal("different Worker inherited ownership")
	}
}

func TestServiceMonitorTransportKeepsItsOwnPlanResultsAndBoundedReceipts(t *testing.T) {
	var status atomic.Int32
	var posts atomic.Int32
	var wrongSchema atomic.Bool
	fixture := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/update/monitors" || r.URL.RawQuery != "" || r.Header.Get("X-Server-ID") != fixtureServiceMonitorNode ||
			r.Header.Get("Authorization") != "Bearer fixture-only" || r.Header.Get("User-Agent") != "fixture-agent" {
			t.Error("scope or protocol headers did not match")
			http.Error(w, "bad request", 400)
			return
		}
		if val := int(status.Load()); val != 0 {
			if val == 200 {
				w.Header().Set("Content-Type", "text/html;charset=utf-8")
				_, _ = w.Write([]byte("<!doctype html><title>Old Worker</title>"))
			} else {
				w.WriteHeader(val)
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Method == "GET" {
			_ = json.NewEncoder(w).Encode(serviceMonitorPlan{Schema: 1, LeaseSeconds: 300, Tasks: []serviceMonitorTask{fixtureMonitorTask("task-1", "tcp", "fixture.example:80")}})
			return
		}
		if r.Method != "POST" {
			t.Error("unexpected monitor method")
			w.WriteHeader(405)
			return
		}
		posts.Add(1)
		var batch serviceMonitorBatch
		if err := json.NewDecoder(r.Body).Decode(&batch); err != nil || batch.Schema != 1 || len(batch.Results) != 1 || batch.Results[0].Code != "ok" {
			t.Errorf("unexpected isolated result: %+v (%v)", batch, err)
			w.WriteHeader(400)
			return
		}
		schema := 1
		if wrongSchema.Load() {
			schema = 2
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"schema": schema, "accepted": []any{batch.Results[0].serviceMonitorResultKey}, "rejected": []any{}})
	}))
	defer fixture.Close()
	s := serviceMonitorSession{Scope: serviceMonitorScope{Endpoint: fixture.URL + "/update/monitors", Node: fixtureServiceMonitorNode}, Secret: "fixture-only", UserAgent: "fixture-agent"}
	c := serviceMonitorClient{http: fixture.Client()}
	plan, err := c.load(context.Background(), s)
	if err != nil || len(plan.Tasks) != 1 {
		t.Fatalf("plan = %+v %v", plan, err)
	}
	latency := int64(18)
	key := serviceMonitorResultKey{ID: "task-1", Revision: 1, CheckedAt: 1730100000100}
	batch := []serviceMonitorResult{{serviceMonitorResultKey: key, OK: true, Code: "ok", Latency: &latency}}
	receipt, err := c.send(context.Background(), s, batch)
	if err != nil || len(receipt.Accepted) != 1 || receipt.Accepted[0] != key || posts.Load() != 1 {
		t.Fatalf("bad receipt: %+v %v", receipt, err)
	}
	wrongSchema.Store(true)
	if got, err := c.send(context.Background(), s, batch); err == nil || len(got.Accepted) != 0 {
		t.Fatalf("mismatched receipt schema acknowledged an update: %+v %v", got, err)
	}
	for _, code := range []int32{200, 404, 405} {
		status.Store(code)
		if _, err := c.load(context.Background(), s); !errors.Is(err, errServiceMonitorUnsupported) {
			t.Errorf("legacy Worker code %d: %v", code, err)
		}
	}
	for _, code := range []int32{429, 503} {
		status.Store(code)
		if got, err := c.send(context.Background(), s, batch); err == nil || len(got.Accepted) > 0 {
			t.Errorf("transient HTTP status accepted an unrecorded sample %d: %+v %v", code, got, err)
		}
	}
}

func TestServiceMonitorLeaseRevisionAndAcknowledgements(t *testing.T) {
	now := time.Now()
	q := newServiceMonitorQueue()
	v1 := fixtureMonitorTask("a", "tcp", "fixture.example:80")
	v2 := v1
	v2.Revision = 2
	q.replace(now, serviceMonitorPlan{Schema: 1, LeaseSeconds: 300, Tasks: []serviceMonitorTask{v1}})
	oldCtx, cancel := context.WithCancel(context.Background())
	old := q.slots["a"]
	old.cancel, old.runID, q.active = cancel, 31, 1
	oldKey := serviceMonitorResultKey{ID: "a", Revision: 1, CheckedAt: 1000}
	q.result["a"] = serviceMonitorResult{serviceMonitorResultKey: oldKey}
	q.replace(now, serviceMonitorPlan{Schema: 1, LeaseSeconds: 300, Tasks: []serviceMonitorTask{v2}})
	if oldCtx.Err() == nil || len(q.result) > 0 || q.active != 1 {
		t.Fatal("replacement must cancel and discard old revision, retaining active slot budget until completion")
	}
	q.complete(serviceMonitorCompletion{runID: 31, result: serviceMonitorResult{serviceMonitorResultKey: oldKey}})
	if len(q.result) > 0 || q.active != 0 {
		t.Fatal("late completion for removed assignment was reinserted")
	}

	newKey := serviceMonitorResultKey{ID: "a", Revision: 2, CheckedAt: 2000}
	q.result["a"] = serviceMonitorResult{serviceMonitorResultKey: newKey}
	q.acknowledge(q.batch(), serviceMonitorReceipt{Accepted: []serviceMonitorResultKey{oldKey}})
	if len(q.result) != 1 {
		t.Fatal("an old receipt wiped a newer sample")
	}
	q.acknowledge(q.batch(), serviceMonitorReceipt{Rejected: []serviceMonitorResultKey{newKey}})
	if len(q.result) != 0 {
		t.Fatal("an exact terminal rejection was retried")
	}
	if q.expire(now.Add(299 * time.Second)); len(q.slots) != 1 {
		t.Fatal("lease expired early")
	}
	q.expire(now.Add(300 * time.Second))
	if len(q.slots) > 0 {
		t.Fatal("expired plan kept permission to probe")
	}
	for _, bad := range []serviceMonitorPlan{
		{Schema: 2, Tasks: []serviceMonitorTask{}},
		{Schema: 1},
		{Schema: 1, LeaseSeconds: 301, Tasks: []serviceMonitorTask{}},
		{Schema: 1, Tasks: []serviceMonitorTask{v1, v2}},
	} {
		if validServiceMonitorPlan(bad) {
			t.Fatalf("malformed or excessive plan accepted: %+v", bad)
		}
	}
}

func TestServiceMonitorConcurrencyLimitAndCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	now := time.Now()
	q := newServiceMonitorQueue()
	var tasks []serviceMonitorTask
	for i := 0; i < maxServiceMonitorTasks; i++ {
		tasks = append(tasks, fixtureMonitorTask("check-"+strconv.Itoa(i), "icmp", "8.8.8.8"))
	}
	q.replace(now, serviceMonitorPlan{Schema: 1, Tasks: tasks})
	started := make(chan struct{}, maxServiceMonitorTasks)
	probe := serviceMonitorProbeDeps{echo: func(ctx context.Context, addr netip.Addr) (time.Duration, string, *serviceMonitorICMPStats) {
		started <- struct{}{}
		<-ctx.Done()
		return 0, "timeout", nil
	}}
	results := make(chan serviceMonitorCompletion, maxServiceMonitorParallel)
	q.start(ctx, now, probe, &calibratedClock{}, results)
	for i := 0; i < maxServiceMonitorParallel; i++ {
		select {
		case <-started:
		case <-time.After(time.Second):
			t.Fatal("expected mock probe was not scheduled")
		}
	}
	q.start(ctx, now, probe, &calibratedClock{}, results)
	if q.active != maxServiceMonitorParallel || len(started) != 0 {
		t.Fatal("plan exceeded active check budget")
	}
	q.clear()
	for i := 0; i < maxServiceMonitorParallel; i++ {
		select {
		case done := <-results:
			q.complete(done)
		case <-time.After(time.Second):
			t.Fatal("revoked plan did not promptly cancel old checks")
		}
	}
	if q.active != 0 || len(q.result) != 0 {
		t.Fatal("canceled results leaked back into the queue")
	}
}

func TestServiceMonitorWorkerKeepsLegacyOnAnOldWorkerThenTransfersOnAnEmptyPlan(t *testing.T) {
	requests := make(chan int, 16)
	var response atomic.Int32
	response.Store(http.StatusNotFound)
	fixture := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Errorf("no results should be sent for an empty plan: %s", r.Method)
		}
		value := int(response.Load())
		requests <- value
		if value != http.StatusOK {
			w.WriteHeader(value)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("{\"schema\":1,\"lease_seconds\":1,\"tasks\":[]}"))
	}))
	defer fixture.Close()

	cfg := Config{WorkerURL: fixture.URL + "/update", ServerID: fixtureServiceMonitorNode, Secret: "synthetic"}
	a := &Agent{cfg: cfg}
	a.paths.ConfigDir = t.TempDir()
	start := func() (chan time.Time, func()) {
		ctx, stop := context.WithCancel(context.Background())
		ticks := make(chan time.Time, 1)
		done := make(chan struct{})
		go func() {
			defer close(done)
			a.runServiceMonitorsWith(ctx, serviceMonitorClient{http: fixture.Client()}, serviceMonitorProbeDeps{}, ticks, func() time.Duration { return 0 })
		}()
		return ticks, func() { stop(); <-done }
	}
	tickAndExpect := func(ticks chan time.Time, expected int) {
		select {
		case ticks <- time.Now():
		case <-time.After(time.Second):
			t.Fatal("monitor worker is no longer consuming ticks")
		}
		select {
		case status := <-requests:
			if status != expected {
				t.Fatalf("worker response %d, want %d", status, expected)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("Agent did not request its plan")
		}
	}
	ticks, stop := start()
	tickAndExpect(ticks, http.StatusNotFound)
	stop()
	if a.legacyServiceProbesDisabled(cfg) {
		t.Fatal("unknown old Worker disabled existing probe settings")
	}

	response.Store(http.StatusOK)
	ticks, stop = start()
	defer stop()
	tickAndExpect(ticks, http.StatusOK)
	limit := time.Now().Add(time.Second)
	for !a.legacyServiceProbesDisabled(cfg) && time.Now().Before(limit) {
		time.Sleep(time.Millisecond)
	}
	if !a.legacyServiceProbesDisabled(cfg) {
		t.Fatal("a valid empty plan did not assume responsibility")
	}
	// After the last successful lease, network issues may suppress service
	// probes, but must not restart the old metric-slot probes on this scope.
	response.Store(http.StatusServiceUnavailable)
	time.Sleep(1100 * time.Millisecond)
	tickAndExpect(ticks, http.StatusServiceUnavailable)
	if !a.legacyServiceProbesDisabled(cfg) {
		t.Fatal("temporary Worker failure reactivated legacy target probes")
	}
}

func TestServiceMonitorBackoffIsBounded(t *testing.T) {
	var prev time.Duration
	for _, seconds := range []int{60, 120, 240, 300, 300} {
		prev = serviceMonitorNextBackoff(prev)
		if int(prev/time.Second) != seconds {
			t.Fatalf("backoff = %s, want %ds", prev, seconds)
		}
	}
}

func TestServiceMonitorFlexibleIntervals(t *testing.T) {
	for _, seconds := range []int{1, 30, 60, 86401, maxServiceMonitorIntervalSeconds} {
		task := fixtureMonitorTask("flex-check", "tcp", "example.com:443")
		task.IntervalSeconds = seconds
		if !validServiceMonitorPlan(serviceMonitorPlan{Schema: 1, LeaseSeconds: 300, Tasks: []serviceMonitorTask{task}}) {
			t.Fatalf("valid positive check interval rejected: %d", seconds)
		}
	}
	for _, seconds := range []int{0, -1} {
		task := fixtureMonitorTask("flex-check", "tcp", "example.com:443")
		task.IntervalSeconds = seconds
		if validServiceMonitorPlan(serviceMonitorPlan{Schema: 1, LeaseSeconds: 300, Tasks: []serviceMonitorTask{task}}) {
			t.Fatalf("invalid check interval accepted: %d", seconds)
		}
	}
}

func TestServiceMonitorSchedulesAThirtySecondInterval(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	now := time.Now()
	task := fixtureMonitorTask("half-minute", "icmp", "8.8.8.8")
	task.IntervalSeconds = 30
	q := newServiceMonitorQueue()
	q.replace(now, serviceMonitorPlan{Schema: 1, LeaseSeconds: 300, Tasks: []serviceMonitorTask{task}})
	results := make(chan serviceMonitorCompletion, 2)
	probe := serviceMonitorProbeDeps{echo: func(context.Context, netip.Addr) (time.Duration, string, *serviceMonitorICMPStats) {
		return time.Millisecond, "ok", &serviceMonitorICMPStats{PacketsSent: 1}
	}}
	check := func(at time.Time) {
		q.start(ctx, at, probe, &calibratedClock{}, results)
		select {
		case got := <-results:
			q.complete(got)
		case <-time.After(time.Second):
			t.Fatal("mock check not scheduled")
		}
	}
	check(now)
	q.start(ctx, now.Add(29*time.Second), probe, &calibratedClock{}, results)
	if q.active != 0 {
		t.Fatal("check was started before 30 seconds")
	}
	check(now.Add(30 * time.Second))
}

func TestServiceMonitorICMPPacketMeasurement(t *testing.T) {
	for _, tc := range []struct {
		name       string
		err        error
		sent, recv int
		want       string
		lost       int
	}{
		{"reply", nil, 1, 1, "ok", 0},
		{"no reply", nil, 1, 0, "icmp_no_reply", 1},
		{"sent before task deadline", context.DeadlineExceeded, 1, 0, "icmp_no_reply", 1},
		{"deadline before socket sent", context.DeadlineExceeded, 0, 0, "timeout", -1},
		{"local permission error", os.ErrPermission, 0, 0, "icmp_unavailable", -1},
		{"read failure after send", errors.New("socket error"), 1, 0, "icmp_unavailable", -1},
		{"local cancellation", context.Canceled, 1, 0, "icmp_unavailable", -1},
		{"no send", nil, 0, 0, "icmp_no_reply", -1},
		{"invalid impossible count", nil, 1, 2, "icmp_no_reply", -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, code, counts := serviceMonitorICMPOutcome(tc.err, tc.sent, tc.recv, 12*time.Millisecond)
			if code != tc.want {
				t.Fatalf("code = %q, want %q", code, tc.want)
			}
			if tc.lost < 0 && counts != nil || tc.lost >= 0 && (counts == nil || counts.PacketsLost != tc.lost || counts.PacketsSent != tc.sent) {
				t.Fatalf("unexpected ICMP counters %+v, want sent %d lost %d", counts, tc.sent, tc.lost)
			}
			wire, err := json.Marshal(serviceMonitorResult{serviceMonitorICMPStats: counts})
			if err != nil {
				t.Fatal(err)
			}
			var payload map[string]json.RawMessage
			if err := json.Unmarshal(wire, &payload); err != nil {
				t.Fatal(err)
			}
			_, sent := payload["packets_sent"]
			_, lost := payload["packets_lost"]
			if sent != (tc.lost >= 0) || lost != sent {
				t.Fatalf("optional counters not correctly serialized: %s", wire)
			}
		})
	}
}
