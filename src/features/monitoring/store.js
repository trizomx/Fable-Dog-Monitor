import { appendDirectFinePoints } from './direct-fine.js';
import { taskLatencyStreamUntil } from './live.js';
import { summarizeDirectBlock,directHistorySpans, hasDirectFence, ensureDirect, neededLegacyHotNodes } from './direct.js';
import { MonitorSnapshotUnavailable, readMonitorFleet } from './snapshot.js';
import { emptyMonitorHistorySources, includeDirectSources, ensurePacked, packedSources, readHot, reconcilePackedHot } from './packed.js';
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
        db.prepare("CREATE INDEX IF NOT EXISTS monitor_tasks_dynamic_by_id ON monitor_tasks(id) WHERE enabled=1 AND deleted_at IS NULL AND node_mode IN ('all','exclude')"),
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

async function safeMonitorFleet(packed,nodes) {
  try { return await readMonitorFleet(packed,nodes); }
  catch(error) { if (!(error instanceof MonitorSnapshotUnavailable)) throw error; }
  return null;
}

function legacyLiveAfterCutback(packed,at) {
  return Boolean(packed.until && at>=packed.until);
}

function mergeMonitorLatest(local,shared) {
  const latest={...local};
  for (const [id,point] of Object.entries(shared??{})) {
    const old=latest[id];
    if (!old || point.revision>old.revision ||
      (point.revision===old.revision && point.checked_at>=old.checked_at)) latest[id]=point;
  }
  return latest;
}

