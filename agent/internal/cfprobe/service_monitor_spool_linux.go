//go:build linux && (amd64 || arm64)

package cfprobe

import (
	"context"
	"encoding/json"
	"path/filepath"
	"time"
)

const serviceMonitorMaxQueued = 20_000

type sqliteServiceMonitorSpool struct{ *sqliteOfflineHistory }

func openServiceMonitorSpool(ctx context.Context, dir string) (serviceMonitorSpool, error) {
	h, err := openOfflineHistory(ctx, filepath.Join(dir, "monitor-history.sqlite"))
	if err != nil {
		return nil, err
	}
	_, err = h.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS monitor_replay(
 scope TEXT NOT NULL, task TEXT NOT NULL, rev INTEGER NOT NULL, ts INTEGER NOT NULL,
 historical INTEGER NOT NULL, payload TEXT NOT NULL,
 PRIMARY KEY(scope,ts,task,rev)) WITHOUT ROWID`)
	if err != nil {
		_ = h.db.Close()
		return nil, err
	}
	if _, err = h.db.ExecContext(ctx, "CREATE INDEX IF NOT EXISTS monitor_replay_expire ON monitor_replay(ts)"); err != nil {
		_ = h.db.Close()
		return nil, err
	}
	return &sqliteServiceMonitorSpool{h}, nil
}
func (q *sqliteServiceMonitorSpool) close() error { return q.db.Close() }
func (q *sqliteServiceMonitorSpool) put(ctx context.Context, scope string, result serviceMonitorResult, offline bool, now time.Time) error {
	p, err := json.Marshal(result)
	if err != nil {
		return err
	}
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "DELETE FROM monitor_replay WHERE ts<?", now.Add(-serviceMonitorHistoryTTL).UnixMilli()); err != nil {
		return err
	}
	// A healthy Agent still sends the most recent result once a minute.
	// Do not synthesize extra chart samples for healthy intermediate probes.
	if !offline {
		if _, err = tx.ExecContext(ctx, "DELETE FROM monitor_replay WHERE scope=? AND task=? AND historical=0 AND ts<?", scope, result.ID, result.CheckedAt); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO monitor_replay(scope,task,rev,ts,historical,payload) VALUES(?,?,?,?,?,?)
 ON CONFLICT(scope,ts,task,rev) DO UPDATE SET historical=1 WHERE excluded.historical=1 AND monitor_replay.historical=0`,
		scope, result.ID, result.Revision, result.CheckedAt, offline, string(p)); err != nil {
		return err
	}
	// Bound all identities together; oldest expired data is removed first.
	if _, err = tx.ExecContext(ctx, `DELETE FROM monitor_replay WHERE (scope,ts,task,rev) IN (
  SELECT scope,ts,task,rev FROM monitor_replay ORDER BY ts DESC LIMIT -1 OFFSET ?)`, serviceMonitorMaxQueued); err != nil {
		return err
	}
	return tx.Commit()
}
func (q *sqliteServiceMonitorSpool) promote(ctx context.Context, scope string) error {
	_, err := q.db.ExecContext(ctx, "UPDATE monitor_replay SET historical=1 WHERE scope=? AND historical=0", scope)
	return err
}
func (q *sqliteServiceMonitorSpool) pending(ctx context.Context, scope string, now time.Time, floor int64) ([]serviceMonitorResult, error) {
	expired := now.Add(-serviceMonitorHistoryTTL).UnixMilli()
	if _, err := q.db.ExecContext(ctx, "DELETE FROM monitor_replay WHERE ts<? OR (scope=? AND ts<?)", expired, scope, floor); err != nil {
		return nil, err
	}
	// Include orphaned unacknowledged live samples after restart, but never
	// race the live lane for recent results.
	ready := now.Add(-2 * time.Minute).UnixMilli()
	var first int64
	if err := q.db.QueryRowContext(ctx, "SELECT COALESCE(MIN(ts),0) FROM monitor_replay WHERE scope=? AND ts<=?", scope, ready).Scan(&first); err != nil || first == 0 {
		return nil, err
	}
	width := serviceMonitorHistoryWindow.Milliseconds()
	rows, err := q.db.QueryContext(ctx, "SELECT payload FROM monitor_replay WHERE scope=? AND ts<=? AND ts<? ORDER BY ts,task,rev LIMIT ?", scope, ready, (first/width+1)*width, serviceMonitorHistoryLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var batch []serviceMonitorResult
	for rows.Next() {
		var body string
		var r serviceMonitorResult
		if err := rows.Scan(&body); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(body), &r); err != nil {
			return nil, err
		}
		batch = append(batch, r)
	}
	return batch, rows.Err()
}
func (q *sqliteServiceMonitorSpool) acknowledge(ctx context.Context, scope string, batch []serviceMonitorResult, receipt serviceMonitorReceipt) error {
	keys := serviceMonitorTerminal(batch, receipt)
	if len(keys) == 0 {
		return nil
	}
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, k := range keys {
		if _, err = tx.ExecContext(ctx, "DELETE FROM monitor_replay WHERE scope=? AND task=? AND rev=? AND ts=?", scope, k.ID, k.Revision, k.CheckedAt); err != nil {
			return err
		}
	}
	return tx.Commit()
}
