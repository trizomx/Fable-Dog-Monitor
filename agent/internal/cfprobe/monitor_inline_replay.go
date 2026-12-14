package cfprobe

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	monitorReplayAckHeader  = "X-Monitor-Replay-Ack"
	monitorLiveAckHeader    = "X-Monitor-Live-Ack"
	monitorInlineBytes      = 16 << 10
	monitorReportFrameBytes = 512 << 10
	monitorInlineSpacing    = 150 * time.Second
)

type inlineMonitorBatch struct {
	ID      string                 `json:"id"`
	Schema  int                    `json:"schema"`
	Results []serviceMonitorResult `json:"results"`
}

// SQLite ownership remains with the monitor scheduler. The normal metrics
// transport can attach a staged snapshot and attest to its matching receipt.
type monitorInlineReplay struct {
	mu              sync.Mutex
	scope           string
	batch           inlineMonitorBatch
	payload         []byte
	lease           time.Time
	historyStagedAt time.Time
	next            time.Time
	attempts        int
	acked           bool
	historyAccepted int
	historyRejected int
	liveScope       string
	live            inlineMonitorBatch
	livePayload     []byte
	liveLease       time.Time
	liveStagedAt    time.Time
	liveSentAt      time.Time
	liveSent        bool
	liveAcked       bool
	liveAccepted    bool
}

func resultKeys(batch []serviceMonitorResult) []serviceMonitorResultKey {
	keys := make([]serviceMonitorResultKey, 0, len(batch))
	for _, result := range batch {
		keys = append(keys, result.serviceMonitorResultKey)
	}
	return keys
}

func (r *monitorInlineReplay) stage(scope string, samples []serviceMonitorResult, now, lease time.Time) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.payload) != 0 {
		return
	}
	batch := inlineMonitorBatch{ID: hex.EncodeToString(id[:]), Schema: serviceMonitorProtocol}
	for n := min(len(samples), serviceMonitorHistoryLimit); n > 0; n-- {
		batch.Results = samples[:n]
		p, err := json.Marshal(batch)
		if err != nil {
			return
		}
		if len(p) <= monitorInlineBytes {
			r.scope, r.batch, r.payload, r.lease = scope, batch, p, lease
			r.historyStagedAt = now
			return
		}
	}
}

func (r *monitorInlineReplay) stageLive(scope string, samples []serviceMonitorResult, now, lease time.Time) bool {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return false
	}
	batch := inlineMonitorBatch{ID: hex.EncodeToString(id[:]), Schema: serviceMonitorProtocol, Results: samples}
	payload, err := json.Marshal(batch)
	if err != nil || len(payload) > monitorInlineBytes {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.livePayload) != 0 {
		return false
	}
	r.liveScope, r.live, r.livePayload, r.liveLease = scope, batch, payload, lease
	r.liveStagedAt = now
	return true
}

func (r *monitorInlineReplay) attach(cfg Config, now time.Time, base []byte) []byte {
	if !offlineHistoryEnabled(cfg) || len(base) == 0 || base[len(base)-1] != '}' {
		return base
	}
	session := serviceMonitorSessionFor(cfg)
	if session.Scope.Endpoint == "" {
		return base
	}
	scope := serviceMonitorSpoolScope(session)
	r.mu.Lock()
	defer r.mu.Unlock()
	livePrefix := []byte(`,"monitor_live":`)
	historyPrefix := []byte(`,"monitor_replay":`)
	checkPrefix := []byte(`,"monitor_replay_check":"`)
	total := len(base) + len(livePrefix) + len(r.livePayload)
	if len(r.livePayload) == 0 || r.liveSent || r.liveScope != scope || !now.Before(r.liveLease) || total > monitorReportFrameBytes {
		return base
	}
	r.liveSent = true
	r.liveSentAt = now
	addHistory := len(r.payload) > 0 && !r.acked && r.scope == scope && now.Before(r.lease) &&
		!now.Before(r.next) && total+len(historyPrefix)+len(r.payload) <= monitorReportFrameBytes
	if addHistory {
		if r.attempts == 0 {
			r.next = now.Add(monitorInlineSpacing)
		} else {
			r.next = now.Add(serviceMonitorHistoryWindow)
		}
		r.attempts++
		total += len(historyPrefix) + len(r.payload)
	}
	checkHistory := !addHistory && r.attempts > 0 && !r.acked && r.scope == scope && total+len(checkPrefix)+len(r.batch.ID)+1 <= monitorReportFrameBytes
	if checkHistory {
		total += len(checkPrefix) + len(r.batch.ID) + 1
	}
	b := make([]byte, 0, total)
	b = append(b, base[:len(base)-1]...)
	b = append(b, livePrefix...)
	b = append(b, r.livePayload...)
	if addHistory {
		b = append(b, historyPrefix...)
		b = append(b, r.payload...)
	} else if checkHistory {
		b = append(b, checkPrefix...)
		b = append(b, r.batch.ID...)
		b = append(b, '"')
	}
	return append(b, '}')
}

