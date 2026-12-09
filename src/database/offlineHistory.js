// Replay is never an input to the latest-state cache, alerting, or the live
// broadcaster. The only reader of this table is historical graph rendering.
export const OFFLINE_HISTORY_MAX_AGE_MS = 24 * 3_600_000;
export const OFFLINE_HISTORY_MAX_BATCH = 30;
export const OFFLINE_HISTORY_METRICS = Object.freeze([
  'cpu', 'ram_total', 'ram_used', 'swap_total', 'swap_used',
  'disk_total', 'disk_used', 'net_in_speed', 'net_out_speed',
  'net_rx', 'net_tx', 'processes', 'tcp_conn', 'udp_conn'
]);

export async function ensureOfflineHistoryTable(db) {
  const result = await db.prepare(`
    CREATE TABLE IF NOT EXISTS agent_offline_history (
      server_id TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      metrics TEXT NOT NULL,
      PRIMARY KEY (server_id, timestamp),
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `).run();
  if (result?.success === false) throw new Error('Offline history schema unavailable');
}

export async function persistOfflineHistory(db, serverId, samples) {
  await ensureOfflineHistoryTable(db);
  const insert = db.prepare(`
    INSERT INTO agent_offline_history (server_id, timestamp, metrics)
    VALUES (?, ?, ?)
    ON CONFLICT (server_id, timestamp) DO NOTHING
  `);
  // D1 batch is transactional. A statement failure rolls back the entire set.
  const canonical = samples.map(sample => ({
    ts: sample.ts,
    metrics: JSON.stringify(Object.fromEntries(
      OFFLINE_HISTORY_METRICS.filter(key => Object.hasOwn(sample.metrics, key))
        .map(key => [key, sample.metrics[key]])
    ))
  }));
  const verify = db.prepare(`
    SELECT timestamp, metrics FROM agent_offline_history
    WHERE server_id = ? AND timestamp IN (${canonical.map(() => '?').join(', ')})
  `).bind(serverId, ...canonical.map(sample => sample.ts));
  const results = await db.batch([
    ...canonical.map(sample => insert.bind(serverId, sample.ts, sample.metrics)),
    verify
  ]);
  if (!Array.isArray(results) || results.length !== samples.length + 1 ||
      results.some(result => result?.success !== true) ||
      !Array.isArray(results.at(-1).results)) {
    throw new Error('Offline history batch was not confirmed');
  }
  const persisted = new Map(results.at(-1).results.map(row => [row.timestamp, row.metrics]));
  return canonical.filter(sample => persisted.get(sample.ts) === sample.metrics).map(sample => sample.ts);
}

export async function mergeOfflineHistory(db, serverId, start, end, interval, liveRows, columns) {
  let rows;
  try {
    ({ results: rows } = await db.prepare(`
      WITH ranked AS (
        SELECT timestamp, metrics,
          ROW_NUMBER() OVER (PARTITION BY CAST(timestamp / ? AS INTEGER) ORDER BY timestamp) AS seq
        FROM agent_offline_history WHERE server_id = ? AND timestamp >= ? AND timestamp < ?
      )
      SELECT timestamp, metrics FROM ranked WHERE seq = 1 ORDER BY timestamp
    `).bind(interval, serverId, start, end).all());
  } catch (error) {
    // Older databases / sites that never used the optional endpoint have no table yet.
    if (!String(error?.message || '').includes('no such table: agent_offline_history')) {
      console.warn('[Replay] Historical overlay unavailable:', error?.message || error);
    }
    return liveRows;
  }
  if (!Array.isArray(rows) || !rows.length) return liveRows;
  // Live values always win within a chart bucket; offline points only fill
  // holes and cannot double the number of sampled points in a range.
  const buckets = new Set(liveRows.map(row => Math.floor(Number(row.timestamp) / interval)));
  const merged = [...liveRows];
  const allowed = new Set(OFFLINE_HISTORY_METRICS);
  for (const row of rows) {
    const bucket = Math.floor(Number(row.timestamp) / interval);
    if (buckets.has(bucket)) continue;
    const metrics = JSON.parse(row.metrics);
    const values = Object.fromEntries(columns.filter(key => allowed.has(key) && Object.hasOwn(metrics, key))
      .map(key => [key, metrics[key]]));
    if (!Object.keys(values).length) continue;
    merged.push({ timestamp: row.timestamp, ...values });
    buckets.add(bucket);
  }
  return merged;
}

export async function pruneOfflineHistory(db, cutoff) {
  try {
    // Bound the routine cleanup; deletion keeps the table small without a new timer.
    const perIteration = 2_000;
    await db.prepare(`
      DELETE FROM agent_offline_history
      WHERE (server_id, timestamp) IN (
        SELECT server_id, timestamp FROM agent_offline_history WHERE timestamp < ? LIMIT ?
      )
    `).bind(cutoff, perIteration).run();
  } catch (error) {
    if (!String(error?.message || '').includes('no such table: agent_offline_history')) throw error;
  }
}
