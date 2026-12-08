import { SERVER_ONLINE_WINDOW_MS } from '../../utils/config.js';
import { getHistoryIdRange, getServerHistoryInfo, normalizeHistoryTimestamp } from '../../database/indexOptimization.js';
import { MAX_HISTORY_HOURS } from '../../database/historySampling.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function reportSources(table) {
  return `
    SELECT timestamp FROM ${table}, bounds
    WHERE id BETWEEN start_id AND end_id AND server_id = node_id
      AND timestamp BETWEEN lower_time AND upper_time
    UNION ALL
    SELECT timestamp FROM (
      SELECT timestamp FROM ${table}, bounds
      WHERE id BETWEEN first_id AND start_id AND server_id = node_id
        AND timestamp >= created_at AND timestamp < lower_time
      ORDER BY id DESC LIMIT 1
    )`;
}

async function readReportBoundaries(db, server, start, end) {
  const { partitionId, startTimestamp } = await getServerHistoryInfo(db, server.id, server);
  if (!partitionId || startTimestamp > end) return [];

  const lower = Math.max(start, startTimestamp);
  const { startId, endId } = getHistoryIdRange(partitionId, lower, end);
  const { startId: firstId } = getHistoryIdRange(partitionId, startTimestamp || null);
  const oldTable = await db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'metrics_history_old'"
  ).first();
  const archive = oldTable ? `UNION ALL ${reportSources('metrics_history_old')}` : '';

  // Keep only the ends of each run in SQL so long ranges do not ship every sample to the Worker.
  const { results } = await db.prepare(`
    WITH bounds(start_id, end_id, first_id, node_id, created_at, lower_time, upper_time)
        AS (VALUES (?, ?, ?, ?, ?, ?, ?)),
      reports AS (${reportSources('metrics_history')} ${archive}),
      gaps AS (
        SELECT timestamp,
          LAG(timestamp) OVER report_order AS previous,
          LEAD(timestamp) OVER report_order AS following
        FROM reports
        WINDOW report_order AS (ORDER BY timestamp)
      )
    SELECT timestamp, previous, following FROM gaps
    WHERE previous IS NULL OR following IS NULL
      OR timestamp - previous > ? OR following - timestamp > ?
    ORDER BY timestamp, previous
  `).bind(
    startId, endId, firstId, server.id, startTimestamp, lower, end,
    SERVER_ONLINE_WINDOW_MS, SERVER_ONLINE_WINDOW_MS
  ).all();
  return results;
}

export async function getOnlineHistory(db, server, days, now, recentReports = []) {
  const requestedStart = now - days * DAY_MS;
  const boundaries = await readReportBoundaries(db, server, requestedStart, now);
  const runs = [];
  let firstReport;

  for (const { timestamp, previous, following } of boundaries) {
    if (previous === null || timestamp - previous > SERVER_ONLINE_WINDOW_MS) firstReport = timestamp;
    if (following === null || following - timestamp > SERVER_ONLINE_WINDOW_MS) {
      runs.push({ first: firstReport, last: timestamp });
    }
  }

  // In-memory broadcasts can be newer than the last persisted history point.
  const createdAt = normalizeHistoryTimestamp(server.timestamp, 0);
  for (const timestamp of [...recentReports].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (!Number.isFinite(timestamp) || timestamp <= 0 || timestamp > now ||
        timestamp < createdAt || (last && timestamp <= last.last)) continue;
    if (last && timestamp - last.last <= SERVER_ONLINE_WINDOW_MS) last.last = timestamp;
    else runs.push({ first: timestamp, last: timestamp });
  }

  const lastActive = runs.at(-1)?.last;
  const windowStart = Math.max(requestedStart, runs[0]?.first ?? now);
  const online = lastActive !== undefined && now - lastActive < SERVER_ONLINE_WINDOW_MS;
  const visible = runs.map(({ first, last }) => ({
    start: Math.max(first, windowStart),
    end: Math.min(last + SERVER_ONLINE_WINDOW_MS, now),
    ongoing: online && last === lastActive
  })).filter(({ start, end }) => end > start);

  const daily = [];
  let onlineSeconds = 0;
  for (let midnight = Math.floor(windowStart / DAY_MS) * DAY_MS; midnight < now && windowStart < now; midnight += DAY_MS) {
    const next = midnight + DAY_MS;
    const seconds = visible.reduce((total, { start, end }) =>
      total + Math.floor(Math.max(0, Math.min(end, next) - Math.max(start, midnight)) / 1000), 0);
    onlineSeconds += seconds;
    daily.push({ date: new Date(midnight).toISOString().slice(0, 10), online_seconds: seconds });
  }

  const windowSeconds = Math.floor((now - windowStart) / 1000);
  return {
    server_id: server.id,
    server_name: server.name,
    days,
    max_days: MAX_HISTORY_HOURS / 24,
    timezone: 'UTC',
    window_start: new Date(windowStart).toISOString(),
    window_end: new Date(now).toISOString(),
    total_online_seconds: onlineSeconds,
    online_rate: windowSeconds ? 100 * onlineSeconds / windowSeconds : 0,
    currently_online: online,
    last_active: lastActive === undefined ? undefined : new Date(lastActive).toISOString(),
    periods: visible.map(({ start, end, ongoing }) => ({
      start: new Date(start).toISOString(), end: new Date(end).toISOString(), ongoing
    })),
    daily
  };
}
