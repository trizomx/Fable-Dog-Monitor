package cfprobe

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"sync"
	"time"
)

const monitorDirectAckHeader = "X-Monitor-Direct-Ack"
const monitorDirectPreviewAckHeader = "X-Monitor-Direct-Preview-Ack"

type monitorDirectEpoch struct {
	Starts int64 "json:\"starts\""
	D1     bool  "json:\"d1\""
}
type monitorDirectPlan struct {
	Schema   int                  "json:\"schema\""
	Epochs   []monitorDirectEpoch "json:\"epochs\""
	ActiveD1 bool                 "json:\"active_d1\""
}

func validDirectPlan(d *monitorDirectPlan) bool {
	if d == nil {
		return true
	}
	if d.Schema != 1 || len(d.Epochs) == 0 || len(d.Epochs) > 128 {
		return false
	}
	var before int64
	for _, e := range d.Epochs {
		if e.Starts <= before || e.Starts%serviceMonitorHistoryWindow.Milliseconds() != 0 {
			return false
		}
		before = e.Starts
	}
	return true
}

type directMonitorSpool interface {
	serviceMonitorSpool
	syncDirectEpochs(context.Context, string, []monitorDirectEpoch) ([]monitorDirectEpoch, error)
	proveDirectWritable(context.Context) error
	pendingDirect(context.Context, string, time.Time) ([]serviceMonitorResult, error)
	reserveDirectProbe(context.Context, string, serviceMonitorTask, int64) (bool, error)
}

func monitorDirectOwner(epochs []monitorDirectEpoch, stamp int64) int64 {
	for i := len(epochs) - 1; i >= 0; i-- {
		if epochs[i].Starts <= stamp {
			if epochs[i].D1 {
				return epochs[i].Starts
			}
			break
		}
	}
	return 0
}

type monitorDirectArchive struct {
	Schema  int                    "json:\"schema\""
	Epoch   int64                  "json:\"epoch\""
	Results []serviceMonitorResult "json:\"results\""
	Hash    string                 "json:\"sha256\""
}
type monitorDirectPreview struct {
	inlineMonitorBatch
	Epoch int64 "json:\"epoch\""
}
type monitorDirectMailbox struct {
	mu        sync.Mutex
	scope     string
	archive   monitorDirectArchive
	preview   monitorDirectPreview
	archSent  bool
	archAck   bool
	preAck    bool
	archRetry time.Time
	preRetry  time.Time
}

func (m *monitorDirectMailbox) reset(scope string) {
	m.scope = scope
	m.archive = monitorDirectArchive{}
	m.preview = monitorDirectPreview{}
	m.archSent = false
	m.archAck = false
	m.preAck = false
	m.archRetry = time.Time{}
	m.preRetry = time.Time{}
}
func (m *monitorDirectMailbox) clear() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.reset("")
}
func (m *monitorDirectMailbox) stage(scope string, archive []serviceMonitorResult, archEpoch int64, preview []serviceMonitorResult, previewEpoch int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if scope != m.scope {
		m.reset(scope)
	}
	if len(archive) > 0 && archEpoch > 0 && len(m.archive.Results) == 0 {
		for n := min(len(archive), serviceMonitorHistoryLimit); n > 0; n-- {
			b := serviceMonitorBatch{Schema: 1, Results: archive[:n]}
			raw, err := json.Marshal(b)
			if err != nil {
				break
			}
			digest := sha256.Sum256(raw)
			choice := monitorDirectArchive{Schema: 1, Epoch: archEpoch, Results: b.Results, Hash: hex.EncodeToString(digest[:])}
			wire, err := json.Marshal(choice)
			if err == nil && len(wire) <= monitorInlineBytes {
				m.archive = choice
				break
			}
		}
	}
	if len(preview) > 0 && previewEpoch > 0 {
		if len(m.preview.Results) > 0 && m.preview.Epoch == previewEpoch && m.preview.Results[0].CheckedAt == preview[0].CheckedAt {
			return
		}
		var id [16]byte
		if _, err := rand.Read(id[:]); err != nil {
			return
		}
		m.preview = monitorDirectPreview{inlineMonitorBatch: inlineMonitorBatch{ID: hex.EncodeToString(id[:]), Schema: 1, Results: preview}, Epoch: previewEpoch}
		m.preAck = false
	}
}
func (m *monitorDirectMailbox) attach(cfg Config, now time.Time, base []byte) []byte {
	if !offlineHistoryEnabled(cfg) || len(base) == 0 || base[len(base)-1] != '}' {
		return base
	}
	prefix := []byte("," + "\"monitor_direct\":")
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.scope != serviceMonitorSpoolScope(serviceMonitorSessionFor(cfg)) || m.scope == "" {
		return base
	}
	var request struct {
		Live  *monitorDirectPreview "json:\"live,omitempty\""
		Block *monitorDirectArchive "json:\"block,omitempty\""
	}
	if len(m.preview.Results) > 0 && !m.preAck && !now.Before(m.preRetry) {
		request.Live = &m.preview
	}
	if len(m.archive.Results) > 0 && !m.archAck && !now.Before(m.archRetry) {
		request.Block = &m.archive
	}
	if request.Live == nil && request.Block == nil {
		return base
	}
	wire, err := json.Marshal(request)
	if err != nil || len(base)+len(wire)+len(prefix) > monitorReportFrameBytes {
		return base
	}
	if request.Live != nil {
		m.preRetry = now.Add(serviceMonitorReportEvery)
	}
	if request.Block != nil {
		m.archSent = true
		m.archRetry = now.Add(monitorInlineSpacing)
	}
	next := make([]byte, 0, len(base)+len(wire)+len(prefix))
	next = append(next, base[:len(base)-1]...)
	next = append(next, prefix...)
	next = append(next, wire...)
	return append(next, '}')
}
func (m *monitorDirectMailbox) ack(cfg Config, arch, pre string) {
	if arch == "" && pre == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.scope != serviceMonitorSpoolScope(serviceMonitorSessionFor(cfg)) {
		return
	}
	if pre != "" && pre == m.preview.ID {
		m.preAck = true
	}
	if m.archSent && len(m.archive.Results) > 0 && arch == strconv.FormatInt(m.archive.Epoch, 10)+":"+m.archive.Hash+":"+strconv.Itoa(len(m.archive.Results)) {
		m.archAck = true
	}
}
func (m *monitorDirectMailbox) confirmed(scope string) (archive, preview []serviceMonitorResult, needArchive bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if scope != m.scope {
		return nil, nil, true
	}
	if m.archAck {
		archive = m.archive.Results
	}
	if m.preAck {
		preview = m.preview.Results
		m.preview = monitorDirectPreview{}
		m.preAck = false
	}
	return archive, preview, len(m.archive.Results) == 0
}
func (m *monitorDirectMailbox) flushed(scope string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if scope == m.scope && m.archAck {
		m.archive = monitorDirectArchive{}
		m.archAck = false
		m.archSent = false
	}
}

func monitorDirectPlanMode(ctx context.Context, s serviceMonitorSpool) string {
	direct, ok := s.(directMonitorSpool)
	if !ok || direct.proveDirectWritable(ctx) != nil {
		return "drain"
	}
	return "2"
}
