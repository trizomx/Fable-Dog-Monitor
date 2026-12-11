import { LEGACY_MONITOR_MIN_INTERVAL_SECONDS, LEGACY_MONITOR_MAX_INTERVAL_SECONDS } from '../../shared/monitorTiming.js';
import { MAX_MONITOR_TASKS, MAX_TASKS_PER_NODE, MAX_RESULT_AGE_MS, MonitorInputError, MONITOR_TRACE_KINDS } from './protocol.js';

const schemas = new WeakMap();
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const HISTORY_DAYS = 30;
const SHORT_BUCKET_MS = 30_000;
const MID_BUCKET_MS = 1_800_000;
const CREATE_BASE = [
  `CREATE TABLE IF NOT EXISTS monitor_tasks (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0),
    name TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL,
    interval_seconds INTEGER NOT NULL, timeout_seconds INTEGER NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), updated_at INTEGER NOT NULL,
    deleted_at INTEGER, write_id TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS monitor_task_nodes (
    task_id TEXT NOT NULL REFERENCES monitor_tasks(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    PRIMARY KEY(task_id, node_id)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS monitor_task_nodes_by_node ON monitor_task_nodes(node_id, task_id)`,
  `CREATE TABLE IF NOT EXISTS monitor_results (
    task_id TEXT NOT NULL REFERENCES monitor_tasks(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL, revision INTEGER NOT NULL,
    checked_at INTEGER NOT NULL, ok INTEGER NOT NULL CHECK(ok IN (0,1)),
    latency_ms REAL, code TEXT NOT NULL, PRIMARY KEY(task_id, node_id)
  ) WITHOUT ROWID`
];
const columns = {
  monitor_tasks: {
    node_mode: "TEXT NOT NULL DEFAULT 'selected' CHECK(node_mode IN ('selected','all','exclude'))",
    sort_order: 'INTEGER NOT NULL DEFAULT 0',
    series_id: 'INTEGER NOT NULL DEFAULT 1'
  },
  monitor_results: { packets_sent: 'INTEGER', packets_lost: 'INTEGER', packet_sample_key: 'TEXT', link_observations: 'TEXT' },
  monitor_hourly: { packets_sent: 'INTEGER NOT NULL DEFAULT 0', packets_lost: 'INTEGER NOT NULL DEFAULT 0' }
};

const createBuckets = `CREATE TABLE IF NOT EXISTS monitor_hourly (
  task_id TEXT NOT NULL REFERENCES monitor_tasks(id) ON DELETE CASCADE,
  series_id INTEGER NOT NULL,
  bucket_start INTEGER NOT NULL,
  node_id TEXT NOT NULL,
  ok_count INTEGER NOT NULL, total_count INTEGER NOT NULL,
  latency_sum REAL NOT NULL, latency_count INTEGER NOT NULL,
  PRIMARY KEY(task_id, series_id, bucket_start, node_id)
) WITHOUT ROWID`;
const bucketTriggers = ['INSERT', 'UPDATE'].map(event => `
  CREATE TRIGGER IF NOT EXISTS monitor_hourly_after_${event.toLowerCase()} AFTER ${event} ON monitor_results
  BEGIN
    INSERT INTO monitor_hourly (task_id,series_id,bucket_start,node_id,ok_count,total_count,latency_sum,latency_count)
      SELECT new.task_id,series_id,(new.checked_at / ${HOUR_MS}) * ${HOUR_MS},
        new.node_id,new.ok,1,CASE WHEN new.ok=1 THEN COALESCE(new.latency_ms,0) ELSE 0 END,
        CASE WHEN new.ok=1 AND new.latency_ms IS NOT NULL THEN 1 ELSE 0 END
      FROM monitor_tasks WHERE id=new.task_id AND revision=new.revision
      ON CONFLICT(task_id,series_id,bucket_start,node_id) DO UPDATE SET
        ok_count=monitor_hourly.ok_count+excluded.ok_count,
        total_count=monitor_hourly.total_count+1,
        latency_sum=monitor_hourly.latency_sum+excluded.latency_sum,
        latency_count=monitor_hourly.latency_count+excluded.latency_count;
  END`);