func (r *monitorInlineReplay) ackLive(cfg Config, id string, accepted bool) {
	if id == "" || !offlineHistoryEnabled(cfg) {
		return
	}
	scope := serviceMonitorSpoolScope(serviceMonitorSessionFor(cfg))
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.liveSent && r.liveScope == scope && r.live.ID == id {
		r.liveAcked, r.liveAccepted = true, accepted
	}
}

func (r *monitorInlineReplay) ackHTTP(cfg Config, raw string, replay string) {
	id, flag, ok := strings.Cut(raw, ":")
	if !ok || (flag != "0" && flag != "1") {
		return
	}
	r.ackLive(cfg, id, flag == "1")
	history := strings.Split(replay, ":")
	if len(history) != 3 {
		return
	}
	accepted, errA := strconv.Atoi(history[1])
	rejected, errR := strconv.Atoi(history[2])
	if errA == nil && errR == nil {
		r.ack(cfg, history[0], accepted, rejected)
	}
}

func (r *monitorInlineReplay) extendLive(scope string, lease time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.liveScope == scope {
		r.liveLease = lease
	}
}

func (r *monitorInlineReplay) livePending() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.livePayload) != 0
}

func (r *monitorInlineReplay) releaseExpiredLive(scope string, now time.Time) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.liveScope != scope || len(r.livePayload) == 0 || r.liveAcked {
		return false
	}
	deadline := r.liveStagedAt.Add(2 * serviceMonitorReportEvery)
	if r.liveSent {
		deadline = r.liveSentAt.Add(serviceMonitorReportEvery)
	}
	if now.Before(deadline) {
		return false
	}
	r.clearLiveLocked()
	return true
}

func (r *monitorInlineReplay) clearLiveLocked() {
	r.liveScope = ""
	r.livePayload = nil
	r.live = inlineMonitorBatch{}
	r.liveLease, r.liveStagedAt, r.liveSentAt = time.Time{}, time.Time{}, time.Time{}
	r.liveSent, r.liveAcked, r.liveAccepted = false, false, false
}

func (r *monitorInlineReplay) takeLive(scope string) ([]serviceMonitorResult, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.liveAcked || scope != r.liveScope {
		return nil, false
	}
	samples, accepted := r.live.Results, r.liveAccepted
	r.clearLiveLocked()
	return samples, accepted
}

func (r *monitorInlineReplay) ack(cfg Config, id string, accepted, rejected int) {
	if id == "" || !offlineHistoryEnabled(cfg) {
		return
	}
	session := serviceMonitorSessionFor(cfg)
	if session.Scope.Endpoint == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.acked && r.attempts > 0 && id == r.batch.ID && r.scope == serviceMonitorSpoolScope(session) &&
		accepted >= 0 && rejected >= 0 && accepted <= len(r.batch.Results) && rejected == len(r.batch.Results)-accepted {
		r.acked = true
		r.historyAccepted, r.historyRejected = accepted, rejected
		// A lost or failed ACK uses capped backoff. Successful receipt still
		// honors the minimum spacing, as does the next batch.
		if r.attempts > 1 {
			r.next = r.next.Add(monitorInlineSpacing - serviceMonitorHistoryWindow)
		}
	}
}

func (r *monitorInlineReplay) confirmed(scope string) []serviceMonitorResult {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.acked && r.scope == scope {
		return r.batch.Results
	}
	return nil
}

func (r *monitorInlineReplay) historyTimedOut(scope string, now time.Time) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.scope == scope && len(r.payload) > 0 && !r.acked && now.Sub(r.historyStagedAt) >= serviceMonitorHistoryWindow
}

func (r *monitorInlineReplay) historyCounts() (int, int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.historyAccepted, r.historyRejected
}

func (r *monitorInlineReplay) empty() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.payload) == 0
}

func (r *monitorInlineReplay) extend(scope string, lease time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.scope == scope {
		r.lease = lease
	}
}

func (r *monitorInlineReplay) clearBatch() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.batch = inlineMonitorBatch{}
	r.payload = nil
	r.attempts = 0
	r.historyAccepted, r.historyRejected = 0, 0
	r.acked = false
}

func (r *monitorInlineReplay) clear() {
	r.clearBatch()
	r.mu.Lock()
	defer r.mu.Unlock()
	r.clearLiveLocked()
}
