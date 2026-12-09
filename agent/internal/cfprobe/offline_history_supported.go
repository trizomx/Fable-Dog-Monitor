//go:build linux && (amd64 || arm64)

package cfprobe

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

const offlineHistorySupported = true
const offlineRetention = 24 * time.Hour
const offlineCapturePeriod = time.Minute
const offlineMaxBatch = 30
const offlineMaxPages = 2048

type offlineSample struct {
	TS      int64              `json:"ts"`
	Metrics map[string]float64 `json:"metrics"`
}

type sqliteOfflineHistory struct{ db *sql.DB }

func openOfflineHistory(ctx context.Context, path string) (*sqliteOfflineHistory, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}

	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	for _, query := range []string{
		"PRAGMA busy_timeout=1000",
		"PRAGMA page_size=4096",
		fmt.Sprintf("PRAGMA max_page_count=%d", offlineMaxPages),
		"PRAGMA synchronous=FULL",
		"CREATE TABLE IF NOT EXISTS replay (scope TEXT NOT NULL, minute INTEGER NOT NULL, ts INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(scope,minute)) WITHOUT ROWID",
	} {
		if _, err := db.ExecContext(ctx, query); err != nil {
			_ = db.Close()
			return nil, err
		}
	}
	return &sqliteOfflineHistory{db}, nil
}

func (h *sqliteOfflineHistory) prune(ctx context.Context, now time.Time) error {
	_, err := h.db.ExecContext(ctx, "DELETE FROM replay WHERE ts < ?", now.Add(-offlineRetention).UnixMilli())
	return err
}

func (h *sqliteOfflineHistory) add(ctx context.Context, scope string, sample offlineSample) error {
	payload, err := json.Marshal(sample.Metrics)
	if err != nil {
		return err
	}
	_, err = h.db.ExecContext(ctx,
		"INSERT INTO replay(scope, minute, ts, payload) VALUES (?, ?, ?, ?) ON CONFLICT(scope,minute) DO NOTHING",
		scope, sample.TS/60_000, sample.TS, payload)
	return err
}

func (h *sqliteOfflineHistory) pending(ctx context.Context, scope string) ([]offlineSample, error) {
	rows, err := h.db.QueryContext(ctx, "SELECT ts,payload FROM replay WHERE scope=? ORDER BY minute LIMIT ?", scope, offlineMaxBatch)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var samples []offlineSample
	for rows.Next() {
		var sample offlineSample
		var payload []byte
		if err := rows.Scan(&sample.TS, &payload); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(payload, &sample.Metrics); err != nil {
			return nil, err
		}
		samples = append(samples, sample)
	}
	return samples, rows.Err()
}