// Independent of the original history trigger, possibly still created by an
// older isolate during rollout. Both are additive no matter which runs first.
// The packet identity also prevents an older writer from replaying stale counts.
// A successful old Agent report contributes latency but no measured packets.
const packetTriggers = ['INSERT', 'UPDATE'].map(event => `
  CREATE TRIGGER IF NOT EXISTS monitor_packets_after_${event.toLowerCase()} AFTER ${event} ON monitor_results
  WHEN new.packet_sample_key = (new.revision || ':' || new.checked_at) AND new.packets_sent > 0 AND new.packets_lost BETWEEN 0 AND new.packets_sent
  BEGIN
    INSERT INTO monitor_hourly (task_id,series_id,bucket_start,node_id,ok_count,total_count,latency_sum,latency_count,packets_sent,packets_lost)
      SELECT new.task_id,series_id,(new.checked_at / ${HOUR_MS}) * ${HOUR_MS},
        new.node_id,0,0,0,0,new.packets_sent,new.packets_lost
      FROM monitor_tasks WHERE id=new.task_id AND revision=new.revision AND kind='icmp'
      ON CONFLICT(task_id,series_id,bucket_start,node_id) DO UPDATE SET
        packets_sent=monitor_hourly.packets_sent+excluded.packets_sent,
        packets_lost=monitor_hourly.packets_lost+excluded.packets_lost;
  END`);

// Leave the existing hourly triggers in place for rollback, long charts and admin history.
const subhourTable = `CREATE TABLE IF NOT EXISTS monitor_subhour (
  node_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES monitor_tasks(id) ON DELETE CASCADE,
  series_id INTEGER NOT NULL, grain_ms INTEGER NOT NULL,
  bucket_start INTEGER NOT NULL, total_count INTEGER NOT NULL,
  latency_sum REAL NOT NULL, latency_count INTEGER NOT NULL,
  packets_sent INTEGER NOT NULL, packets_lost INTEGER NOT NULL,
  PRIMARY KEY(node_id, task_id, series_id, grain_ms, bucket_start)
) WITHOUT ROWID`;
const packetIdentity = `t.kind='icmp' AND new.packet_sample_key=(new.revision || ':' || new.checked_at)
  AND new.packets_sent > 0 AND new.packets_lost BETWEEN 0 AND new.packets_sent`;
const subhourTriggers = ['INSERT', 'UPDATE'].map(event => `
  CREATE TRIGGER IF NOT EXISTS monitor_subhour_after_${event.toLowerCase()} AFTER ${event} ON monitor_results
  BEGIN
    INSERT INTO monitor_subhour
      (node_id,task_id,series_id,grain_ms,bucket_start,total_count,latency_sum,latency_count,packets_sent,packets_lost)
    SELECT new.node_id,t.id,t.series_id,g.ms,(new.checked_at / g.ms) * g.ms,1,
      CASE WHEN new.ok=1 THEN COALESCE(new.latency_ms,0) ELSE 0 END,
      CASE WHEN new.ok=1 AND new.latency_ms IS NOT NULL THEN 1 ELSE 0 END,
      CASE WHEN ${packetIdentity} THEN new.packets_sent ELSE 0 END,
      CASE WHEN ${packetIdentity} THEN new.packets_lost ELSE 0 END
    FROM monitor_tasks t CROSS JOIN (SELECT ${SHORT_BUCKET_MS} AS ms UNION ALL SELECT ${MID_BUCKET_MS}) g
    WHERE t.id=new.task_id AND t.revision=new.revision
    ON CONFLICT(node_id,task_id,series_id,grain_ms,bucket_start) DO UPDATE SET
      total_count=monitor_subhour.total_count+1,
      latency_sum=monitor_subhour.latency_sum+excluded.latency_sum,
      latency_count=monitor_subhour.latency_count+excluded.latency_count,
      packets_sent=monitor_subhour.packets_sent+excluded.packets_sent,
      packets_lost=monitor_subhour.packets_lost+excluded.packets_lost;
  END`);

const packetLoss = (sent, lost) => `ROUND(100.0 * ${lost} / NULLIF(${sent},0),2)`;
const measuredLatest = packetLoss('r.packets_sent','r.packets_lost');
const measuredHistory = packetLoss('SUM(h.packets_sent)','SUM(h.packets_lost)');

