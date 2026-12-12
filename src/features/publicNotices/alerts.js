import { retireRecoveredOffline } from './lifecycle.js';
import { appendTransition, ensureEventLog } from './events.js';

// Separate from delivery/dedup history: opening or hiding the bell must never suppress a real notification.
const schemas = new WeakMap();
const LIMIT = 100;
const sqlView = `
 SELECT a.id, a.scope, a.started_at, a.is_read, a.is_hidden, s.name
 FROM json_each(?) policy JOIN fable_active_notices a ON a.scope = json_extract(policy.value, '$.scope')
 JOIN servers s ON s.id = a.server_id
 WHERE s.is_hidden = '0' AND length(trim(s.name)) > 0
   AND (json_extract(policy.value,'$.kind') != 'offline' OR COALESCE(s.offline_notify_disabled, '0') != '1')
   AND (COALESCE(json_array_length(policy.value,'$.servers'),0) = 0 OR
        EXISTS (SELECT 1 FROM json_each(policy.value,'$.servers') WHERE value = s.id))
   AND (json_extract(policy.value,'$.kind') != 'traffic' OR
        (CAST(s.traffic_limit AS REAL) > 0 AND COALESCE(s.traffic_alert_percent, json_extract(policy.value,'$.threshold'), 0) > 0))`;

function schema(db) {
  if (!schemas.has(db)) schemas.set(db, (async () => {
    await db.prepare(`CREATE TABLE IF NOT EXISTS fable_active_notices (
    scope TEXT NOT NULL, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))), started_at INTEGER NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0, is_hidden INTEGER NOT NULL DEFAULT 0, detail TEXT,
    PRIMARY KEY(scope, server_id)
  )`).run();
    const {results} = await db.prepare('PRAGMA table_info(fable_active_notices)').all();
    if (!results.some(row => row.name === 'detail')) {
      try { await db.prepare('ALTER TABLE fable_active_notices ADD COLUMN detail TEXT').run(); }
      catch (e) { if (!/duplicate column name/i.test(String(e?.message))) throw e; }
    }
  })().catch(e => { schemas.delete(db); throw e; }));
  return schemas.get(db);
}

const seeded = new WeakMap();

// Import still-active pre-upgrade episodes with their original IDs, dates and moderation.
export async function seedNoticeEvents(db, settings) {
  if (!scopesFor(settings).length) return;
  if (!seeded.has(db)) seeded.set(db, Promise.all([schema(db), ensureEventLog(db)])
    .then(() => appendTransition(db, null, 'notice', Date.now()).run())
    .catch(e => { seeded.delete(db); throw e; }));
  return seeded.get(db);
}

export function scopesFor(settings) {
  const map = settings.notification_delivery?.publicAlerts || {};
  const result = [];
  if (map.offline && Number(settings.tg_notify) > 0) result.push({kind:'offline',scope:map.offline});
  if (map.traffic) result.push({kind:'traffic',scope:map.traffic,threshold:Number(settings.traffic_alert_threshold) || 0});
  for (const rule of settings.resource_alert_rules || []) {
    const scope = map['resource:' + rule.id];
    if (scope) result.push({kind:'resource',scope,metric:rule.metric,ruleName:rule.name,servers:rule.servers});
  }
  return result;
}

export function hasPublicResourceRule(settings) {
  const scopes = settings.notification_delivery?.publicAlerts;
  return Boolean(scopes && settings.resource_alert_rules?.some(rule => scopes['resource:' + rule.id]));
}

// Missing data is not a recovery. Callers pass only evaluated rows. Insert-on-conflict preserves the
// episode ID and independent flags across repeated samples; confirmed recovery removes the episode.
export async function applyAlertObservations(db, observations, now = Date.now()) {
  if (!observations.length) return;
  try {
    await schema(db);
    await ensureEventLog(db);
    for (let offset = 0; offset < observations.length; offset += 250) {
      const batch = observations.slice(offset, offset + 250);
      const up = batch.filter(x => x[2]), down = batch.filter(x => !x[2]);
      const stmts = [];
      if (down.length) stmts.push(appendTransition(db, down, 'notice', now), appendTransition(db, down, 'recovery', now), retireRecoveredOffline(db, down));
      if (down.length) stmts.push(db.prepare(`DELETE FROM fable_active_notices
        WHERE (scope,server_id) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))`).bind(JSON.stringify(down)));
      if (up.length) stmts.push(db.prepare(`INSERT INTO fable_active_notices(scope,server_id,started_at,detail)
        SELECT json_extract(j.value,'$[0]'), s.id, ?, json_extract(j.value,'$[3]') FROM json_each(?) j JOIN servers s ON s.id = json_extract(j.value,'$[1]')
        WHERE s.is_hidden = '0' AND trim(s.name) != '' AND json_extract(j.value,'$[0]') IN (
          SELECT permission.value FROM (SELECT value FROM settings WHERE key = 'site_options') options, json_each(options.value,'$.notification_delivery.publicAlerts') permission
        ) ON CONFLICT(scope,server_id) DO NOTHING`).bind(now,JSON.stringify(up)));
      if (up.length) stmts.push(appendTransition(db, up, 'notice', now));
      await db.batch(stmts);
    }
  } catch { console.warn('[PublicNotices] Could not update active alerts'); } // leave existing external alert transport unaffected
}

export async function discardAlertScope(db, scope) {
  try { await schema(db); await db.prepare('DELETE FROM fable_active_notices WHERE scope = ?').bind(scope).run(); }
  catch { console.warn('[PublicNotices] Could not clean up retired rule'); } // unreachable via policy even if cleanup failed
}

export async function listActiveAlertPage(db, settings, view, page = 0) {
  const policy = scopesFor(settings);
  if (!policy.length) return {items:[], more:false};
  await schema(db);
  const management = view === 'management';
  const {results} = await db.prepare(`${sqlView} ${management ? '' : 'AND a.is_hidden = 0'}
    ORDER BY a.started_at DESC, a.id LIMIT ? OFFSET ?`)
    .bind(JSON.stringify(policy), management ? LIMIT + 1 : LIMIT, management ? page * LIMIT : 0).all();
  const byScope = new Map(policy.map(p => [p.scope, p]));
  const items = results.slice(0, LIMIT).map(row => {
    const {kind,metric,ruleName} = byScope.get(row.scope);
    return { id:'alert:' + row.id, kind, name:row.name, started_at:row.started_at,
      ...(metric ? {metric} : {}), ...(view !== 'visitor' ? {read:row.is_read === 1} : {}),
      ...(management ? {hidden:row.is_hidden === 1, ...(ruleName ? {rule_name:ruleName} : {})} : {}) };
  });
  return {items, more:management && results.length > LIMIT};
}

export async function listActiveAlerts(db, settings, view) {
  return (await listActiveAlertPage(db, settings, view)).items;
}

export async function setActiveAlertState(db, settings, {alertId, read, hidden}) {
  const policy = scopesFor(settings);
  if (!policy.length) return false;
  await schema(db);
  const result = await db.prepare(`UPDATE fable_active_notices SET is_read = COALESCE(?, is_read), is_hidden = COALESCE(?, is_hidden)
    WHERE id = ? AND id IN (SELECT id FROM (${sqlView} AND a.id = ?))`).bind(read,hidden,alertId,JSON.stringify(policy),alertId).run();
  return result.meta.changes > 0;
}
