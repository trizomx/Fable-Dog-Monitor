package cfprobe

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math/rand/v2"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

const (
	maxServiceMonitorTasks           = 12
	maxServiceMonitorIntervalSeconds = 2_147_483_647
	maxServiceMonitorParallel        = 2
	maxServiceMonitorPayload         = 32 << 10
	serviceMonitorProtocol           = 1
	serviceMonitorLease              = 5 * time.Minute
	serviceMonitorRefresh            = 4*time.Minute + 45*time.Second
	serviceMonitorOldRetry           = 30 * time.Minute
	serviceMonitorReportEvery        = time.Minute
)

var (
	serviceMonitorUUID           = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	serviceMonitorSafeTask       = regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`)
	errServiceMonitorUnsupported = errors.New("service monitor unavailable on worker")
	errServiceMonitorAuth        = errors.New("service monitor credentials rejected")
)

// Nothing in this lane is added to a normal metric/WSS frame.
type serviceMonitorTask struct {
	ID              string `json:"id"`
	Revision        int    `json:"revision"`
	Kind            string `json:"kind"`
	Target          string `json:"target"`
	IntervalSeconds int    `json:"interval_seconds"`
	TimeoutSeconds  int    `json:"timeout_seconds"`
}

type serviceMonitorPlan struct {
	Schema              int                  `json:"schema"`
	LeaseSeconds        int                  `json:"lease_seconds"`
	HistoryReplay       int                  `json:"history_replay"`
	HistoryInline       int                  `json:"history_inline"`
	OfflineGraceSeconds int                  `json:"offline_grace_seconds"`
	ReplayFloorMS       int64                `json:"replay_floor_ms"`
	Tasks               []serviceMonitorTask `json:"tasks"`
	Direct              *monitorDirectPlan   "json:\"direct_monitor\""
}

type serviceMonitorResultKey struct {
	ID        string `json:"id"`
	Revision  int    `json:"revision"`
	CheckedAt int64  `json:"checked_at"`
}

type serviceMonitorResult struct {
	serviceMonitorResultKey
	OK      bool   `json:"ok"`
	Latency *int64 `json:"latency_ms"`
	Code    string `json:"code"`
	*serviceMonitorICMPStats
}

// A SQLite payload may contain packet counts even when this Go value starts
// with a nil (unexported) embedded pointer. Decode the existing flat wire
// shape explicitly. Missing packet fields must stay absent for TCP.
func (r *serviceMonitorResult) UnmarshalJSON(data []byte) error {
	var wire struct {
		serviceMonitorResultKey
		OK          bool   `json:"ok"`
		Latency     *int64 `json:"latency_ms"`
		Code        string `json:"code"`
		PacketsSent *int   `json:"packets_sent"`
		PacketsLost *int   `json:"packets_lost"`
	}
	if err := json.Unmarshal(data, &wire); err != nil {
		return err
	}
	*r = serviceMonitorResult{serviceMonitorResultKey: wire.serviceMonitorResultKey, OK: wire.OK, Latency: wire.Latency, Code: wire.Code}
	if wire.PacketsSent != nil && wire.PacketsLost != nil {
		r.serviceMonitorICMPStats = &serviceMonitorICMPStats{PacketsSent: *wire.PacketsSent, PacketsLost: *wire.PacketsLost}
	} else if wire.PacketsSent != nil || wire.PacketsLost != nil {
		return errors.New("incomplete service monitor packet counts")
	}
	return nil
}

type serviceMonitorBatch struct {
	Schema  int                    `json:"schema"`
	Results []serviceMonitorResult `json:"results"`
}

type serviceMonitorReceipt struct {
	Schema   int                       `json:"schema"`
	Accepted []serviceMonitorResultKey `json:"accepted"`
	Rejected []serviceMonitorResultKey `json:"rejected"`
}

type serviceMonitorScope struct {
	Endpoint string
	Node     string
}

type serviceMonitorSession struct {
	Scope     serviceMonitorScope
	Secret    string
	UserAgent string
}

func serviceMonitorSessionFor(cfg Config) serviceMonitorSession {
	var s serviceMonitorSession
	if !serviceMonitorUUID.MatchString(cfg.ServerID) || strings.TrimSpace(cfg.Secret) == "" {
		return s
	}
	u, err := url.Parse(cfg.WorkerURL)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" ||
		u.ForceQuery || u.Fragment != "" || u.Opaque != "" || strings.ContainsAny(cfg.WorkerURL, "#?") {
		return s
	}
	u.Path = strings.TrimRight(u.Path, "/")
	if !strings.HasSuffix(u.Path, "/update") {
		return s
	}
	u.Path += "/monitors"
	u.RawPath = ""
	u.Host = strings.TrimSuffix(strings.ToLower(u.Host), ":443")
	s.Scope = serviceMonitorScope{Endpoint: u.String(), Node: cfg.ServerID}
	s.Secret = cfg.Secret
	s.UserAgent = firstNonEmpty(cfg.UA, defaultUserAgent)
	return s
}

func serviceMonitorScopeDigest(scope serviceMonitorScope) string {
	sum := sha256.Sum256([]byte(scope.Endpoint + "\x00" + scope.Node))
	return hex.EncodeToString(sum[:])
}

func (a *Agent) serviceMonitorOwnershipFile() string {
	if a.paths.ConfigDir == "" {
		return ""
	}
	return filepath.Join(a.paths.ConfigDir, "service-monitors-v1.owner")
}

func (a *Agent) loadServiceMonitorOwnership(cfg Config) {
	scope := serviceMonitorSessionFor(cfg).Scope
	path := a.serviceMonitorOwnershipFile()
	if path == "" || scope.Endpoint == "" {
		return
	}
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	body, err := io.ReadAll(io.LimitReader(f, 66))
	if err == nil && string(body) == serviceMonitorScopeDigest(scope)+"\n" {
		a.serviceMonitorOwner.Store(&scope)
	}
}

func (a *Agent) markServiceMonitorOwnership(scope serviceMonitorScope) {
	old := a.serviceMonitorOwner.Load()
	if old != nil && *old == scope {
		return
	}
	a.serviceMonitorOwner.Store(&scope)
	path := a.serviceMonitorOwnershipFile()
	if path == "" {
		return
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".service-monitors-owner-")
	if err != nil {
		return
	}
	defer os.Remove(tmp.Name())
	// CreateTemp uses mode 0600; the file stores only a scope digest, not a
	// credential nor the plan. Persisting it prevents falling back on restart
	// while a previously capable Worker is temporarily unavailable.
	_, writeErr := io.WriteString(tmp, serviceMonitorScopeDigest(scope)+"\n")
	closeErr := tmp.Close()
	if writeErr == nil && closeErr == nil {
		_ = os.Rename(tmp.Name(), path)
	}
}

func (a *Agent) legacyServiceProbesDisabled(cfg Config) bool {
	owner := a.serviceMonitorOwner.Load()
	return owner != nil && *owner == serviceMonitorSessionFor(cfg).Scope
}

type serviceMonitorClient struct{ http *http.Client }

func realServiceMonitorClient() serviceMonitorClient {
	return serviceMonitorClient{http: &http.Client{
		Transport: &http.Transport{DisableCompression: true, MaxResponseHeaderBytes: 16 << 10, IdleConnTimeout: time.Minute},
		Timeout:   8 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}}
}

func (c serviceMonitorClient) request(ctx context.Context, method string, session serviceMonitorSession, body []byte, response any) error {
	return c.requestWithHeaders(ctx, method, session, body, response, nil)
}

func (c serviceMonitorClient) requestWithHeaders(ctx context.Context, method string, session serviceMonitorSession, body []byte, response any, headers map[string]string) error {
	if session.Scope.Endpoint == "" {
		return errServiceMonitorAuth
	}
	req, err := http.NewRequestWithContext(ctx, method, session.Scope.Endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+session.Secret)
	req.Header.Set("X-Server-ID", session.Scope.Node)
	req.Header.Set("User-Agent", session.UserAgent)
	req.Header.Set("Accept", "application/json")
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.http.Do(req)
	if err != nil {
		// Never surface response contents, destination URLs or credentials.
		return errors.New("service monitor request failed")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusNotFound, http.StatusMethodNotAllowed:
		return errServiceMonitorUnsupported
	case http.StatusUnauthorized, http.StatusForbidden, http.StatusGone:
		return errServiceMonitorAuth
	case http.StatusOK:
	default:
		return errors.New("service monitor HTTP request failed")
	}
	media, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if media == "text/html" {
		return errServiceMonitorUnsupported // Older Worker SPA fallback.
	}
	if media != "application/json" {
		return errors.New("service monitor response is not JSON")
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, maxServiceMonitorPayload+1))
	if err != nil || len(b) > maxServiceMonitorPayload || json.Unmarshal(b, response) != nil {
		return errors.New("invalid service monitor response")
	}
	return nil
}

func (c serviceMonitorClient) load(ctx context.Context, session serviceMonitorSession) (serviceMonitorPlan, error) {
	return c.loadMonitorPlan(ctx, session, false)
}
func (c serviceMonitorClient) loadMonitorPlan(ctx context.Context, session serviceMonitorSession, direct bool) (serviceMonitorPlan, error) {
	mode := ""
	if direct {
		mode = "1"
	}
	return c.loadMonitorPlanMode(ctx, session, mode)
}
func (c serviceMonitorClient) loadMonitorPlanMode(ctx context.Context, session serviceMonitorSession, mode string) (serviceMonitorPlan, error) {
	var plan serviceMonitorPlan
	opts := map[string]string{"X-Monitor-Interval-Schema": "2", "X-Monitor-NextTrace": "1"}
	if mode != "" {
		opts["X-Monitor-Blocks"] = mode
	}
	if err := c.requestWithHeaders(ctx, http.MethodGet, session, nil, &plan, opts); err != nil {
		return plan, err
	}
	if !validServiceMonitorPlan(plan) || (mode == "" && plan.Direct != nil) {
		return plan, errors.New("invalid service monitor plan")
	}
	return plan, nil
}

func (c serviceMonitorClient) send(ctx context.Context, session serviceMonitorSession, results []serviceMonitorResult) (serviceMonitorReceipt, error) {
	return c.sendLane(ctx, session, results, false)
}

func (c serviceMonitorClient) sendLane(ctx context.Context, session serviceMonitorSession, results []serviceMonitorResult, replay bool) (serviceMonitorReceipt, error) {
	var receipt serviceMonitorReceipt
	limit := maxServiceMonitorTasks
	var headers map[string]string
	if replay {
		limit = serviceMonitorHistoryLimit
		headers = map[string]string{"X-Monitor-History": "1"}
	}
	if len(results) == 0 || len(results) > limit {
		return receipt, errors.New("invalid service monitor batch size")
	}
	body, err := json.Marshal(serviceMonitorBatch{Schema: serviceMonitorProtocol, Results: results})
	if err != nil {
		return receipt, err
	}
	if err := c.requestWithHeaders(ctx, http.MethodPost, session, body, &receipt, headers); err != nil {
		return serviceMonitorReceipt{}, err
	}
	if receipt.Schema != serviceMonitorProtocol || len(receipt.Accepted)+len(receipt.Rejected) > len(results) {
		return serviceMonitorReceipt{}, errors.New("invalid service monitor receipt")
	}
	return receipt, nil
}

func validServiceMonitorPlan(p serviceMonitorPlan) bool {
	if p.Schema != serviceMonitorProtocol || p.LeaseSeconds < 0 || p.LeaseSeconds > int(serviceMonitorLease/time.Second) ||
		p.Tasks == nil || len(p.Tasks) > maxServiceMonitorTasks || !validDirectPlan(p.Direct) {
		return false
	}
	seen := make(map[string]bool, len(p.Tasks))
	for _, task := range p.Tasks {
		if !serviceMonitorSafeTask.MatchString(task.ID) || task.Revision < 1 || seen[task.ID] ||
			(task.Kind != "http" && task.Kind != "tcp" && task.Kind != "icmp" && !isNextTraceKind(task.Kind)) || len(task.Target) < 1 || len(task.Target) > 512 ||
			task.IntervalSeconds < 1 || task.IntervalSeconds > maxServiceMonitorIntervalSeconds || task.TimeoutSeconds < 1 || task.TimeoutSeconds > 45 || (!isNextTraceKind(task.Kind) && task.TimeoutSeconds > 10) {
			return false
		}
		seen[task.ID] = true
	}
	return true
}

type serviceMonitorSlot struct {
	task   serviceMonitorTask
	next   time.Time
	runID  uint64
	cancel context.CancelFunc
}

type serviceMonitorCompletion struct {
	runID  uint64
	result serviceMonitorResult
}

type serviceMonitorQueue struct {
	slots  map[string]*serviceMonitorSlot
	result map[string]serviceMonitorResult
	lease  time.Time
	serial uint64
	active int
}

func newServiceMonitorQueue() *serviceMonitorQueue {
	return &serviceMonitorQueue{
		slots:  make(map[string]*serviceMonitorSlot),
		result: make(map[string]serviceMonitorResult),
	}
}

func (q *serviceMonitorQueue) remove(id string, slot *serviceMonitorSlot) {
	if slot.cancel != nil {
		slot.cancel()
	}
	delete(q.slots, id)
	delete(q.result, id)
	// Keep the concurrency slot occupied until the actual goroutine returns.
}

func (q *serviceMonitorQueue) clear() {
	for id, slot := range q.slots {
		q.remove(id, slot)
	}
	q.lease = time.Time{}
}

func (q *serviceMonitorQueue) expire(now time.Time) {
	if !q.lease.IsZero() && !now.Before(q.lease) {
		q.clear()
	}
}

func (q *serviceMonitorQueue) replace(now time.Time, p serviceMonitorPlan) time.Duration {
	lease := serviceMonitorLease
	if p.LeaseSeconds > 0 {
		lease = time.Duration(p.LeaseSeconds) * time.Second
	}
	q.expire(now)
	q.lease = now.Add(lease)
	want := make(map[string]serviceMonitorTask, len(p.Tasks))
	for _, task := range p.Tasks {
		want[task.ID] = task
	}
	for id, slot := range q.slots {
		if task, exists := want[id]; !exists || task != slot.task {
			q.remove(id, slot)
		}
	}
	for id, task := range want {
		if q.slots[id] == nil {
			q.slots[id] = &serviceMonitorSlot{task: task, next: now}
		}
	}
	// Refresh a little ahead of expiry (don't otherwise drift past a 300s lease).
	if lease <= 30*time.Second {
		return max(time.Second, lease/2)
	}
	return min(serviceMonitorRefresh, lease-15*time.Second)
}

func (q *serviceMonitorQueue) start(ctx context.Context, now time.Time, probe serviceMonitorProbeDeps, clock *calibratedClock, completions chan<- serviceMonitorCompletion, admit ...func(serviceMonitorTask) bool) {
	q.expire(now)
	if q.active >= maxServiceMonitorParallel || !now.Before(q.lease) {
		return
	}
	ready := make([]*serviceMonitorSlot, 0, len(q.slots))
	for _, slot := range q.slots {
		if slot.cancel == nil && !now.Before(slot.next) {
			ready = append(ready, slot)
		}
	}
	sort.Slice(ready, func(i, j int) bool {
		if ready[i].next.Equal(ready[j].next) {
			return ready[i].task.ID < ready[j].task.ID
		}
		return ready[i].next.Before(ready[j].next)
	})
	for _, slot := range ready {
		if q.active >= maxServiceMonitorParallel {
			break
		}
		if len(admit) > 0 && !admit[0](slot.task) {
			slot.next = now.Add(time.Second)
			continue
		}
		q.active++
		q.serial++
		task, runID := slot.task, q.serial
		workCtx, cancel := context.WithDeadline(ctx, q.lease)
		slot.cancel, slot.runID = cancel, runID
		slot.next = now.Add(time.Duration(task.IntervalSeconds) * time.Second)
		go func() {
			duration, code, counts := probe.run(workCtx, task)
			if workCtx.Err() != nil {
				// Worker lease expiry/cancellation can truncate the wait;
				// a canceled check is not evidence of packet loss.
				counts = nil
				code = ""
			}
			finished := time.Now()
			at, _ := clock.timestamp(finished)
			result := serviceMonitorResult{
				serviceMonitorResultKey: serviceMonitorResultKey{ID: task.ID, Revision: task.Revision, CheckedAt: at},
				OK:                      code == "ok", Code: code,
				serviceMonitorICMPStats: counts,
			}
			if result.OK {
				latency := max(int64(0), duration.Milliseconds())
				result.Latency = &latency
			}
			select {
			case completions <- serviceMonitorCompletion{runID: runID, result: result}:
			case <-ctx.Done():
			}
		}()
	}
}

func (q *serviceMonitorQueue) complete(c serviceMonitorCompletion) bool {
	q.active--
	slot := q.slots[c.result.ID]
	if slot == nil || slot.runID != c.runID {
		return false // Revoked/replaced task or a different Worker/node session.
	}
	slot.cancel()
	slot.cancel = nil
	if c.result.Code == "" {
		return false
	}
	if old, exists := q.result[c.result.ID]; !exists || c.result.CheckedAt > old.CheckedAt {
		q.result[c.result.ID] = c.result
		return true
	}
	return false
}

func (q *serviceMonitorQueue) batch() []serviceMonitorResult {
	results := make([]serviceMonitorResult, 0, len(q.result))
	for _, sample := range q.result {
		results = append(results, sample)
	}
	sort.Slice(results, func(i, j int) bool { return results[i].ID < results[j].ID })
	return results
}

func (q *serviceMonitorQueue) acknowledge(batch []serviceMonitorResult, receipt serviceMonitorReceipt) {
	sent := make(map[serviceMonitorResultKey]bool, len(batch))
	for _, sample := range batch {
		sent[sample.serviceMonitorResultKey] = true
	}
	for _, entries := range [][]serviceMonitorResultKey{receipt.Accepted, receipt.Rejected} {
		for _, key := range entries {
			if cur, exists := q.result[key.ID]; exists && sent[key] && cur.serviceMonitorResultKey == key {
				delete(q.result, key.ID)
			}
		}
	}
}

func (a *Agent) runServiceMonitors(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	a.runServiceMonitorsWith(ctx, realServiceMonitorClient(), realServiceMonitorProbe(), ticker.C, func() time.Duration {
		return time.Second + time.Duration(rand.IntN(7))*time.Second
	})
}

func serviceMonitorNextBackoff(current time.Duration) time.Duration {
	return min(serviceMonitorLease, max(serviceMonitorReportEvery, current*2))
}

// Protect the exact in-flight sample keys before handing ownership to the
// report goroutine. If local SQLite fails, the caller can still use the
// healthy legacy live route without waiting for mail that was never sent.
func stageInlineMonitorLive(ctx context.Context, replay *monitorInlineReplay, spool serviceMonitorSpool, scope string, batch []serviceMonitorResult, now, sampleClock, lease time.Time) bool {
	for _, sample := range batch {
		if err := spool.put(ctx, scope, sample, true, sampleClock); err != nil {
			return false
		}
	}
	return replay.stageLive(scope, batch, now, lease)
}

func (a *Agent) runServiceMonitorsWith(ctx context.Context, client serviceMonitorClient, probe serviceMonitorProbeDeps, ticks <-chan time.Time, jitter func() time.Duration) {
	q := newServiceMonitorQueue()
	defer q.clear()
	var session serviceMonitorSession
	var nextLoad, nextSend, nextReplay, nextInlineRead, strictLease, offlineDeadline, inlineRetryAt time.Time
	var inlineFailures int
	var loadBackoff, sendBackoff time.Duration
	var spool serviceMonitorSpool
	var directEpochs []monitorDirectEpoch
	var nextDirectRead, nextDirectPreview time.Time
	var policy serviceMonitorPlan
	var offline, liveConfirmed bool
	completed := make(chan serviceMonitorCompletion, maxServiceMonitorParallel)
	defer func() {
		if spool != nil {
			_ = spool.close()
		}
	}()
	warn := func(key string) {
		if a.log.l != nil {
			a.log.warnfOnce(key, "monitor history storage delayed; normal monitoring continues")
		}
	}
	clockNow := func(t time.Time) time.Time { ts, _ := a.clock.timestamp(t); return time.UnixMilli(ts) }
	disable := func() {
		a.monitorInlineReplay.clear()
		a.monitorDirect.clear()
		directEpochs = nil
		nextDirectRead, nextDirectPreview = time.Time{}, time.Time{}
		q.clear()
		if spool != nil {
			_ = spool.close()
			spool = nil
		}
		policy = serviceMonitorPlan{}
		offline, liveConfirmed = false, false
		strictLease, offlineDeadline = time.Time{}, time.Time{}
	}
	markOffline := func(now time.Time) {
		if spool == nil || policy.HistoryReplay != 1 {
			return
		}
		if !offline {
			a.monitorInlineReplay.clear()
			scope := serviceMonitorSpoolScope(session)
			if err := spool.promote(ctx, scope); err != nil {
				warn("monitor-replay-promote")
			}
			for _, sample := range q.batch() {
				if err := spool.put(ctx, scope, sample, true, clockNow(now)); err != nil {
					warn("monitor-replay-save")
				}
			}
		}
		offline, liveConfirmed = true, false
		if !q.lease.IsZero() && now.Before(offlineDeadline) && q.lease.Before(offlineDeadline) {
			q.lease = offlineDeadline
		}
	}
	for {
		select {
		case <-ctx.Done():
			return
		case done := <-completed:
			now := time.Now()
			q.expire(now)
			if q.complete(done) && spool != nil && policy.HistoryReplay == 1 {
				cfg := a.configSnapshot()
				cur := serviceMonitorSessionFor(cfg)
				if offlineHistoryEnabled(cfg) && cur.Scope == session.Scope && cur.Secret == session.Secret {
					if err := spool.put(ctx, serviceMonitorSpoolScope(session), done.result,
						offline || monitorDirectOwner(directEpochs, done.result.CheckedAt) > 0, clockNow(now)); err != nil {
						warn("monitor-replay-save")
					}
				}
			}
		case _, open := <-ticks:
			if !open {
				return
			}
			now := time.Now()
			cfg := a.configSnapshot()
			current := serviceMonitorSessionFor(cfg)
			if current.Scope != session.Scope || current.Secret != session.Secret {
				disable()
				loadBackoff, sendBackoff = 0, 0
				nextLoad, nextReplay, nextInlineRead, inlineRetryAt = now.Add(jitter()), time.Time{}, time.Time{}, time.Time{}
				inlineFailures = 0
			}
			session = current
			allowOffline := offlineHistoryEnabled(cfg) && a.paths.ConfigDir != ""
			if !allowOffline && spool != nil {
				a.monitorInlineReplay.clear()
				a.monitorDirect.clear()
				_ = spool.close()
				spool = nil
				offline, liveConfirmed = false, false
			}
			if !allowOffline && q.lease.After(strictLease) && !strictLease.IsZero() {
				// A previously granted grace must not survive switching local off.
				q.clear()
				nextLoad = now
			}
			if session.Scope.Endpoint == "" {
				continue
			}
			q.expire(now)
			if !now.Before(nextLoad) {
				mode := ""
				checkedSpool := false
				if runtime.GOOS == "linux" && (runtime.GOARCH == "amd64" || runtime.GOARCH == "arm64") {
					mode = "drain"
					if allowOffline && cfg.ReportInterval <= 60 {
						checkedSpool = true
						if spool == nil {
							var openErr error
							spool, openErr = openServiceMonitorSessionSpool(ctx, a.paths.ConfigDir, serviceMonitorSpoolScope(session))
							if openErr != nil {
								warn("monitor-replay-open")
							}
						}
						mode = monitorDirectPlanMode(ctx, spool)
						if mode != "2" {
							warn("monitor-direct-writable")
						}
					}
				}
				p, err := client.loadMonitorPlanMode(ctx, session, mode)
				now = time.Now()
				switch {
				case err == nil:
					latest := serviceMonitorSessionFor(a.configSnapshot())
					if latest.Scope != session.Scope || latest.Secret != session.Secret {
						disable()
						continue
					}
					a.markServiceMonitorOwnership(session.Scope)
					loadBackoff = 0
					policy = p
					if p.HistoryInline != 1 {
						a.monitorInlineReplay.clear()
					}
					grace := time.Duration(p.OfflineGraceSeconds) * time.Second
					if p.HistoryReplay == 1 && p.ReplayFloorMS > 0 && grace > 0 && grace <= serviceMonitorOfflineLimit && allowOffline {
						if spool == nil && !checkedSpool {
							spool, err = openServiceMonitorSessionSpool(ctx, a.paths.ConfigDir, serviceMonitorSpoolScope(session))
							if err != nil {
								warn("monitor-replay-open")
							}
						}
					} else {
						policy.HistoryReplay = 0
						a.monitorInlineReplay.clear()
						offlineDeadline = time.Time{}
						if spool != nil {
							_ = spool.close()
							spool = nil
						}
						offline, liveConfirmed = false, false
					}
					if direct, ok := spool.(directMonitorSpool); ok {
						var plan []monitorDirectEpoch
						if p.Direct != nil {
							plan = p.Direct.Epochs
						}
						confirmed, err := direct.syncDirectEpochs(ctx, serviceMonitorSpoolScope(session), plan)
						if err != nil {
							warn("monitor-direct-plan")
							if mode != "drain" || (p.Direct == nil && len(directEpochs) > 0) || (p.Direct != nil && p.Direct.ActiveD1) {
								q.clear()
								nextLoad = now.Add(serviceMonitorReportEvery)
								continue
							}
							// Approved legacy ownership can continue without a
							// writable journal; keep the old file for recovery.
							_ = spool.close()
							spool = nil
							policy.HistoryReplay = 0
							a.monitorInlineReplay.clear()
							a.monitorDirect.clear()
							directEpochs = nil
							if p.Direct != nil {
								directEpochs = p.Direct.Epochs
							}
						} else {
							directEpochs = confirmed
						}
					} else if p.Direct != nil {
						directEpochs = p.Direct.Epochs
						if p.Direct.ActiveD1 {
							// Local policy disabled the spool. Do not move owned
							// samples to legacy while its future cutback settles.
							q.clear()
							nextLoad = now.Add(serviceMonitorReportEvery)
							continue
						}
					} else if len(directEpochs) > 0 {
						// An old server cannot negotiate a safe cutback.
						q.clear()
						nextLoad = now.Add(serviceMonitorReportEvery)
						continue
					}
					nextLoad = now.Add(q.replace(now, p))
					strictLease = q.lease
					if policy.HistoryReplay == 1 && grace > 0 {
						offlineDeadline = strictLease.Add(grace)
						calibrated := clockNow(now)
						for _, f := range directEpochs {
							if f.Starts > calibrated.UnixMilli() {
								until := now.Add(time.UnixMilli(f.Starts).Sub(calibrated))
								if until.Before(offlineDeadline) {
									offlineDeadline = until
								}
								if until.Before(q.lease) {
									q.lease = until
								}
								if until.Before(nextLoad) {
									nextLoad = until
								}
								break
							}
						}
					}
				case errors.Is(err, errServiceMonitorUnsupported):
					disable()
					nextLoad = now.Add(serviceMonitorOldRetry)
				case errors.Is(err, errServiceMonitorAuth):
					disable()
					nextLoad = now.Add(serviceMonitorLease)
				default:
					markOffline(now)
					q.expire(now)
					loadBackoff = serviceMonitorNextBackoff(loadBackoff)
					nextLoad = now.Add(loadBackoff)
				}
			}
			if ctx.Err() != nil {
				return
			}
			scope := serviceMonitorSpoolScope(session)
			currentClock := clockNow(now)
			direct, haveDirectSpool := spool.(directMonitorSpool)
			if haveDirectSpool && len(directEpochs) > 0 && now.Before(strictLease) {
				arch, preview, needArchive := a.monitorDirect.confirmed(scope)
				if len(arch) > 0 {
					if err := spool.acknowledge(ctx, scope, arch, serviceMonitorReceipt{Accepted: resultKeys(arch)}); err == nil {
						a.monitorDirect.flushed(scope)
						needArchive = true
					} else {
						warn("monitor-direct-ack")
					}
				}
				if len(preview) > 0 {
					q.acknowledge(preview, serviceMonitorReceipt{Accepted: resultKeys(preview)})
					liveConfirmed = true
					if offline {
						nextLoad = now
						offline = false
					}
				}
				var blocked, live []serviceMonitorResult
				var blockEpoch, previewEpoch int64
				if needArchive && !now.Before(nextDirectRead) {
					nextDirectRead = now.Add(serviceMonitorReportEvery)
					rows, err := direct.pendingDirect(ctx, scope, currentClock)
					if err != nil {
						warn("monitor-direct-pending")
					} else if len(rows) > 0 {
						blocked = rows
						blockEpoch = monitorDirectOwner(directEpochs, rows[0].CheckedAt)
					}
				}
				if !now.Before(nextDirectPreview) {
					fresh := currentClock.Add(-2 * time.Minute).UnixMilli()
					previewEpoch = monitorDirectOwner(directEpochs, currentClock.UnixMilli())
					if previewEpoch > 0 {
						for _, r := range q.batch() {
							if r.CheckedAt >= fresh && monitorDirectOwner(directEpochs, r.CheckedAt) == previewEpoch {
								live = append(live, r)
							}
						}
					}
					if len(live) > 0 {
						nextDirectPreview = now.Add(serviceMonitorReportEvery)
					}
				}
				a.monitorDirect.stage(scope, blocked, blockEpoch, live, previewEpoch)
			}
			q.start(ctx, now, probe, &a.clock, completed, func(t serviceMonitorTask) bool {
				stamp := currentClock.UnixMilli()
				owner := monitorDirectOwner(directEpochs, stamp)
				if owner != monitorDirectOwner(directEpochs, stamp+int64(t.TimeoutSeconds)*1000) {
					return false
				}
				if owner == 0 {
					return true
				}
				if !haveDirectSpool {
					return false
				}
				ok, err := direct.reserveDirectProbe(ctx, scope, t, stamp)
				if err != nil {
					warn("monitor-direct-probe")
				}
				return ok && err == nil
			})
			legacyBatch := func() []serviceMonitorResult {
				batch := q.batch()
				filtered := batch[:0]
				for _, r := range batch {
					if monitorDirectOwner(directEpochs, r.CheckedAt) == 0 {
						filtered = append(filtered, r)
					}
				}
				return filtered
			}
			// At slower metric intervals keep the legacy lane, rather than silently
			// making otherwise healthy monitoring updates less frequent.
			inline := spool != nil && policy.HistoryReplay == 1 && policy.HistoryInline == 1 && cfg.ReportInterval <= 60
			// Sparse-only plans have no guaranteed regular carrier. Keep the
			// previously supported paced one-block HTTP replay for these nodes.
			dense := false
			for _, task := range policy.Tasks {
				if task.IntervalSeconds <= 60 {
					dense = true
					break
				}
			}
			inline = inline && dense && !now.Before(inlineRetryAt) && monitorDirectOwner(directEpochs, currentClock.UnixMilli()) == 0
			if !inline {
				a.monitorInlineReplay.clear()
			}
			if inline && now.Before(strictLease) {
				scope := serviceMonitorSpoolScope(session)
				if acked, live := a.monitorInlineReplay.takeLive(scope); len(acked) != 0 {
					inlineFailures = 0
					receipt := serviceMonitorReceipt{Schema: serviceMonitorProtocol, Accepted: resultKeys(acked)}
					q.acknowledge(acked, receipt)
					if err := spool.acknowledge(ctx, scope, acked, receipt); err != nil {
						warn("monitor-replay-ack")
					}
					if live {
						if offline {
							nextLoad = now
						}
						offline, liveConfirmed = false, true
					}
				}
				a.monitorInlineReplay.extendLive(scope, strictLease)
				if a.monitorInlineReplay.historyTimedOut(scope, now) {
					// Even with healthy live receipts the history field may
					// never fit the main report, or the proxy may strip only
					// its receipt. Preserve the spool and retry using the
					// already throttled legacy endpoint—not both routes.
					inlineRetryAt = now.Add(2 * serviceMonitorLease)
					inline = false
					a.monitorInlineReplay.clear()
				}
				if inline && a.monitorInlineReplay.releaseExpiredLive(scope, now) {
					markOffline(now)
					inlineFailures++
					if inlineFailures >= 2 {
						// Plan support is necessary but not sufficient: a
						// proxy may strip receipts or keep an old WSS backend.
						// Keep both lanes on just the old transport for a
						// bounded period, independently of plan refreshes.
						inlineRetryAt = now.Add(2 * serviceMonitorLease)
						inlineFailures = 0
						inline = false
						a.monitorInlineReplay.clear()
					}
				}
				if inline && len(q.result) > 0 && !now.Before(nextSend) && !a.monitorInlineReplay.livePending() {
					batch := legacyBatch()
					if offline {
						floor := clockNow(now).Add(-2 * time.Minute).UnixMilli()
						buf := batch[:0]
						for _, sample := range batch {
							if sample.CheckedAt >= floor {
								buf = append(buf, sample)
							}
						}
						batch = buf
					}
					if len(batch) > 0 && !stageInlineMonitorLive(ctx, &a.monitorInlineReplay, spool, scope, batch, now, clockNow(now), strictLease) {
						warn("monitor-replay-save")
						inlineRetryAt = now.Add(2 * serviceMonitorLease)
						inline = false
						a.monitorInlineReplay.clear()
						// Do not move nextSend into the future; send the
						// live batch on the legacy route in this same tick.
					} else {
						nextSend = now.Add(serviceMonitorReportEvery)
					}
				}
			}
			if !inline && len(q.result) > 0 && !now.Before(nextSend) {
				nextSend = now.Add(serviceMonitorReportEvery)
				batch := legacyBatch()
				if offline {
					at := clockNow(now).Add(-2 * time.Minute).UnixMilli()
					filtered := batch[:0]
					for _, r := range batch {
						if r.CheckedAt >= at {
							filtered = append(filtered, r)
						}
					}
					batch = filtered
				}
				if len(batch) > 0 {
					receipt, err := client.send(ctx, session, batch)
					switch {
					case err == nil:
						sendBackoff = 0
						q.acknowledge(batch, receipt)
						if spool != nil && policy.HistoryReplay == 1 {
							if err := spool.acknowledge(ctx, serviceMonitorSpoolScope(session), batch, receipt); err != nil {
								warn("monitor-replay-ack")
							}
							if len(serviceMonitorTerminal(batch, serviceMonitorReceipt{Accepted: receipt.Accepted})) > 0 {
								if offline {
									nextLoad = now
								}
								offline, liveConfirmed = false, true
							}
						}
					case errors.Is(err, errServiceMonitorUnsupported):
						disable()
						nextLoad = time.Now().Add(serviceMonitorOldRetry)
					case errors.Is(err, errServiceMonitorAuth):
						disable()
						nextLoad = time.Now().Add(serviceMonitorLease)
					default:
						markOffline(now)
						sendBackoff = serviceMonitorNextBackoff(max(sendBackoff, serviceMonitorReportEvery))
						nextSend = now.Add(sendBackoff)
					}
				}
			}
			if inline && liveConfirmed && now.Before(strictLease) {
				scope := serviceMonitorSpoolScope(session)
				if acked := a.monitorInlineReplay.confirmed(scope); len(acked) != 0 {
					if err := spool.acknowledge(ctx, scope, acked, serviceMonitorReceipt{Schema: serviceMonitorProtocol, Accepted: resultKeys(acked)}); err != nil {
						warn("monitor-replay-ack")
					} else {
						accepted, rejected := a.monitorInlineReplay.historyCounts()
						a.log.debugf("inline monitoring history settled: accepted=%d terminal_rejected=%d", accepted, rejected)
						a.monitorInlineReplay.clearBatch()
					}
				}
				if a.monitorInlineReplay.empty() && !now.Before(nextInlineRead) {
					nextInlineRead = now.Add(serviceMonitorReportEvery)
					batch, err := spool.pending(ctx, scope, clockNow(now), policy.ReplayFloorMS)
					if err != nil {
						warn("monitor-replay-read")
					} else if len(batch) != 0 {
						a.monitorInlineReplay.stage(scope, batch, now, strictLease)
					}
				} else {
					a.monitorInlineReplay.extend(scope, strictLease)
				}
				// The standalone lane is disabled for a negotiated session.
				continue
			}
			// Live reports always get the first slot. A replay failure never
			// delays nextSend or allows an old sample to become live status.
			if !inline && spool != nil && policy.HistoryReplay == 1 && liveConfirmed && now.Before(strictLease) && !now.Before(nextReplay) {
				nextReplay = now.Add(serviceMonitorReportEvery)
				scope := serviceMonitorSpoolScope(session)
				batch, err := spool.pending(ctx, scope, clockNow(now), policy.ReplayFloorMS)
				if err != nil {
					warn("monitor-replay-read")
					continue
				}
				if len(batch) == 0 {
					continue
				}
				receipt, err := client.sendLane(ctx, session, batch, true)
				if err == nil {
					if err := spool.acknowledge(ctx, scope, batch, receipt); err != nil {
						warn("monitor-replay-ack")
					}
				} else {
					nextReplay = now.Add(serviceMonitorHistoryWindow)
					if errors.Is(err, errServiceMonitorAuth) || errors.Is(err, errServiceMonitorUnsupported) {
						disable()
						nextLoad = now.Add(serviceMonitorLease)
					}
				}
			}
		}
	}
}
