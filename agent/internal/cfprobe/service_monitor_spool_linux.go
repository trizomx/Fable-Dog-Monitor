//go:build linux && (amd64 || arm64)

package cfprobe

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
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
	return q.pendingOwned(ctx, scope, now, floor, now.Add(-2*time.Minute).UnixMilli(), false)
}
func (q *sqliteServiceMonitorSpool) pendingDirect(ctx context.Context, scope string, now time.Time) ([]serviceMonitorResult, error) {
	ready := now.Add(-2*time.Minute).Truncate(serviceMonitorHistoryWindow).UnixMilli() - 1
	return q.pendingOwned(ctx, scope, now, 0, ready, true)
}
func directSpoolHasSchema(ctx context.Context, tx *sql.Tx) (bool, error) {
	var has bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='monitor_direct_agent_epochs')").Scan(&has)
	return has, err
}
func (q *sqliteServiceMonitorSpool) pendingOwned(ctx context.Context, scope string, now time.Time, floor, ready int64, direct bool) ([]serviceMonitorResult, error) {
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	has, err := directSpoolHasSchema(ctx, tx)
	if err != nil {
		return nil, err
	}
	var enrolled bool
	if has {
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM monitor_direct_agent_epochs WHERE scope=?)", scope).Scan(&enrolled); err != nil {
			return nil, err
		}
	}
	if direct && !enrolled {
		return nil, nil
	}
	expired := now.Add(-serviceMonitorHistoryTTL).UnixMilli()
	if enrolled || floor < expired {
		floor = expired
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM monitor_replay WHERE ts<? OR (scope=? AND ts<?)", expired, scope, floor); err != nil {
		return nil, err
	}
	filter := "scope=? AND ts<=?"
	argv := []any{scope, ready}
	if enrolled {
		filter += " AND COALESCE((SELECT e.d1 FROM monitor_direct_agent_epochs e WHERE e.scope=monitor_replay.scope AND e.start<=monitor_replay.ts ORDER BY start DESC LIMIT 1),0)=?"
		argv = append(argv, direct)
	}
	var first int64
	if err = tx.QueryRowContext(ctx, "SELECT COALESCE(MIN(ts),0) FROM monitor_replay WHERE "+filter, argv...).Scan(&first); err != nil {
		return nil, err
	}
	if first == 0 {
		return nil, tx.Commit()
	}
	width := serviceMonitorHistoryWindow.Milliseconds()
	rows, err := tx.QueryContext(ctx, "SELECT payload FROM monitor_replay WHERE scope=? AND ts>=? AND ts<=? AND ts<? ORDER BY ts,task,rev LIMIT ?", scope, first, ready, (first/width+1)*width, serviceMonitorHistoryLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var batch []serviceMonitorResult
	for rows.Next() {
		var body string
		var r serviceMonitorResult
		if err = rows.Scan(&body); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(body), &r); err != nil {
			return nil, err
		}
		batch = append(batch, r)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return batch, tx.Commit()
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

// Only authenticated plan metadata can create a local fence. Retention and
// ownership are independent; syncing future or old fences deletes no data.
func (q *sqliteServiceMonitorSpool) syncDirectEpochs(ctx context.Context, scope string, in []monitorDirectEpoch) ([]monitorDirectEpoch, error) {
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	exists, err := directSpoolHasSchema(ctx, tx)
	if err != nil {
		return nil, err
	}
	if !exists && len(in) == 0 {
		return nil, nil
	}
	if !exists {
		for _, ddl := range []string{
			"CREATE TABLE IF NOT EXISTS monitor_direct_agent_epochs(scope TEXT NOT NULL,start INTEGER NOT NULL,d1 INTEGER NOT NULL,PRIMARY KEY(scope,start)) WITHOUT ROWID",
			"CREATE TABLE IF NOT EXISTS monitor_direct_probe_spacing(scope TEXT NOT NULL,task TEXT NOT NULL,rev INTEGER NOT NULL,ts INTEGER NOT NULL,PRIMARY KEY(scope,task)) WITHOUT ROWID",
		} {
			if _, err = tx.ExecContext(ctx, ddl); err != nil {
				return nil, err
			}
		}
	}
	changed := false
	for _, e := range in {
		result, err := tx.ExecContext(ctx, "INSERT INTO monitor_direct_agent_epochs VALUES (?,?,?) ON CONFLICT DO NOTHING", scope, e.Starts, e.D1)
		if err != nil {
			return nil, err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return nil, err
		}
		changed = changed || n > 0
		var owned bool
		if err = tx.QueryRowContext(ctx, "SELECT d1 FROM monitor_direct_agent_epochs WHERE scope=? AND start=?", scope, e.Starts).Scan(&owned); err != nil {
			return nil, err
		}
		if owned != e.D1 {
			return nil, errors.New("monitor ownership conflict")
		}
	}
	if changed {
		if _, err = tx.ExecContext(ctx, "UPDATE monitor_replay SET historical=1 WHERE scope=? AND historical=0", scope); err != nil {
			return nil, err
		}
	}
	rows, err := tx.QueryContext(ctx, "SELECT start,d1 FROM monitor_direct_agent_epochs WHERE scope=? ORDER BY start LIMIT 129", scope)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []monitorDirectEpoch
	for rows.Next() {
		var e monitorDirectEpoch
		if err = rows.Scan(&e.Starts, &e.D1); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(out) > 128 {
		return nil, errors.New("too many monitor ownership epochs")
	}
	return out, tx.Commit()
}

func (q *sqliteServiceMonitorSpool) reserveDirectProbe(ctx context.Context, scope string, task serviceMonitorTask, stamp int64) (bool, error) {
	// Force cadence across scheduler restarts and task reloads. A corrupt
	// clock fails closed; it must not produce an oversized durable bucket.
	if task.IntervalSeconds != 30 && task.IntervalSeconds != 60 {
		return false, nil
	}
	result, err := q.db.ExecContext(ctx, `INSERT INTO monitor_direct_probe_spacing(scope,task,rev,ts) VALUES (?1,?2,?3,?4)
	 ON CONFLICT(scope,task) DO UPDATE SET rev=excluded.rev,ts=excluded.ts WHERE
	 monitor_direct_probe_spacing.rev<>excluded.rev OR monitor_direct_probe_spacing.ts+?5<=excluded.ts`, scope, task.ID, task.Revision, stamp, int64(task.IntervalSeconds)*1000)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

// Opening SQLite is lazy and an existing database might still be read-only
// or full. Use a committed actual mutation before granting D1 capability.
func (q *sqliteServiceMonitorSpool) proveDirectWritable(ctx context.Context) error {
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "CREATE TABLE IF NOT EXISTS monitor_direct_writable(id INTEGER PRIMARY KEY CHECK(id=1), stamp INTEGER NOT NULL)"); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO monitor_direct_writable(id,stamp) VALUES(1,1) ON CONFLICT(id) DO UPDATE SET stamp=stamp+1"); err != nil {
		return err
	}
	return tx.Commit()
}