func (h *sqliteOfflineHistory) acknowledge(ctx context.Context, scope string, timestamps []int64) error {
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, ts := range timestamps {
		if _, err := tx.ExecContext(ctx, "DELETE FROM replay WHERE scope=? AND minute=? AND ts=?", scope, ts/60_000, ts); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func offlineDestination(cfg Config) (string, string, error) {
	u, err := url.Parse(cfg.WorkerURL)
	if err != nil || u.Host == "" || u.User != nil || cfg.ServerID == "" {
		return "", "", errors.New("invalid replay destination")
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")) {
		return "", "", errors.New("history replay requires HTTPS (loopback can use HTTP)")
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/history"
	u.RawPath, u.RawQuery, u.Fragment = "", "", ""
	address := u.String()
	scopeURL := address
	if cfg.EndpointMigrationID != "" && cfg.EndpointMigrationTarget == cfg.WorkerURL && canonicalReportEndpoint(cfg.EndpointHistoryScope) != "" {
		scopeURL = strings.TrimRight(cfg.EndpointHistoryScope, "/") + "/history"
	}
	key := fmt.Sprintf("%x", sha256.Sum256([]byte(scopeURL+"\x00"+cfg.ServerID)))
	return address, key, nil
}

func uploadOfflineHistory(ctx context.Context, client *http.Client, address string, cfg Config, samples []offlineSample) ([]int64, int, int64, error) {
	body, err := json.Marshal(struct {
		Version int             `json:"version"`
		ID      string          `json:"id"`
		Secret  string          `json:"secret"`
		Samples []offlineSample `json:"samples"`
	}{1, cfg.ServerID, cfg.Secret, samples})
	if err != nil {
		return nil, 0, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, address, bytes.NewReader(body))
	if err != nil {
		return nil, 0, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", firstNonEmpty(cfg.UA, defaultUserAgent))
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnprocessableEntity {
		var failure struct {
			Oldest int64 `json:"oldest_ms"`
		}
		if err := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&failure); err == nil {
			return nil, resp.StatusCode, failure.Oldest, errors.New("remote replay retention exceeded")
		}
	}
	if resp.StatusCode != http.StatusOK {
		return nil, resp.StatusCode, 0, fmt.Errorf("replay HTTP %d", resp.StatusCode)
	}
	var receipt struct {
		Version  int     `json:"version"`
		Accepted []int64 `json:"accepted"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&receipt); err != nil ||
		receipt.Version != 1 || len(receipt.Accepted) == 0 || len(receipt.Accepted) > len(samples) {
		return nil, resp.StatusCode, 0, errors.New("invalid replay receipt")
	}
	sent := make(map[int64]bool, len(samples))
	for _, s := range samples {
		sent[s.TS] = true
	}
	for _, ts := range receipt.Accepted {
		if !sent[ts] {
			return nil, resp.StatusCode, 0, errors.New("invalid replay receipt timestamp")
		}
		delete(sent, ts)
	}
	return receipt.Accepted, resp.StatusCode, 0, nil
}

type independentHistorySampler struct {
	net      NetBytes
	netAt    time.Time
	cpu      cpuTimes
	cpuValid bool
}

// Independent counters: the realtime CPU/network baselines are never touched.
func (s *independentHistorySampler) metrics(ctx context.Context, cfg Config, now time.Time) map[string]float64 {
	m := make(map[string]float64)
	if c, ok := readProcCPUTimes(); ok {
		if !s.cpuValid {
			// Seed an independent baseline even on the first minute after a
			// disconnected boot. This wait never runs on the live report loop.
			timer := time.NewTimer(150 * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil
			case <-timer.C:
				s.cpu, s.cpuValid = c, true
				c, ok = readProcCPUTimes()
			}
		}
		if ok {
			if percent, ok := cpuUsagePercent(s.cpu, c); ok {
				m["cpu"] = percent
			}
			s.cpu = c
		}
	}
	if mem, ok := readMemoryStats(); ok {
		m["ram_total"] = float64(mem.MemTotalMB)
		m["ram_used"] = float64(mem.MemUsedMB)
		m["swap_total"] = float64(mem.SwapTotalMB)
		m["swap_used"] = float64(mem.SwapUsedMB)
	}
	if n, err := readNetBytes(cfg.Interface); err == nil {
		m["net_rx"] = float64(n.RX)
		m["net_tx"] = float64(n.TX)
		if elapsed := now.Sub(s.netAt).Seconds(); !s.netAt.IsZero() && elapsed > 0 {
			m["net_in_speed"] = float64(counterDelta(s.net.RX, n.RX)) / elapsed
			m["net_out_speed"] = float64(counterDelta(s.net.TX, n.TX)) / elapsed
		}
		s.net, s.netAt = n, now
	}
	diskTotal, diskUsed, _ := diskUsageLinux()
	if diskTotal > 0 {
		m["disk_total"], m["disk_used"] = float64(diskTotal), float64(diskUsed)
	}
	m["processes"] = float64(linuxProcessCount())
	m["tcp_conn"] = float64(linuxConnCount("tcp") + linuxConnCount("tcp6"))
	m["udp_conn"] = float64(linuxConnCount("udp") + linuxConnCount("udp6"))
	return m
}

func (a *Agent) runOfflineHistory(ctx context.Context) {
	client := &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	defer client.CloseIdleConnections()
	var h *sqliteOfflineHistory
	defer func() {
		if h != nil {
			_ = h.db.Close()
		}
	}()
	var lastScope string
	var sampler independentHistorySampler
	var nextCapture, nextUpload, nextPrune time.Time
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-a.offlineHistoryWake:
		case <-timer.C:
		}
		cfg := a.configSnapshot()
		if !offlineHistoryEnabled(cfg) || cfg.ServerID == "" || cfg.Secret == "" {
			if h != nil {
				_ = h.db.Close()
				h = nil
			}
			lastScope = ""
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			continue // No periodic work or database creation when disabled.
		}
		now := time.Now()
		address, scope, err := offlineDestination(cfg)
		if err != nil {
			a.log.warnfOnce("offline-dest", "history replay is unavailable: %v", err)
			resetTimer(timer, time.Minute)
			continue
		}
		if scope != lastScope {
			lastScope = scope
			sampler = independentHistorySampler{}
			nextCapture, nextUpload, nextPrune = time.Time{}, time.Time{}, time.Time{}
		}
		if h == nil {
			h, err = openOfflineHistory(ctx, filepath.Join(a.paths.ConfigDir, "offline-history.sqlite"))
			if err != nil {
				a.log.warnfOnce("offline-db", "history storage is unavailable: %v", err)
				resetTimer(timer, time.Minute)
				continue
			}
		}
		if !now.Before(nextPrune) {
			_ = h.prune(ctx, now)
			nextPrune = now.Add(time.Hour)
		}
		freshness := a.currentWSSReportIntervalForConfig(cfg) + 20*time.Second
		lastReceipt := a.offlineLiveReceipt.Load()
		live := lastReceipt != 0 && now.Sub(time.UnixMilli(lastReceipt)) <= freshness
		if !live && !now.Before(nextCapture) {
			metrics := sampler.metrics(ctx, cfg, now)
			ts, _ := a.clock.timestamp(time.Now())
			if len(metrics) != 0 {
				if err := h.add(ctx, scope, offlineSample{ts, metrics}); err != nil {
					a.log.warnfOnce("offline-save", "history sample not stored: %v", err)
				}
			}
			nextCapture = now.Add(offlineCapturePeriod)
		}
		if live && !now.Before(nextUpload) {
			nextUpload = now.Add(15 * time.Second)
			_ = h.prune(ctx, now)
			samples, err := h.pending(ctx, scope)
			if err == nil && len(samples) > 0 {
				accepted, status, oldest, err := uploadOfflineHistory(ctx, client, address, cfg, samples)
				switch {
				case err == nil:
					if err := h.acknowledge(ctx, scope, accepted); err != nil {
						a.log.warnfOnce("offline-ack-store", "history receipt not applied: %v", err)
					}
				case status == http.StatusNotFound || status == http.StatusMethodNotAllowed:
					nextUpload = now.Add(10 * time.Minute) // Older Worker, keep the queue.
				case status == http.StatusUnprocessableEntity &&
					oldest >= now.Add(-offlineRetention-time.Minute).UnixMilli() &&
					oldest <= now.Add(-offlineRetention+time.Minute).UnixMilli():
					_, _ = h.db.ExecContext(ctx, "DELETE FROM replay WHERE scope=? AND ts < ?", scope, oldest)
				default:
					nextUpload = now.Add(time.Minute)
					a.log.warnfOnce("offline-upload", "history retained for retry: %v", err)
				}
			} else if err != nil || len(samples) == 0 {
				nextUpload = now.Add(time.Minute)
			}
		}
		resetTimer(timer, 5*time.Second)
	}
}