export async function listMonitorTasks(db, packed = null) {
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
  if (packed) {
    const {results}=await db.prepare(`SELECT s.id AS node_id,t.id AS task_id
      FROM servers s JOIN monitor_tasks t ON t.enabled=1 AND t.deleted_at IS NULL AND ${latencyTask} AND (${assignment('t','s.id')})`).all();
    const nodes=[...new Set(results.map(r=>r.node_id))];
    const latest=await safeMonitorFleet(packed,nodes);
    if (!latest) {
      for (const t of tasks.values()) t.results=t.results.filter(row=>legacyLiveAfterCutback(packed,row.checked_at));
    }
    for (const r of results) {
      const t=tasks.get(r.task_id), v=latest?.get(r.node_id)?.[r.task_id];
      if (!t || v?.revision!==t.revision) continue;
      const existing=t.results.findIndex(x=>x.node_id===r.node_id);
      if (existing!==-1 && t.results[existing].checked_at>v.checked_at) continue;
      const next={node_id:r.node_id,checked_at:v.checked_at,ok:Boolean(v.ok),latency_ms:v.latency_ms,code:v.code,
        packet_loss_pct:v.packets_sent>0 ? Math.round(10000*v.packets_lost/v.packets_sent)/100 : null};
      if (existing===-1) t.results.push(next); else t.results[existing]=next;
    }
  }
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
export async function listMonitorPlan(db, node, flexibleInterval = false, nextTrace = false, includeSeries = false) {
  await ensure(db);
  // A single unsupported task made older Agents reject the whole plan.
  // Keep their supported tasks intact until the node advertises the new range.
  const legacyRange = flexibleInterval ? '' :
    `AND t.interval_seconds BETWEEN ${LEGACY_MONITOR_MIN_INTERVAL_SECONDS} AND ${LEGACY_MONITOR_MAX_INTERVAL_SECONDS}`;
  const fields=`t.id,t.revision,t.kind,t.target,t.interval_seconds,t.timeout_seconds${includeSeries ? ',t.series_id' : ''}`;
  const supported=`${latencyTask} ${legacyRange} ${nextTrace ? '' : `AND ${classicTask}`}`;
  const { results } = await db.prepare(`
    SELECT ${fields} FROM monitor_task_nodes n INDEXED BY monitor_task_nodes_by_node CROSS JOIN monitor_tasks t
      WHERE n.node_id=?1 AND t.id=n.task_id AND t.node_mode='selected' AND t.enabled=1 AND t.deleted_at IS NULL AND ${supported}
    UNION ALL
    SELECT ${fields} FROM monitor_tasks t INDEXED BY monitor_tasks_dynamic_by_id
      WHERE t.enabled=1 AND t.deleted_at IS NULL AND t.node_mode IN ('all','exclude') AND ${supported}
      AND (t.node_mode='all' OR NOT EXISTS(SELECT 1 FROM monitor_task_nodes n WHERE n.node_id=?1 AND n.task_id=t.id))
    ORDER BY id LIMIT ${MAX_TASKS_PER_NODE}`).bind(node).all();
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

export async function storeMonitorResults(db, node, results, now, checkActive = null) {
  checkActive?.();
  await ensure(db);
  checkActive?.();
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
    checkActive?.();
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

export async function assertMonitorNodeVisible(db,id,canViewPrivate) {
  const filter=canViewPrivate?'1=1':visibleNode;
  const known=await primary(db).prepare(`SELECT s.id,s.is_hidden FROM servers s WHERE s.id=? AND ${filter}`).bind(id).first();
  if (!known) throw new MonitorInputError('monitorNodeMissing',404);
  return known;
}

// Bind cached response bodies to the precise visible task roster as well as
// the user access class. An assignment/revision change cannot reuse old data.
export async function monitorLatencyScope(db,id,canViewPrivate) {
  await ensure(db);
  const sql=`SELECT s.is_hidden,(SELECT json_group_array(json_array(id,series_id,revision))
    FROM (SELECT t.id,t.series_id,t.revision FROM monitor_tasks t WHERE t.enabled=1 AND t.deleted_at IS NULL
      AND ${latencyTask} AND (${assignment('t','s.id')}) ORDER BY t.id LIMIT ${MAX_TASKS_PER_NODE})) roster
    FROM servers s WHERE s.id=? AND ${canViewPrivate?'1=1':visibleNode}`;
  const row=await primary(db).prepare(sql).bind(id).first();
  if (!row) throw new MonitorInputError('monitorNodeMissing',404);
  return JSON.stringify([String(row.is_hidden??'0'),JSON.parse(row.roster)]);
}

// Direct blocks are append-only during the 24h display horizon. The hourly
// total persists through compaction, while a dirty generation detects late
// blocks that have not compacted yet. Both tables already exist; no new write.
async function directLatencyRevisions(read,id,from,to) {
  const {results}=await read.prepare(`WITH RECURSIVE slots(at) AS
    (SELECT ?1 UNION ALL SELECT at+3600000 FROM slots WHERE at+3600000<=?2)
    SELECT slots.at,h.summary,d.generation FROM slots
    LEFT JOIN monitor_direct_hours h ON h.node_id=?3 AND h.at=slots.at
    LEFT JOIN monitor_direct_dirty d ON d.node_id=?3 AND d.at=slots.at
    WHERE h.at IS NOT NULL OR d.at IS NOT NULL ORDER BY slots.at`)
    .bind(floorHour(from),floorHour(to),id).all();
  return results.map(({at,summary,generation})=>[at,
    summary==null?null:JSON.parse(summary).reduce((sum,entry)=>sum+entry[3],0),
    generation??null]);
}

const directOverviewCurrent="b.summary_5m IS NOT NULL AND b.at+299999<=?2 AND json_extract(b.summary_5m,'$.n')=length(CAST(b.events AS BLOB))";

export async function readNodeLatency(db, id, hours, canViewPrivate, now = Date.now(), packed = null, view = null, gap = null, repair = null, latestOnly = false, overview = false, slice = null) {
  const read = primary(db);
  // The visibility check also runs in the series query, including when
  // visibility changes while a result is being calculated.
  const nodeFilter = canViewPrivate ? '1=1' : visibleNode;
  await assertMonitorNodeVisible(db,id,canViewPrivate);
  await ensure(db);
  const bucket_seconds = latestOnly ? 0 : overview ? 300 : nodeBucketSeconds(hours);
  const size = bucket_seconds * 1000;
  // Project exactly the same capped task set an Agent receives, even when a
  // new node joins a fleet with more dynamic tasks than one probe can run.
  const eligibility = `WITH eligible AS (
    SELECT t.id FROM monitor_tasks t WHERE t.enabled=1 AND t.deleted_at IS NULL
      AND ${latencyTask} AND (${assignment('t','?3')}) ORDER BY t.id LIMIT ${MAX_TASKS_PER_NODE}
  )`;
  const scope = `FROM servers s JOIN eligible e JOIN monitor_tasks t ON t.id=e.id`;
  const windowFrom=(gap?.through??now)-hours*HOUR_MS;
  // Whole-hour replacement lets legacy hourly fallbacks and fine observations
  // agree with a full query. Minimum overlap covers sealing and ordinary delay.
  const from=slice?slice.from:repair!==null?Math.max(repair,windowFrom):gap?.from??(view==='tail'?floorHour(now-15*60_000):windowFrom);
  // Clip both physical JSON sources and the final points/coverage SQL. A
  // repair may overlap the left edge of the 24h window, but doesn't widen it.
  const until=slice?slice.until:repair!==null?repair+HOUR_MS-1:now;
  if (packed) await ensurePacked(db);
  const earliest=floorHour(repair!==null?from:Math.min(from,now-2*HOUR_MS));
  const directSchema=packed && !latestOnly && await hasDirectFence({ ...packed.env,DB:packed.env?.DB??db },id,now);
  // Read this before the point query: a concurrent replay may still cause
  // one redundant repair, but cannot mark unseen data as synchronized.
  const directRevisions=view&&!gap&&directSchema&&(!slice||slice.index===0)
    ?await directLatencyRevisions(read,id,repair??windowFrom,until):undefined;
  const spans=directSchema?await directHistorySpans(db,id,earliest,until):null;
  const directEnabled=Boolean(spans?.direct.length);
  const hotFrom=now-2*HOUR_MS;
  const directWarm=repair===null&&(!slice||slice.index===0)&&Boolean(spans?.direct.some(([,hi])=>hi>=now-420000));
  const needsLegacyHot=Boolean(bucket_seconds&&packed&&until>=hotFrom&&(!directEnabled||spans.legacy.some(([,hi])=>hi>=hotFrom)));
  const hot = needsLegacyHot?await readHot(packed,id,now-2*HOUR_MS):null;
  if (hot) {
    const cooked=await reconcilePackedHot(read,Object.entries(hot.blocks??{}).filter(([at])=>repair===null||(Number(at)>=repair&&Number(at)<=until))
      .map(([at,rows])=>[id,Number(at),rows]));
    hot.blocks=Object.fromEntries(cooked.map(([,at,rows])=>[at,rows]));
  }
  const options={node:id,from,now:until,wallNow:now,grain:size,hotParameter:packed&&bucket_seconds?'?4':null,
    legacySpans:directEnabled?spans.legacy:null,directSpans:directEnabled?spans.direct:null};
  const previousSources=directEnabled&&!spans.legacy.length ? emptyMonitorHistorySources : packedSources(packed,options);
  const sources=directEnabled ? includeDirectSources(previousSources,options) : previousSources;
  // Direct raw blocks are retained for 25h. A wholly direct 30s view
  // requested for <=24h cannot need an hourly fallback: only legacy
  // intervals can lack fine rows while retaining hourly aggregates.
  if ((size===30000||overview) && previousSources===emptyMonitorHistorySources) sources.hour=emptyMonitorHistorySources.hour;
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
      fine AS MATERIALIZED (
        SELECT b.* FROM eligible e JOIN monitor_tasks t ON t.id=e.id
        JOIN ${sources.fine} b ON b.node_id=?3 AND b.task_id=t.id AND b.series_id=t.series_id AND b.grain_ms=${overview?`(CASE WHEN ${traceTask} THEN 30000 ELSE ${size} END)`:size}
        WHERE b.bucket_start BETWEEN (?1/${HOUR_MS})*${HOUR_MS} AND ?2
      ), coverage AS MATERIALIZED (
        SELECT task_id,(bucket_start/${HOUR_MS})*${HOUR_MS} AS hr,SUM(total_count) AS count FROM fine GROUP BY task_id,hr
      ), coarse AS MATERIALIZED (
        SELECT h.task_id,h.bucket_start,h.latency_sum,h.latency_count,h.packets_sent,h.packets_lost,h.total_count
        FROM eligible e JOIN monitor_tasks t ON t.id=e.id
        JOIN ${sources.hour} h ON h.task_id=t.id AND h.series_id=t.series_id AND h.node_id=?3
        LEFT JOIN coverage c ON c.task_id=h.task_id AND c.hr=h.bucket_start
        WHERE h.bucket_start BETWEEN ?1 AND ?2 AND h.total_count > COALESCE(c.count,0)
      ), points AS (
        SELECT task_id,bucket_start,latency_sum,latency_count,packets_sent,packets_lost,total_count,3600 AS resolution_seconds FROM coarse
        UNION ALL
        SELECT f.task_id,f.bucket_start,f.latency_sum,f.latency_count,f.packets_sent,f.packets_lost,f.total_count,NULL FROM fine f
        LEFT JOIN coarse c ON c.task_id=f.task_id AND c.bucket_start=(f.bucket_start/${HOUR_MS})*${HOUR_MS}
        WHERE f.bucket_start>=?1 AND c.task_id IS NULL
      )
      SELECT t.id AS task_id,t.name,t.kind,t.revision,t.series_id,h.bucket_start,h.resolution_seconds,h.total_count,h.latency_count,
          ROUND(1.0*h.latency_sum/NULLIF(h.latency_count,0),2) AS avg_latency_ms,
          CASE WHEN t.kind='icmp' THEN ${packetLoss('h.packets_sent','h.packets_lost')} END AS packet_loss_pct
      ${scope} LEFT JOIN points h ON h.task_id=t.id WHERE s.id=?3 AND ${nodeFilter}
      ORDER BY ${taskDisplayOrder},h.bucket_start`;
  } else {
    start = Math.ceil(from / size) * size;
    pointSql = `${eligibility} SELECT t.id AS task_id,t.name,t.kind,(h.bucket_start/${size})*${size} AS bucket_start,
          ROUND(1.0*SUM(h.latency_sum)/NULLIF(SUM(h.latency_count),0),2) AS avg_latency_ms,
          CASE WHEN t.kind='icmp' THEN ${measuredHistory} END AS packet_loss_pct
       ${scope} LEFT JOIN ${sources.hour} h ON h.task_id=t.id AND h.series_id=t.series_id AND h.node_id=s.id
         AND h.bucket_start BETWEEN ?1 AND ?2
       WHERE s.id=?3 AND ${nodeFilter} GROUP BY t.id,bucket_start ORDER BY ${taskDisplayOrder},bucket_start`;
  }
  let results,overviewBlocks,directFineBlocks;
  const workerFine=hours===24 && size===30_000 && previousSources===emptyMonitorHistorySources &&
    (Boolean(slice)||view==='tail'||view==='repair');
  if ((overview && previousSources===emptyMonitorHistorySources)||workerFine) {
    // One indexed physical row per five-minute block: let the Worker expand
    // the small summary, not SQLite's join/virtual table for every raw event.
    const columns=workerFine?'b.at,b.events':`b.at,CASE WHEN ${directOverviewCurrent} THEN b.summary_5m END summary,
         CASE WHEN ${directOverviewCurrent} THEN NULL ELSE b.events END events`;
    const physicalStart=workerFine?Math.floor(start/300_000)*300_000:start;
    const {results:blocks}=await read.prepare(`SELECT ${columns}
         FROM monitor_direct_blocks b JOIN servers s ON s.id=b.node_id
         WHERE b.node_id=?3 AND b.at BETWEEN ?1 AND ?2 AND ${nodeFilter} ORDER BY b.at`)
      .bind(physicalStart,until,id).all();
    if (workerFine) directFineBlocks=blocks;
    else overviewBlocks=blocks;
    ({results}=await read.prepare(`${eligibility}
      SELECT t.id task_id,t.name,t.kind,t.series_id,t.revision ${scope}
      WHERE (?1 IS NOT NULL AND ?2 IS NOT NULL) AND s.id=?3 AND ${nodeFilter} ORDER BY ${taskDisplayOrder}`)
      .bind(start,until,id).all());
  } else {
    ({results}=await read.prepare(pointSql).bind(start,until,id,...(packed&&bucket_seconds&&previousSources!==emptyMonitorHistorySources?
      [JSON.stringify(hot?.blocks??{})]:[])).all());
  }
  const byTask = new Map();
  for (const row of results) {
    if (!byTask.has(row.task_id)) byTask.set(row.task_id, { task_id: row.task_id, name: row.name, kind: row.kind,
      ...(view?{series_id:row.series_id,revision:row.revision}:{}), points: [] });
    if (row.bucket_start != null) byTask.get(row.task_id).points.push({
      bucket_start: row.bucket_start, avg_latency_ms: row.avg_latency_ms, packet_loss_pct: row.packet_loss_pct,
      ...(row.resolution_seconds ? { resolution_seconds: row.resolution_seconds } : {}),
      ...(overview && row.total_count!=null ? {probe_count:row.total_count,success_count:row.latency_count} : {})
    });
  }
  if (directFineBlocks) appendDirectFinePoints(directFineBlocks,results,byTask,start,until);
  if (overviewBlocks) for (const row of overviewBlocks) {
    const data=row.summary===null?summarizeDirectBlock(JSON.parse(row.events),until):JSON.parse(row.summary).s;
    for (const [task,series,_revision,total,delay,ok,sent,lost] of data) {
      const out=byTask.get(task);
      // A cosmetic task change increments revision but preserves its prior
      // series. The same physical direct block belongs to a single epoch.
      if (!out || out.series_id!==series) continue;
      out.points.push({bucket_start:row.at,avg_latency_ms:ok?Math.round(100*delay/ok)/100:null,
        packet_loss_pct:out.kind==='icmp'&&sent?Math.round(10000*lost/sent)/100:null,
        probe_count:total,success_count:ok});
    }
  }
  // A NextTrace card shows the latest fresh endpoint result, not an average
  // of the chart's buckets. Keep ICMP/TCP history and rollups unchanged.
  if (repair===null && (!slice||slice.index===0) && [...byTask.values()].some(task => MONITOR_TRACE_KINDS.includes(task.kind))) {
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
  if (packed && repair===null && (!slice||slice.index===0) && (directWarm || !bucket_seconds || [...byTask.values()].some(t=>MONITOR_TRACE_KINDS.includes(t.kind)))) {
    const shared=await safeMonitorFleet(packed,[id]);
    if (!shared) for (const task of byTask.values()) {
      // A pre-cutover legacy latest value must not reappear as current
      // while the snapshot is down. Historical curves remain intact.
      if (!bucket_seconds) task.points=task.points.filter(p=>legacyLiveAfterCutback(packed,p.bucket_start));
      if (MONITOR_TRACE_KINDS.includes(task.kind) && !legacyLiveAfterCutback(packed,task.latest_checked_at)) {
        Object.assign(task,{latest_packet_loss_pct:null,latest_latency_ms:null,latest_checked_at:null});
      }
    }
    const latest=shared?mergeMonitorLatest(hot?.latest,shared.get(id)):{};
    const {results: live} = await read.prepare(`${eligibility}
      SELECT t.id,t.revision,t.kind,t.interval_seconds FROM servers s JOIN eligible e JOIN monitor_tasks t ON t.id=e.id
      WHERE (?1 IS NOT NULL AND ?2 IS NOT NULL) AND s.id=?3 AND ${nodeFilter}`).bind(from,now,id).all();
    for (const t of live) {
      const out=byTask.get(t.id), point=latest[t.id];
      if (!out || !point || point.revision!==t.revision || point.checked_at < from || point.checked_at > now) continue;
      const loss=point.packets_sent > 0 ? Math.round(10000*point.packets_lost/point.packets_sent)/100 : null;
      if (!bucket_seconds && point.checked_at>=(out.points[0]?.bucket_start??0)) {
        out.points=[{bucket_start:point.checked_at,avg_latency_ms:point.ok?point.latency_ms:null,packet_loss_pct:t.kind==='icmp'?loss:null}];
      }
      // Fine direct history normally seals in five minutes plus grace.
      // Append only genuine healthy-path Snapshot observations newer than
      // the archive. This single shared read never triggers a D1 poll or
      // makes up an observation that the Agent did not report.
      if (directEnabled && (bucket_seconds===30||overview) && point.monitor_direct===true) {
        const last=out.points.at(-1)?.bucket_start??0;
        const warm=new Map();
        const preview=[];
        for (const sample of point.link_observations??[]) {
          const [at,ok,sent,lost,latency]=sample;
          const key=Math.floor(at/size)*size;
          if (!Number.isSafeInteger(at)||at<Math.max(from,now-420000)||at>now||key<=last) continue;
          if (overview) preview.push(sample);
          const acc=warm.get(key)??{latency:0,n:0,total:0,sent:0,lost:0};
          acc.total++;
          if (ok&&Number.isFinite(latency)) {acc.latency+=latency;acc.n++;}
          if (Number.isFinite(sent)&&sent>0&&Number.isFinite(lost)) {acc.sent+=sent;acc.lost+=lost;}
          warm.set(key,acc);
        }
        if (overview && preview.length) out.preview_samples=preview;
        for (const [key,acc] of [...warm].sort(([a],[b])=>a-b)) out.points.push({bucket_start:key,
          avg_latency_ms:acc.n?Math.round(100*acc.latency/acc.n)/100:null,
          packet_loss_pct:t.kind==='icmp'&&acc.sent?Math.round(10000*acc.lost/acc.sent)/100:null,
          ...(overview?{provisional:true,probe_count:acc.total,success_count:acc.n}:{})});
      }
      if (MONITOR_TRACE_KINDS.includes(t.kind) && point.checked_at>=Math.max(out.latest_checked_at??0,now-Math.max(t.interval_seconds*2,180)*1000)) {
        Object.assign(out,{latest_packet_loss_pct:point.ok?loss:null,latest_latency_ms:point.ok?point.latency_ms:null,latest_checked_at:point.checked_at});
      }
    }
  }
  return { id, hours, bucket_seconds, series: [...byTask.values()],
    ...(view?{window:{mode:view,through:repair!==null?repair+HOUR_MS:(gap?.through??now),start:Math.ceil(windowFrom/size)*size,replace_from:start,
      ...(repair!==null?{repair_hour:repair}:{}),
      ...(gap?{has_more:gap.hasMore}:{})}}:{}),
    ...(directRevisions?{direct_revisions:directRevisions,repair_supported:true}:{}),
    ...(view && directWarm && !gap?.hasMore ? {_stream_current_direct:true} : {}) };
}

export async function readMonitorHistory(db, { id, days, node }, now = Date.now(), packed = null) {
  await ensure(db);
  const taskCheck = await db.prepare(`SELECT t.id,t.kind FROM monitor_tasks t WHERE t.id=? AND t.deleted_at IS NULL AND ${latencyTask}`).bind(id).first();
  if (!taskCheck) throw new MonitorInputError('monitorTaskMissing', 404);
  const bucket_seconds = groupSizeSeconds(days * 24);
  const cutoff = Math.ceil((now - days * DAY_MS)/HOUR_MS)*HOUR_MS;
  const size = bucket_seconds * 1000;
  if (packed) await ensurePacked(db);
  const directSchema=packed && await hasDirectFence({ ...packed.env,DB:packed.env?.DB??db },node??'',now);
  const spans=directSchema&&node?await directHistorySpans(db,node,cutoff,now):null;
  const directEnabled=Boolean(directSchema&&(!spans||spans.direct.length));
  if (directEnabled) await ensureDirect(db);
  const hotFrom=now-2*HOUR_MS;
  const requestLegacyHot=node&&packed&&(!directEnabled||(await neededLegacyHotNodes(db,[node],hotFrom,now)).has(node));
  const hot = requestLegacyHot ? await readHot(packed,node,hotFrom) : null;
  let hotData=hot?.blocks??{};
  if (packed && !node) {
    const {results:assigned}=await db.prepare(`SELECT s.id FROM servers s JOIN monitor_tasks t
      ON t.id=? AND t.deleted_at IS NULL AND (${assignment('t','s.id')}) ORDER BY s.id LIMIT 20`).bind(id).all();
    const scoped=directEnabled ? await neededLegacyHotNodes(db,assigned.map(r=>r.id),hotFrom,now) : new Set(assigned.map(r=>r.id));
    hotData=(await Promise.all([...scoped].map(async nodeID=>
      Object.entries((await readHot(packed,nodeID,hotFrom))?.blocks??{}).map(([at,block])=>[nodeID,Number(at),block])
    ))).flat();
  }
  if (packed) {
    const cooked=await reconcilePackedHot(primary(db),node?Object.entries(hotData).map(([at,rows])=>[node,Number(at),rows]):hotData);
    hotData=node?Object.fromEntries(cooked.map(([,at,rows])=>[at,rows])):cooked;
  }
  const options={node,from:cutoff,now,hotParameter:packed?'?6':null,
    legacySpans:directEnabled?spans?.legacy:null,directSpans:directEnabled?spans?.direct:null};
  const previousSources=directEnabled&&spans&&!spans.legacy.length?emptyMonitorHistorySources:packedSources(packed,options);
  const sources=directEnabled ? includeDirectSources(previousSources,options) : previousSources;
  const points = await db.prepare(`SELECT (h.bucket_start / ${size}) * ${size} AS bucket_start,
      ROUND(1.0*SUM(h.latency_sum) / NULLIF(SUM(h.latency_count),0),2) AS avg_latency_ms,
      SUM(h.total_count) AS total_count, SUM(h.ok_count) AS ok_count,
      CASE WHEN t.kind='icmp' THEN ${measuredHistory} END AS packet_loss_pct
    FROM ${sources.hour} h JOIN monitor_tasks t ON t.id=h.task_id AND t.series_id=h.series_id
    JOIN servers s ON s.id=h.node_id WHERE t.id=?1 AND t.deleted_at IS NULL AND ${latencyTask} AND h.bucket_start>=?2
      AND (${assignment('t','s.id')}) AND (?3 IS NULL OR h.node_id=?4)
    GROUP BY 1 ORDER BY 1 LIMIT ?5`).bind(id,cutoff,node,node,Math.ceil(days * DAY_MS / size) + 2,...(packed&&previousSources!==emptyMonitorHistorySources?[JSON.stringify(hotData)]:[])).all();
  return { id, days, kind: taskCheck.kind, bucket_seconds, points: points.results };
}

export async function pruneMonitorHistory(db, now = Date.now(), {paced=false} = {}) {
  // Don't create optional monitoring tables solely because a cron tick ran.
  if (!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='monitor_hourly'").first()) return;
  const end = floorHour(now - HISTORY_DAYS * DAY_MS);
  if (paced) {
    // Cap the old table catch-up even if retried concurrently or after a
    // crash. The claim and deletes are in one transactional D1 batch.
    await db.prepare('CREATE TABLE IF NOT EXISTS monitor_retention_slots(slot INTEGER PRIMARY KEY, token TEXT NOT NULL)').run();
    const slot=floorHour(now), token=crypto.randomUUID();
    const guard='EXISTS(SELECT 1 FROM monitor_retention_slots WHERE slot=? AND token=?)';
    const batch=[db.prepare('INSERT INTO monitor_retention_slots(slot,token) VALUES (?,?) ON CONFLICT DO NOTHING').bind(slot,token),
      db.prepare(`DELETE FROM monitor_hourly WHERE (task_id,series_id,bucket_start,node_id) IN (
        SELECT task_id,series_id,bucket_start,node_id FROM monitor_hourly WHERE bucket_start<? AND ${guard}
        ORDER BY bucket_start LIMIT 50)`).bind(end,slot,token)];
    if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='monitor_subhour'").first()) {
      for (const [grain,age] of [[SHORT_BUCKET_MS,25*HOUR_MS],[MID_BUCKET_MS,8*DAY_MS]]) {
        batch.push(db.prepare(`DELETE FROM monitor_subhour WHERE (node_id,task_id,series_id,grain_ms,bucket_start) IN (
          SELECT node_id,task_id,series_id,grain_ms,bucket_start FROM monitor_subhour WHERE grain_ms=? AND bucket_start<? AND ${guard}
          ORDER BY bucket_start LIMIT 100)`).bind(grain,Math.floor((now-age)/grain)*grain,slot,token));
      }
    }
    // Do not cascade a deleted task's entire history during the transition.
    batch.push(db.prepare('DELETE FROM monitor_retention_slots WHERE slot IN (SELECT slot FROM monitor_retention_slots WHERE slot<? LIMIT 1)')
      .bind(slot-2*DAY_MS));
    await db.batch(batch);
    return;
  }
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

export async function publicTaskLatencyRoster(db,nodes,now=Date.now()) {
  // One primary SQL snapshot of current policy, visibility and task assignment.
  // Older settings stores without a site_options row safely use the HTTP fallback.
  const sql=`WITH public_nodes AS (
    SELECT s.id,
      COALESCE(json_extract(policy.value,'$.wss_report_enabled'),
        (SELECT value FROM settings WHERE key='wss_report_enabled'),'true') AS enabled,
      COALESCE(json_extract(policy.value,'$.wss_report_hours'),
        (SELECT value FROM settings WHERE key='wss_report_hours')) AS hours
    FROM servers s JOIN settings policy ON policy.key='site_options'
    WHERE s.id IN (SELECT value FROM json_each(?1)) AND ${visibleNode}
      AND json_valid(policy.value)
      AND COALESCE(json_extract(policy.value,'$.is_public'),
        (SELECT value FROM settings WHERE key='is_public'))='true'
      AND COALESCE(json_extract(policy.value,'$.turnstile_enabled'),
        (SELECT value FROM settings WHERE key='turnstile_enabled'),'false') IN ('false',0)
      AND COALESCE((SELECT e.owned FROM monitor_direct_epochs e
        WHERE e.node_id=s.id AND e.starts<=?2 ORDER BY e.starts DESC LIMIT 1),0)=1
  ), ranked AS (
    SELECT s.id node,t.id,t.kind,t.revision,t.series_id, s.enabled, s.hours,
      ROW_NUMBER() OVER(PARTITION BY s.id ORDER BY t.id) rank
    FROM public_nodes s JOIN monitor_tasks t
      ON t.enabled=1 AND t.deleted_at IS NULL AND ${latencyTask} AND (${assignment('t','s.id')})
  ) SELECT node,id,revision,series_id,enabled,hours FROM ranked
    WHERE rank<=${MAX_TASKS_PER_NODE} AND kind IN ('tcp','icmp')`;
  const {results}=await primary(db).prepare(sql).bind(JSON.stringify(nodes),now).all();
  if (!results.length) return {until:null,tasks:new Set()};
  const {enabled,hours}=results[0];
  const until=taskLatencyStreamUntil({is_public:'true',wss_report_enabled:enabled,wss_report_hours:hours},now);
  return {until,tasks:new Set(until===null?[]:results.map(r=>[r.node,r.id,r.series_id,r.revision].join(':')))};
}


export async function serviceLinkOptions(db) {
  await ensure(db);
  return (await db.prepare(`SELECT s.id nodeId,t.id taskId,t.name,t.kind FROM servers s JOIN monitor_tasks t
    ON t.enabled=1 AND t.deleted_at IS NULL AND (${assignment('t','s.id')})
    WHERE s.is_hidden='0' ORDER BY s.id,${taskDisplayOrder}`).all()).results;
}
export async function serviceLinkEvidence(db, checks, packed = null) {
  if (!checks.length) return [];
  const query=read=>read.prepare(`WITH pairs AS (
    SELECT DISTINCT json_extract(value,'$.nodeId') node,json_extract(value,'$.taskId') task FROM json_each(?)
  ) SELECT s.id nodeId,t.id taskId,s.history_partition_id,s.timestamp,s.name node_name,t.name task_name,t.kind,t.interval_seconds,t.revision,
    r.checked_at,r.ok,r.latency_ms,r.link_observations FROM pairs p
    JOIN servers s ON s.id=p.node AND s.is_hidden='0'
    JOIN monitor_tasks t ON t.id=p.task AND t.enabled=1 AND t.deleted_at IS NULL AND (${assignment('t','s.id')})
    LEFT JOIN monitor_results r ON r.node_id=s.id AND r.task_id=t.id AND r.revision=t.revision`)
    .bind(JSON.stringify(checks.map(({nodeId,taskId})=>({nodeId,taskId}))));
  let {results}=await query(db).all();
  if (packed && results.length) {
    // Do not address the hot buffer until this request's public-node and
    // assignment constraints have passed in D1.
    const nodes=[...new Set(results.map(r=>r.nodeId))];
    let hot=null;
    try { hot=await readMonitorFleet(packed,nodes); }
    catch(error) { if (!(error instanceof MonitorSnapshotUnavailable)) throw error; }
    // Revalidate publication/assignment after the cross-object await. A
    // previously public node or retired task must not escape with stale scope.
    ({results}=await query(primary(packed.env?.DB??db)).all());
    for (const row of results) {
      if (!hot) {
        // The old lane is authoritative again after a configured cutback.
        // Otherwise a live snapshot failure means unknown, not offline.
        if (!packed.until || (row.checked_at??0)<packed.until)
          Object.assign(row,{checked_at:null,ok:null,latency_ms:null,link_observations:null});
        continue;
      }
      const s=hot.get(row.nodeId)?.[row.taskId];
      if (s?.revision!==row.revision || s.checked_at<(row.checked_at??0)) continue;
      Object.assign(row,{checked_at:s.checked_at,ok:s.ok,latency_ms:s.latency_ms,link_observations:JSON.stringify(s.link_observations)});
    }
  }
  return results;
}