async function ensure(db) {
  let pending = schemas.get(db);
  if (!pending) {
    pending = (async () => {
      await db.batch([...CREATE_BASE, createBuckets].map(sql => db.prepare(sql)));
      for (const [table, fieldDefinitions] of Object.entries(columns)) {
        const names = new Set((await db.prepare(`PRAGMA table_info(${table})`).all()).results.map(v => v.name));
        for (const [field, definition] of Object.entries(fieldDefinitions)) {
          if (names.has(field)) continue;
          try { await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${field} ${definition}`).run(); }
          catch (error) { if (!/duplicate column name/i.test(String(error?.message))) throw error; }
        }
      }
      await db.batch([
        db.prepare('CREATE INDEX IF NOT EXISTS monitor_hourly_by_retention ON monitor_hourly(bucket_start)'),
        db.prepare(subhourTable),
        db.prepare('CREATE INDEX IF NOT EXISTS monitor_subhour_retention ON monitor_subhour(grain_ms,bucket_start)'),
        ...[...bucketTriggers, ...packetTriggers, ...subhourTriggers].map(sql => db.prepare(sql))
      ]);
    })().catch(error => {
      schemas.delete(db);
      throw error;
    });
    schemas.set(db, pending);
  }
  await pending;
}

function assignment(task, node) {
  const match = `EXISTS (SELECT 1 FROM monitor_task_nodes n WHERE n.task_id=${task}.id AND n.node_id=${node})`;
  return `CASE ${task}.node_mode WHEN 'all' THEN 1 WHEN 'exclude' THEN NOT ${match} ELSE ${match} END`;
}

// Older installation tables may not have the visibility column yet. With no
// visibility metadata deliberately do not publish any samples or node identities.
const visibleNode = "COALESCE(CAST(s.is_hidden AS TEXT), '0') IN ('0','0.0')";
const classicTask = "t.kind IN ('tcp','icmp')";
const traceTask = `t.kind IN (${MONITOR_TRACE_KINDS.map(kind => `'${kind}'`).join(',')})`;
const latencyTask = `(${classicTask} OR ${traceTask})`;
const latestPacketIdentity = "r.packet_sample_key=(r.revision || ':' || r.checked_at)";
const recordPacketCounts = `(t.kind='icmp' OR (${traceTask} AND ?5=1 AND ?8=2 AND ?9 BETWEEN 0 AND 1))`;
// Keep the server authoritative for legacy ties as well as explicit drag order.
const taskDisplayOrder = 't.sort_order, t.name COLLATE NOCASE, t.id';
const floorHour = t => Math.floor(t / HOUR_MS) * HOUR_MS;

export async function listMonitorTasks(db) {
  await ensure(db);
  const [taskRows, nodeRows, latestRows] = await db.batch([
    db.prepare(`SELECT id,revision,name,kind,target,interval_seconds,timeout_seconds,enabled,node_mode,sort_order
      FROM monitor_tasks t WHERE deleted_at IS NULL AND ${latencyTask} ORDER BY ${taskDisplayOrder} LIMIT ?`).bind(MAX_MONITOR_TASKS),
    db.prepare(`SELECT n.task_id,n.node_id FROM monitor_task_nodes n
      JOIN monitor_tasks t ON t.id=n.task_id AND t.deleted_at IS NULL AND ${latencyTask} ORDER BY n.node_id`),
    db.prepare(`SELECT r.task_id,r.node_id,r.checked_at,r.ok,r.latency_ms,r.code,
        CASE WHEN (t.kind='icmp' OR ${traceTask}) AND ${latestPacketIdentity} THEN ${measuredLatest} END AS packet_loss_pct
      FROM monitor_results r JOIN monitor_tasks t ON t.id=r.task_id JOIN servers s ON s.id=r.node_id
      WHERE t.deleted_at IS NULL AND ${latencyTask} AND t.revision=r.revision AND (${assignment('t', 'r.node_id')}) ORDER BY r.node_id`)
  ]);
  const tasks = new Map(taskRows.results.map(row => [row.id, {
    ...row, enabled: Boolean(row.enabled), node_ids: [], results: []
  }]));
  for (const { task_id, node_id } of nodeRows.results) tasks.get(task_id)?.node_ids.push(node_id);
  for (const { task_id, ok, ...result } of latestRows.results) tasks.get(task_id)?.results.push({ ...result, ok: Boolean(ok) });
  return [...tasks.values()];
}

export async function saveMonitorTask(db, task, now) {
  await ensure(db);
  if (task.node_ids.length) {
    const nMarks = task.node_ids.map(() => '?').join(',');
    if ((await db.prepare(`SELECT COUNT(*) AS n FROM servers WHERE id IN (${nMarks})`).bind(...task.node_ids).first())?.n !== task.node_ids.length) {
      throw new MonitorInputError('monitorInvalidNodes');
    }
  }

  const id = task.id || crypto.randomUUID();
  const revision = task.revision === null ? 1 : task.revision + 1;
  const write = crypto.randomUUID();
  const fields = [task.name, task.kind, task.target, task.interval_seconds, task.timeout_seconds, task.enabled ? 1 : 0,
    task.node_mode, task.sort_order, now, write];
  // Each overlap check uses the real eligible-node rule. The fallback limit in the
  // plan/report paths also bounds newly registered nodes before any task edits.
  const candidate = task.node_mode === 'all' ? '1=1' : `s.id ${task.node_mode === 'exclude' ? 'NOT ' : ''}IN (SELECT value FROM json_each(?))`;
  const enoughSlots = !task.enabled ? '1=1' : `NOT EXISTS (
    SELECT 1 FROM servers s WHERE ${candidate} AND (
      SELECT COUNT(*) FROM monitor_tasks t WHERE t.enabled=1 AND t.deleted_at IS NULL AND ${latencyTask} AND t.id<>?
        AND (${assignment('t', 's.id')})
    ) >= ?
  )`;
  const slotArgs = !task.enabled ? [] : [...(task.node_mode === 'all' ? [] : [JSON.stringify(task.node_ids)]), id, MAX_TASKS_PER_NODE];
  const save = task.id
    ? db.prepare(`UPDATE monitor_tasks SET revision=?,series_id=series_id + CASE WHEN kind<>? OR target<>? THEN 1 ELSE 0 END,
      name=?,kind=?,target=?,interval_seconds=?,timeout_seconds=?,enabled=?,node_mode=?,sort_order=COALESCE(?,sort_order),updated_at=?,write_id=?
      WHERE id=? AND revision=? AND deleted_at IS NULL AND (${enoughSlots}) RETURNING sort_order`)
      .bind(revision,task.kind,task.target,...fields,id,task.revision,...slotArgs)
    : db.prepare(`INSERT INTO monitor_tasks (id,revision,name,kind,target,interval_seconds,timeout_seconds,enabled,node_mode,sort_order,updated_at,write_id)
      SELECT ?,?,?,?,?,?,?,?,?,COALESCE(?,(SELECT COALESCE(MAX(sort_order),-1)+1
        FROM monitor_tasks t WHERE deleted_at IS NULL AND ${latencyTask})),?,?
      WHERE (SELECT COUNT(*) FROM monitor_tasks t WHERE deleted_at IS NULL AND ${latencyTask})<? AND (${enoughSlots}) RETURNING sort_order`)
      .bind(id,revision,...fields,MAX_MONITOR_TASKS,...slotArgs);
  const guard = 'EXISTS (SELECT 1 FROM monitor_tasks WHERE id=? AND write_id=?)';
  const remove = db.prepare(`DELETE FROM monitor_task_nodes WHERE task_id=? AND ${guard}`).bind(id,id,write);
  const add = task.node_ids.map(node => db.prepare(`INSERT INTO monitor_task_nodes(task_id,node_id)
    SELECT ?,? WHERE ${guard}`).bind(id,node,id,write));
  const [saved] = await db.batch([save, remove, ...add]);
  if (!saved.meta?.changes) {
    if (task.id) {
      const row = await db.prepare('SELECT revision,deleted_at FROM monitor_tasks WHERE id=?').bind(id).first();
      if (!row || row.deleted_at !== null) throw new MonitorInputError('monitorTaskMissing',404);
      if (row.revision !== task.revision) throw new MonitorInputError('monitorTaskConflict',409);
    }
    throw new MonitorInputError('monitorTaskLimit',409);
  }
  return { ...task, id, revision, sort_order: saved.results[0].sort_order, results: [] };
}

export async function reorderMonitorTasks(db, { ids, expected }) {
  await ensure(db);
  // A single conditional D1 write avoids harmless concurrent reports changing
  // the order and prevents stale admin tabs from losing a different reorder or
  // a newly added task. Do not change revisions, assignments or history series.
  const result = await db.prepare(`WITH requested(id,position) AS (
      SELECT value,CAST(key AS INTEGER) FROM json_each(?1)
    ), current AS MATERIALIZED (
      SELECT t.id FROM monitor_tasks t WHERE deleted_at IS NULL AND ${latencyTask} ORDER BY ${taskDisplayOrder}
    )
    UPDATE monitor_tasks SET sort_order=(SELECT position FROM requested WHERE requested.id=monitor_tasks.id)
    WHERE id IN (SELECT id FROM requested) AND ?2=(SELECT json_group_array(id) FROM current)`)
    .bind(JSON.stringify(ids), JSON.stringify(expected)).run();
  if (result.meta?.changes !== ids.length) throw new MonitorInputError('monitorOrderConflict', 409);
}

export async function removeMonitorTask(db, id, revision, now) {
  await ensure(db);
  const result = await db.prepare(`UPDATE monitor_tasks SET enabled=0,revision=revision+1,deleted_at=?,updated_at=?
    WHERE id=? AND revision=? AND deleted_at IS NULL`).bind(now, now, id, revision).run();
  if (result.meta?.changes) return;
  const row = await db.prepare('SELECT deleted_at FROM monitor_tasks WHERE id=?').bind(id).first();
  if (!row || row.deleted_at !== null) throw new MonitorInputError('monitorTaskMissing', 404);
  throw new MonitorInputError('monitorTaskConflict', 409);
}

export async function isKnownMonitorNode(db, id) {
  // This is deliberately not an enrolment endpoint.
  return Boolean(await db.prepare('SELECT id FROM servers WHERE id=?').bind(id).first());
}

const planScope = `WHERE t.enabled=1 AND t.deleted_at IS NULL AND ${latencyTask} AND (${assignment('t','?1')})`;
const planLimit = `ORDER BY t.id LIMIT ${MAX_TASKS_PER_NODE}`;
const planEligibility = `${planScope} ${planLimit}`;
export async function listMonitorPlan(db, node, flexibleInterval = false, nextTrace = false) {
  await ensure(db);
  // A single unsupported task made older Agents reject the whole plan.
  // Keep their supported tasks intact until the node advertises the new range.
  const legacyRange = flexibleInterval ? '' :
    `AND t.interval_seconds BETWEEN ${LEGACY_MONITOR_MIN_INTERVAL_SECONDS} AND ${LEGACY_MONITOR_MAX_INTERVAL_SECONDS}`;
  const { results } = await db.prepare(`SELECT t.id,t.revision,t.kind,t.target,t.interval_seconds,t.timeout_seconds
    FROM monitor_tasks t ${planScope} ${legacyRange} ${nextTrace ? '' : `AND ${classicTask}`} ${planLimit}`).bind(node).all();
  return results;
}

const REPORT_INSERT = `WITH eligible AS (SELECT t.id FROM monitor_tasks t ${planEligibility})
  INSERT INTO monitor_results (task_id,node_id,revision,checked_at,ok,latency_ms,code,packets_sent,packets_lost,packet_sample_key,link_observations)
  SELECT t.id,?1,?3,?4,?5,?6,?7,CASE WHEN ${recordPacketCounts} THEN ?8 END,CASE WHEN ${recordPacketCounts} THEN ?9 END,CASE WHEN ${recordPacketCounts} AND ?8 IS NOT NULL THEN (CAST(?3 AS INTEGER) || ':' || CAST(?4 AS INTEGER)) END,
    json_array(json_array(CAST(?4 AS INTEGER),CAST(?5 AS INTEGER),CASE WHEN ${recordPacketCounts} THEN ?8 END,CASE WHEN ${recordPacketCounts} THEN ?9 END,CASE WHEN ?5=1 THEN ?6 END))
    FROM monitor_tasks t JOIN eligible e ON t.id=e.id
    WHERE t.id=?2 AND t.revision=?3 AND EXISTS (SELECT 1 FROM servers WHERE id=?1)
  ON CONFLICT(task_id,node_id) DO UPDATE SET
    revision=excluded.revision,checked_at=excluded.checked_at,ok=excluded.ok,
    latency_ms=excluded.latency_ms,code=excluded.code,
    -- At least 45s between accepted rows. 81 samples cover one hour.
    -- Same-revision history only; retries never update the observation window.
    link_observations=CASE WHEN monitor_results.revision=excluded.revision
        AND json_extract(monitor_results.link_observations,'$[#-1][0]')=monitor_results.checked_at
      THEN json_insert(CASE WHEN json_array_length(monitor_results.link_observations)>=81
        THEN json_remove(monitor_results.link_observations,'$[0]') ELSE monitor_results.link_observations END,
        '$[#]',json_extract(excluded.link_observations,'$[0]'))
      ELSE excluded.link_observations END,
    packets_sent=excluded.packets_sent,packets_lost=excluded.packets_lost,packet_sample_key=excluded.packet_sample_key
  WHERE excluded.revision>monitor_results.revision OR (
    excluded.revision=monitor_results.revision AND excluded.checked_at >= monitor_results.checked_at +
      COALESCE((SELECT MAX(45000,interval_seconds*750) FROM monitor_tasks WHERE id=excluded.task_id),45000)
  )`;

export async function storeMonitorResults(db, node, results, now) {
  await ensure(db);
  const identity = ({ id, revision, checked_at }) => ({ id, revision, checked_at });
  const accepted = [];
  const rejected = [];
  const ready = [];
  for (const result of results) {
    if (result.checked_at < now - MAX_RESULT_AGE_MS || result.checked_at > now + 60_000) {
      rejected.push({ ...identity(result), code: 'stale_time' });
    } else ready.push(result);
  }
  if (ready.length) {
    const writes = await db.batch(ready.map(r => db.prepare(REPORT_INSERT)
      .bind(node,r.id,r.revision,r.checked_at,r.ok ? 1 : 0,r.latency_ms,r.code,r.packets_sent ?? null,r.packets_lost ?? null)));
    for (let i = 0; i < ready.length; i++) {
      const sample = identity(ready[i]);
      if (writes[i]?.meta?.changes) accepted.push(sample);
      else rejected.push({ ...sample, code: 'unassigned_stale_or_repeat' });
    }
  }
  return { accepted, rejected };
}

function primary(db) {
  return typeof db.withSession === 'function' ? db.withSession('first-primary') : db;
}

const groupSizeSeconds = h => h <= 1 ? 0 : h <= 24 ? 3600 : h <= 168 ? 14_400 : 86_400;
const nodeBucketSeconds = hours => hours <= 1 ? 0 : hours <= 24 ? 30 : hours <= 168 ? 1800 : 7200;

export async function readNodeLatency(db, id, hours, canViewPrivate, now = Date.now()) {
  const read = primary(db);
  // The current visibility check also runs inside the series query. This
  // avoids serving a hidden node even if it changed during a concurrent read.
  const nodeFilter = canViewPrivate ? '1=1' : visibleNode;
  const known = await read.prepare(`SELECT s.id FROM servers s WHERE s.id=? AND ${nodeFilter}`).bind(id).first();
  if (!known) throw new MonitorInputError('monitorNodeMissing', 404);
  await ensure(db);
  const bucket_seconds = nodeBucketSeconds(hours);
  const size = bucket_seconds * 1000;
  // Project exactly the same capped task set an Agent receives, even when a
  // new node joins a fleet with more dynamic tasks than one probe can run.
  const eligibility = `WITH eligible AS (
    SELECT t.id FROM monitor_tasks t WHERE t.enabled=1 AND t.deleted_at IS NULL
      AND ${latencyTask} AND (${assignment('t','?3')}) ORDER BY t.id LIMIT ${MAX_TASKS_PER_NODE}
  )`;
  const scope = `FROM servers s JOIN eligible e JOIN monitor_tasks t ON t.id=e.id`;
  const from = now - hours * HOUR_MS;
  let pointSql;
  let start;
  if (!bucket_seconds) {
    start = from;
    pointSql = `${eligibility} SELECT t.id AS task_id,t.name,t.kind,r.checked_at AS bucket_start,
          CASE WHEN r.ok=1 THEN r.latency_ms END AS avg_latency_ms,
          CASE WHEN t.kind='icmp' AND r.packet_sample_key=(r.revision || ':' || r.checked_at) THEN ${measuredLatest} END AS packet_loss_pct
       ${scope} LEFT JOIN monitor_results r ON r.task_id=t.id AND r.revision=t.revision AND r.node_id=s.id
         AND r.checked_at BETWEEN ?1 AND ?2
       WHERE s.id=?3 AND ${nodeFilter} ORDER BY ${taskDisplayOrder}`;
  } else if (size < HOUR_MS) {
    start = Math.ceil(from / size) * size;
    // Old and partially collected hours remain explicitly hourly. They are
    // never split into fake points or merged twice with their fine samples.
    pointSql = `${eligibility},
      fine AS (
        SELECT b.* FROM eligible e JOIN monitor_tasks t ON t.id=e.id
        JOIN monitor_subhour b ON b.node_id=?3 AND b.task_id=t.id AND b.series_id=t.series_id AND b.grain_ms=${size}
        WHERE b.bucket_start BETWEEN (?1/${HOUR_MS})*${HOUR_MS} AND ?2
      ), coverage AS (
        SELECT task_id,(bucket_start/${HOUR_MS})*${HOUR_MS} AS hr,SUM(total_count) AS count FROM fine GROUP BY task_id,hr
      ), coarse AS (
        SELECT h.task_id,h.bucket_start,h.latency_sum,h.latency_count,h.packets_sent,h.packets_lost
        FROM eligible e JOIN monitor_tasks t ON t.id=e.id
        JOIN monitor_hourly h ON h.task_id=t.id AND h.series_id=t.series_id AND h.node_id=?3
        LEFT JOIN coverage c ON c.task_id=h.task_id AND c.hr=h.bucket_start
        WHERE h.bucket_start BETWEEN ?1 AND ?2 AND h.total_count > COALESCE(c.count,0)
      ), points AS (
        SELECT task_id,bucket_start,latency_sum,latency_count,packets_sent,packets_lost,3600 AS resolution_seconds FROM coarse
        UNION ALL
        SELECT f.task_id,f.bucket_start,f.latency_sum,f.latency_count,f.packets_sent,f.packets_lost,NULL FROM fine f
        LEFT JOIN coarse c ON c.task_id=f.task_id AND c.bucket_start=(f.bucket_start/${HOUR_MS})*${HOUR_MS}
        WHERE f.bucket_start>=?1 AND c.task_id IS NULL
      )
      SELECT t.id AS task_id,t.name,t.kind,h.bucket_start,h.resolution_seconds,
          ROUND(h.latency_sum/NULLIF(h.latency_count,0),2) AS avg_latency_ms,
          CASE WHEN t.kind='icmp' THEN ${packetLoss('h.packets_sent','h.packets_lost')} END AS packet_loss_pct
      ${scope} LEFT JOIN points h ON h.task_id=t.id WHERE s.id=?3 AND ${nodeFilter}
      ORDER BY ${taskDisplayOrder},h.bucket_start`;
  } else {
    start = Math.ceil(from / size) * size;
    pointSql = `${eligibility} SELECT t.id AS task_id,t.name,t.kind,(h.bucket_start/${size})*${size} AS bucket_start,
          ROUND(SUM(h.latency_sum)/NULLIF(SUM(h.latency_count),0),2) AS avg_latency_ms,
          CASE WHEN t.kind='icmp' THEN ${measuredHistory} END AS packet_loss_pct
       ${scope} LEFT JOIN monitor_hourly h ON h.task_id=t.id AND h.series_id=t.series_id AND h.node_id=s.id
         AND h.bucket_start BETWEEN ?1 AND ?2
       WHERE s.id=?3 AND ${nodeFilter} GROUP BY t.id,bucket_start ORDER BY ${taskDisplayOrder},bucket_start`;
  }
  const { results } = await primary(db).prepare(pointSql).bind(start, now, id).all();
  const byTask = new Map();
  for (const row of results) {
    if (!byTask.has(row.task_id)) byTask.set(row.task_id, { task_id: row.task_id, name: row.name, kind: row.kind, points: [] });
    if (row.bucket_start != null) byTask.get(row.task_id).points.push({
      bucket_start: row.bucket_start, avg_latency_ms: row.avg_latency_ms, packet_loss_pct: row.packet_loss_pct,
      ...(row.resolution_seconds ? { resolution_seconds: row.resolution_seconds } : {})
    });
  }
  // A NextTrace card shows the latest fresh endpoint result, not an average
  // of the chart's buckets. Keep ICMP/TCP history and rollups unchanged.
  if ([...byTask.values()].some(task => MONITOR_TRACE_KINDS.includes(task.kind))) {
    for (const task of byTask.values()) {
      if (MONITOR_TRACE_KINDS.includes(task.kind)) Object.assign(task, {
        latest_packet_loss_pct: null, latest_latency_ms: null, latest_checked_at: null
      });
    }
    const latest = await primary(db).prepare(`${eligibility}
      SELECT t.id,r.checked_at,CASE WHEN r.ok=1 THEN r.latency_ms END AS latency_ms,
        CASE WHEN r.ok=1 AND ${latestPacketIdentity} THEN ${measuredLatest} END AS packet_loss_pct
      ${scope} JOIN monitor_results r ON r.task_id=t.id AND r.revision=t.revision AND r.node_id=s.id
      WHERE s.id=?3 AND ${nodeFilter} AND ${traceTask}
        AND r.checked_at BETWEEN MAX(?1,?2-MAX(t.interval_seconds*2,180)*1000) AND ?2`).bind(from, now, id).all();
    for (const row of latest.results) {
      const task = byTask.get(row.id);
      if (task) Object.assign(task, {
        latest_packet_loss_pct: row.packet_loss_pct, latest_latency_ms: row.latency_ms,
        latest_checked_at: row.checked_at
      });
    }
  }
  return { id, hours, bucket_seconds, series: [...byTask.values()] };
}

export async function readMonitorHistory(db, { id, days, node }, now = Date.now()) {
  await ensure(db);
  const taskCheck = await db.prepare(`SELECT t.id,t.kind FROM monitor_tasks t WHERE t.id=? AND t.deleted_at IS NULL AND ${latencyTask}`).bind(id).first();
  if (!taskCheck) throw new MonitorInputError('monitorTaskMissing', 404);
  const bucket_seconds = groupSizeSeconds(days * 24);
  const cutoff = Math.ceil((now - days * DAY_MS)/HOUR_MS)*HOUR_MS;
  const size = bucket_seconds * 1000;
  const points = await db.prepare(`SELECT (h.bucket_start / ${size}) * ${size} AS bucket_start,
      ROUND(SUM(h.latency_sum) / NULLIF(SUM(h.latency_count),0),2) AS avg_latency_ms,
      SUM(h.total_count) AS total_count, SUM(h.ok_count) AS ok_count,
      CASE WHEN t.kind='icmp' THEN ${measuredHistory} END AS packet_loss_pct
    FROM monitor_hourly h JOIN monitor_tasks t ON t.id=h.task_id AND t.series_id=h.series_id
    JOIN servers s ON s.id=h.node_id WHERE t.id=? AND t.deleted_at IS NULL AND ${latencyTask} AND h.bucket_start>=?
      AND (${assignment('t','s.id')}) AND (? IS NULL OR h.node_id=?)
    GROUP BY 1 ORDER BY 1 LIMIT ?`).bind(id,cutoff,node,node,Math.ceil(days * DAY_MS / size) + 2).all();
  return { id, days, kind: taskCheck.kind, bucket_seconds, points: points.results };
}

export async function pruneMonitorHistory(db, now = Date.now()) {
  // Don't create optional monitoring tables solely because a cron tick ran.
  if (!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='monitor_hourly'").first()) return;
  const end = floorHour(now - HISTORY_DAYS * DAY_MS);
  // Bounded sweeps avoid long cron batches and leave metrics_history untouched.
  for (let round = 0; round < 4; round++) {
    const result = await db.prepare(`DELETE FROM monitor_hourly WHERE (task_id,series_id,bucket_start,node_id) IN (
      SELECT task_id,series_id,bucket_start,node_id FROM monitor_hourly WHERE bucket_start<? ORDER BY bucket_start LIMIT 1000
    )`).bind(end).run();
    if ((result.meta?.changes ?? 0) < 1000) break;
  }
  if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='monitor_subhour'").first()) {
    for (const [grain, retention] of [[SHORT_BUCKET_MS, 25 * HOUR_MS], [MID_BUCKET_MS, 8 * DAY_MS]]) {
      const cutoff = Math.floor((now - retention) / grain) * grain;
      for (let round = 0; round < 4; round++) {
        const result = await db.prepare(`DELETE FROM monitor_subhour WHERE (node_id,task_id,series_id,grain_ms,bucket_start) IN (
          SELECT node_id,task_id,series_id,grain_ms,bucket_start FROM monitor_subhour
          WHERE grain_ms=? AND bucket_start<? ORDER BY bucket_start LIMIT 1000
        )`).bind(grain,cutoff).run();
        if ((result.meta?.changes ?? 0) < 1000) break;
      }
    }
  }
  await db.prepare(`DELETE FROM monitor_tasks WHERE id IN (
    SELECT id FROM monitor_tasks WHERE deleted_at<? LIMIT 32
  )`).bind(end).run();
}

export async function serviceLinkOptions(db) {
  await ensure(db);
  return (await db.prepare(`SELECT s.id nodeId,t.id taskId,t.name,t.kind FROM servers s JOIN monitor_tasks t
    ON t.enabled=1 AND t.deleted_at IS NULL AND (${assignment('t','s.id')})
    WHERE s.is_hidden='0' ORDER BY s.id,${taskDisplayOrder}`).all()).results;
}
export async function serviceLinkEvidence(db, checks) {
  if (!checks.length) return [];
  const {results}=await db.prepare(`WITH pairs AS (
    SELECT DISTINCT json_extract(value,'$.nodeId') node,json_extract(value,'$.taskId') task FROM json_each(?)
  ) SELECT s.id nodeId,t.id taskId,s.history_partition_id,s.timestamp,s.name node_name,t.name task_name,t.kind,t.interval_seconds,
    r.checked_at,r.ok,r.latency_ms,r.link_observations FROM pairs p
    JOIN servers s ON s.id=p.node AND s.is_hidden='0'
    JOIN monitor_tasks t ON t.id=p.task AND t.enabled=1 AND t.deleted_at IS NULL AND (${assignment('t','s.id')})
    LEFT JOIN monitor_results r ON r.node_id=s.id AND r.task_id=t.id AND r.revision=t.revision`)
    .bind(JSON.stringify(checks.map(({nodeId,taskId})=>({nodeId,taskId})))).all();
  return results;
}
