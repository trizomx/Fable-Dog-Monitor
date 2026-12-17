import { publishedTrafficPool } from './trafficPoolGapPolicy.js';
import { NO_AUTO_RENEWAL } from '../renewal/store.js';
import { ensureServerExpiryColumns } from '../../database/updateDatabase.js';
import { shiftExpiryDays } from '../../shared/expiry-schedule.js';
import { EXPIRE_REMINDER_DAYS_MAX, getExpireReminderDays, normalizeNotificationTimezone } from '../../utils/settings.js';
import { dateNoticeIdSql, dateNoticeSerial, dateNoticeZoneSql } from './renewalDates.js';
import { longOfflineSql, openDateNotices, retiredDateNotices, staleDateNoticeCutoff } from './staleDateNotices.js';
import { normalizeCurrency, normalizeOptionalBillingCycle } from '../../utils/serverBilling.js';

const ready = new WeakMap();
const LIMIT = 100;
const DAY = 86400000;
const canRestoreRenewalArchive = e => `${e}.is_archived=1 AND ${e}.is_deleted=0 AND ${e}.is_hidden=0 AND ${e}.manual_renewal_archive_id<>''`;

export const timedCleanupEvents = `((phase='recovery' AND kind IN ('offline','cloudflare'))
  OR (phase='notice' AND kind IN ('renewal_manual','renewal_auto','renewal_undo')))`;

export function ensureEventLog(db) {
  if (!ready.has(db)) ready.set(db, db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS fable_notice_events (
      id TEXT PRIMARY KEY NOT NULL, server_id TEXT NOT NULL, kind TEXT NOT NULL,
      phase TEXT NOT NULL, occurred_at INTEGER NOT NULL, metric TEXT, expires_on TEXT,
      is_read INTEGER NOT NULL DEFAULT 0, is_hidden INTEGER NOT NULL DEFAULT 0,
      is_pinned INTEGER NOT NULL DEFAULT 0, is_deleted INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0, read_at INTEGER, manual_renewal_archive_id TEXT,
      price TEXT, currency TEXT, billing_cycle TEXT, expire_at_ms INTEGER, expire_timezone TEXT, usage_percent REAL, detail TEXT,
      renewal_from_date TEXT, renewal_from_ms INTEGER, renewal_from_timezone TEXT,
      renewal_to_date TEXT, renewal_to_ms INTEGER, renewal_to_timezone TEXT
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_fable_notice_events_order ON fable_notice_events(is_deleted,is_pinned DESC,occurred_at DESC,id DESC)'),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_fable_notice_pool_gap ON fable_notice_events(server_id,occurred_at) WHERE kind='traffic_pool_gap'"),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_fable_open_date_notices ON fable_notice_events(server_id) WHERE ${openDateNotices}`)
  ]).then(async () => {
    const {results} = await db.prepare('PRAGMA table_info(fable_notice_events)').all();
    const fields = new Set(results.map(row => row.name));
    for (const [name,type] of [['expire_at_ms','INTEGER'],['expire_timezone','TEXT'],['usage_percent','REAL'],['detail','TEXT'],
        ['renewal_from_date','TEXT'],['renewal_from_ms','INTEGER'],['renewal_from_timezone','TEXT'],
        ['renewal_to_date','TEXT'],['renewal_to_ms','INTEGER'],['renewal_to_timezone','TEXT'],
        ['is_archived','INTEGER NOT NULL DEFAULT 0'],['read_at','INTEGER'],['manual_renewal_archive_id','TEXT']]) {
      if (fields.has(name)) continue;
      try { await db.prepare(`ALTER TABLE fable_notice_events ADD COLUMN ${name} ${type}`).run(); }
      catch (e) { if (!/duplicate column name/i.test(String(e?.message))) throw e; }
    }
    await db.batch([
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_fable_notice_read_retention
        ON fable_notice_events(read_at) WHERE is_deleted=0 AND is_archived=0 AND is_pinned=0
          AND ${timedCleanupEvents} AND is_read=1 AND read_at IS NOT NULL`),
      db.prepare('DROP INDEX IF EXISTS idx_fable_notice_read_cleanup'),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_fable_retired_date_occurrence
        ON fable_notice_events(server_id,kind,expire_at_ms) WHERE ${retiredDateNotices}`)
    ]);
  }).catch(error => { ready.delete(db); throw error; }));
  return ready.get(db);
}

// An episode is still tracked separately, even if someone reads or deletes either event.
export function appendTransition(db, observations, phase, now) {
  const match = observations === null ? '' : `AND (a.scope,a.server_id) IN (
    SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))`;
  const recovery = phase === 'recovery';
  const observation = recovery ? `LEFT JOIN json_each(?) o
    ON json_extract(o.value,'$[0]') = a.scope AND json_extract(o.value,'$[1]') = a.server_id` : '';
  const detail = recovery ? `CASE WHEN p.key = 'offline' THEN a.detail ELSE json_extract(o.value,'$[3]') END` : 'a.detail';
  return db.prepare(`INSERT INTO fable_notice_events
    (id,server_id,kind,phase,occurred_at,metric,is_read,is_hidden,detail)
    SELECT (CASE WHEN ? = 'recovery' THEN 'recovery:' ELSE 'alert:' END) || a.id, s.id,
      CASE WHEN p.key LIKE 'resource:%' THEN 'resource' ELSE p.key END,
      ?, CASE WHEN ? = 'recovery' THEN ? ELSE a.started_at END, json_extract(rule.value,'$.metric'),
      CASE WHEN ? = 'recovery' THEN 0 ELSE a.is_read END,
      CASE WHEN ? = 'recovery' THEN 0 ELSE a.is_hidden END, ${detail}
    FROM fable_active_notices a
    JOIN servers s ON s.id = a.server_id
    JOIN settings st ON st.key = 'site_options'
    JOIN json_each(st.value,'$.notification_delivery.publicAlerts') p ON p.value = a.scope
    LEFT JOIN json_each(st.value,'$.resource_alert_rules') rule ON p.key = ('resource:' || json_extract(rule.value,'$.id'))
    ${observation}
    WHERE s.is_hidden = '0' AND length(trim(s.name)) > 0
      ${match}
    ON CONFLICT(id) DO NOTHING`).bind(phase,phase,phase,now,phase,phase,...(recovery ? [JSON.stringify(observations || [])] : []),...(observations === null ? [] : [JSON.stringify(observations)]));
}

const date = serial => new Date(serial).toISOString().slice(0,10);

export async function collectDateNotices(db, settings, now = Date.now()) {
  if (settings.public_notice_enabled !== 'true' || settings.show_expire !== 'true') return;
  const expiry = getExpireReminderDays(settings.expire_reminder);
  const billing = getExpireReminderDays(settings.billing_notice_days) ||
    Object.values(settings.billing_notice_overrides || {}).some(days => days > 0);
  const scope = settings.notification_delivery?.publicAlerts?.expiry;
  if (!billing && (!expiry || !scope)) return;
  await Promise.all([ensureEventLog(db), ensureServerExpiryColumns(db)]);
  const zone = normalizeNotificationTimezone(settings.expire_notification_timezone || settings.notification_timezone);
  const today = dateNoticeSerial(now,zone);
  if (expiry && scope) {
    // Preserve existing per-expiry moderation, independent of legacy cleanup.
    await db.prepare(`CREATE TABLE IF NOT EXISTS fable_notice_state (
      server_id TEXT NOT NULL, expires_on TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0,
      is_hidden INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(server_id,expires_on))`).run();
    await db.prepare(`INSERT INTO fable_notice_events
      (id,server_id,kind,phase,occurred_at,expires_on,is_read,is_hidden,price,currency,billing_cycle)
      SELECT ${dateNoticeIdSql('expiry')}, s.id, 'expiry', 'notice', ?, s.expire_date,
        COALESCE(old.is_read,0), COALESCE(old.is_hidden,0), s.price, s.currency, s.billing_cycle
      FROM servers s JOIN settings st ON st.key = 'site_options'
      LEFT JOIN fable_notice_state old ON old.server_id = s.id AND old.expires_on = s.expire_date
      WHERE s.is_hidden = '0' AND s.expire_at_ms IS NULL AND length(trim(s.name)) > 0 AND date(s.expire_date,'+0 days') = s.expire_date
        AND s.expire_date >= ? AND s.expire_date <= ? AND NOT ${longOfflineSql('s')}
        AND json_extract(st.value,'$.public_notice_enabled') = 'true'
        AND COALESCE(json_extract(st.value,'$.show_expire'),'true') = 'true'
        AND ${NO_AUTO_RENEWAL}
        AND json_extract(st.value,'$.notification_delivery.publicAlerts.expiry') = ?
        AND CAST(json_extract(st.value,'$.expire_reminder') AS TEXT) = ?
      ON CONFLICT(id) DO UPDATE SET is_archived=0, manual_renewal_archive_id=''
      WHERE fable_notice_events.expire_at_ms IS NULL AND ${canRestoreRenewalArchive('fable_notice_events')}
      AND EXISTS (SELECT 1 FROM settings live_zone WHERE live_zone.key='site_options' AND ${dateNoticeZoneSql('live_zone')}=?)`).bind(now,date(today+DAY),date(today+expiry*DAY),staleDateNoticeCutoff(now),scope,String(expiry),zone).run();
  }
  if (billing) {
    // Read both policy values at write time. A stored zero takes precedence over the global default.
    await db.prepare(`WITH policy AS (
      SELECT value, CAST(json_extract(value,'$.billing_notice_days') AS INTEGER) AS default_days
      FROM settings WHERE key = 'site_options'
        AND json_extract(value,'$.public_notice_enabled') = 'true'
        AND COALESCE(json_extract(value,'$.show_expire'),'true') = 'true'
    ), candidates AS (
      SELECT ${dateNoticeIdSql('billing')} AS event_id,s.id,s.expire_date,s.price,s.currency,s.billing_cycle,COALESCE(o.value,p.default_days,0) AS days
      FROM policy p JOIN servers s
      LEFT JOIN json_each(p.value,'$.billing_notice_overrides') o ON o.key = s.id AND o.type = 'integer'
      WHERE s.is_hidden = '0' AND s.expire_at_ms IS NULL AND length(trim(s.name)) > 0 AND date(s.expire_date,'+0 days') = s.expire_date
        AND s.expire_date BETWEEN ? AND ? AND NOT ${longOfflineSql('s')}
    )
    INSERT INTO fable_notice_events (id,server_id,kind,phase,occurred_at,expires_on,price,currency,billing_cycle)
    SELECT event_id,id,'billing','notice',?,expire_date,price,currency,billing_cycle
    FROM candidates WHERE days BETWEEN 1 AND ${EXPIRE_REMINDER_DAYS_MAX} AND expire_date <= date(?, '+' || days || ' days')
    ON CONFLICT(id) DO UPDATE SET is_archived=0, manual_renewal_archive_id=''
    WHERE fable_notice_events.expire_at_ms IS NULL AND ${canRestoreRenewalArchive('fable_notice_events')}
      AND EXISTS (SELECT 1 FROM settings live_zone WHERE live_zone.key='site_options' AND ${dateNoticeZoneSql('live_zone')}=?)`).bind(date(today),date(today+EXPIRE_REMINDER_DAYS_MAX*DAY),staleDateNoticeCutoff(now),now,date(today),zone).run();
  }
  await collectPreciseDateNotices(db, settings, now);
}

export async function collectPreciseDateNotices(db, settings, now = Date.now()) {
  if (settings.public_notice_enabled !== 'true' || settings.show_expire !== 'true') return;
  const scopes = settings.notification_delivery?.publicAlerts || {};
  const expiryDays = scopes.expiry ? getExpireReminderDays(settings.expire_reminder) : 0;
  const globalDays = getExpireReminderDays(settings.billing_notice_days);
  const overrides = settings.billing_notice_overrides || {};
  const maxDays = Math.max(expiryDays, globalDays, ...Object.values(overrides));
  if (maxDays <= 0) return;
  await Promise.all([ensureEventLog(db), ensureServerExpiryColumns(db)]);
  const {results} = await db.prepare(`SELECT s.id,s.expire_at_ms,s.expire_timezone,${NO_AUTO_RENEWAL} AS notify_expiry,
      NOT EXISTS (SELECT 1 FROM fable_notice_events e WHERE e.id=${dateNoticeIdSql('expiry')}
        AND (e.is_deleted=1 OR (e.expire_at_ms=s.expire_at_ms AND e.expire_timezone=s.expire_timezone
          AND NOT COALESCE((${canRestoreRenewalArchive('e')}),0)))) AS pending_expiry,
      NOT EXISTS (SELECT 1 FROM fable_notice_events e WHERE e.id=${dateNoticeIdSql('billing')}
        AND (e.is_deleted=1 OR (e.expire_at_ms=s.expire_at_ms AND e.expire_timezone=s.expire_timezone
          AND NOT COALESCE((${canRestoreRenewalArchive('e')}),0)))) AS pending_billing
    FROM servers s JOIN settings st ON st.key = 'site_options'
    WHERE s.is_hidden = '0' AND trim(s.name) != '' AND s.expire_at_ms BETWEEN ? AND ?
      AND NOT ${longOfflineSql('s')}
      AND json_extract(st.value,'$.public_notice_enabled') = 'true'
      AND COALESCE(json_extract(st.value,'$.show_expire'),'true') = 'true'
      AND ((? = 1 AND pending_expiry = 1) OR (? = 1 AND pending_billing = 1))
    `).bind(now,now+(maxDays+2)*DAY,staleDateNoticeCutoff(now),+!!expiryDays,+!!(globalDays || Object.values(overrides).some(days=>days>0))).all();
  const due = [];
  for (const row of results) {
    // Panel input uses the provider's calendar days, not a fixed number of elapsed hours.
    const billing = Object.hasOwn(overrides,row.id) ? overrides[row.id] : globalDays;
    if (row.pending_billing && billing > 0 && (shiftExpiryDays(row.expire_at_ms,row.expire_timezone,-billing) ?? Infinity) <= now)
      due.push(['billing',row.id,row.expire_at_ms,row.expire_timezone,billing]);
    if (row.pending_expiry && expiryDays > 0 && row.expire_at_ms > now && row.notify_expiry &&
        (shiftExpiryDays(row.expire_at_ms,row.expire_timezone,-expiryDays) ?? Infinity) <= now)
      due.push(['expiry',row.id,row.expire_at_ms,row.expire_timezone,expiryDays]);
  }
  for (let n=0;n<due.length;n+=40) {
    await db.batch(due.slice(n,n+40).map(([kind,id,ms,tz,days]) => db.prepare(`
      INSERT INTO fable_notice_events
        (id,server_id,kind,phase,occurred_at,expires_on,price,currency,billing_cycle,expire_at_ms,expire_timezone)
      SELECT ${dateNoticeIdSql(kind)},s.id,?,'notice',?,s.expire_date,s.price,s.currency,s.billing_cycle,s.expire_at_ms,s.expire_timezone
      FROM servers s JOIN settings st ON st.key = 'site_options'
      WHERE s.id = ? AND s.expire_at_ms = ? AND s.expire_timezone = ? AND s.is_hidden = '0'
        AND trim(s.name) != '' AND NOT ${longOfflineSql('s')} AND json_extract(st.value,'$.public_notice_enabled') = 'true'
        AND COALESCE(json_extract(st.value,'$.show_expire'),'true') = 'true' AND (${kind === 'expiry'
          ? NO_AUTO_RENEWAL + " AND json_extract(st.value,'$.notification_delivery.publicAlerts.expiry') = ? AND CAST(json_extract(st.value,'$.expire_reminder') AS INTEGER) = ?"
          : "COALESCE((SELECT value FROM json_each(st.value,'$.billing_notice_overrides') WHERE key=s.id AND type='integer'),CAST(json_extract(st.value,'$.billing_notice_days') AS INTEGER),0) = ?"})
      ON CONFLICT(id) DO UPDATE SET expire_at_ms=excluded.expire_at_ms, expire_timezone=excluded.expire_timezone,
        is_archived=CASE WHEN ${canRestoreRenewalArchive('fable_notice_events')} THEN 0 ELSE fable_notice_events.is_archived END,
        manual_renewal_archive_id=CASE WHEN ${canRestoreRenewalArchive('fable_notice_events')} THEN '' ELSE fable_notice_events.manual_renewal_archive_id END
        WHERE (fable_notice_events.is_deleted=0 AND fable_notice_events.manual_renewal_archive_id IS NULL
          AND (fable_notice_events.expire_at_ms IS NOT excluded.expire_at_ms OR fable_notice_events.expire_timezone IS NOT excluded.expire_timezone))
          OR (${canRestoreRenewalArchive('fable_notice_events')} AND fable_notice_events.expire_at_ms=excluded.expire_at_ms
          AND fable_notice_events.expire_timezone=excluded.expire_timezone)
      `).bind(kind,now,id,ms,tz,staleDateNoticeCutoff(now),...(kind === 'expiry' ? [scopes.expiry,days] : [days]))));
  }
}

function billingView(row) {
  if (!row.show_price) return {};
  const raw = String(row.price ?? '').trim();
  const amount = /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : NaN;
  const price = amount === -1 ? 0 : Number.isFinite(amount) && amount >= 0 ? amount : undefined;
  const currency = price === undefined ? '' : normalizeCurrency(row.currency);
  const cycle = normalizeOptionalBillingCycle(row.billing_cycle);
  return {...(price === undefined ? {} : {price}), ...(currency ? {currency} : {}), ...(cycle ? {billing_cycle:cycle} : {})};
}

const ALERT_METRICS = ['cpu','ram','disk','tcpConn','udpConn','netIn','netOut'];
function detailView(row) {
  let d;
  try { d = JSON.parse(row.detail); } catch { return {}; }
  if (!d || typeof d !== 'object') return {};
  if (row.kind === 'traffic_pool_gap' && Number.isSafeInteger(d.gap_from) && Number.isSafeInteger(d.gap_to) &&
      d.gap_from>0 && d.gap_from<d.gap_to && d.gap_to<=row.occurred_at) {
    return {gap_from:d.gap_from, gap_to:d.gap_to};
  }
  if (row.kind === 'cloudflare' && Number.isInteger(d.threshold) && d.threshold >= 1 && d.threshold <= 100) return {alert_threshold:d.threshold};
  if (row.kind === 'offline' && Number.isSafeInteger(d.offline_at) && d.offline_at > 0 && d.offline_at <= row.occurred_at) {
    return {offline_at:d.offline_at};
  }
  if (row.kind === 'traffic' && Number.isFinite(d.value) && d.value >= 0 && Number.isFinite(d.threshold) && d.threshold > 0) {
    return {alert_value:d.value, alert_threshold:d.threshold};
  }
  if (row.kind === 'resource' && Array.isArray(d.metrics)) {
    const alert_metrics = d.metrics.filter(m => m && ALERT_METRICS.includes(m.metric) &&
      Number.isFinite(m.value) && m.value >= 0 && Number.isFinite(m.threshold) && m.threshold > 0)
      .slice(0, ALERT_METRICS.length).map(({metric,value,threshold})=>({metric,value,threshold}));
    return alert_metrics.length ? {alert_metrics} : {};
  }
  return {};
}

const renewalKind = `e.kind IN ('renewal_manual','renewal_auto','renewal_undo')`;
const visibleEvent = (administrator = false) => `e.is_hidden = 0 AND e.is_archived = 0 AND (
      (${renewalKind} AND ${administrator ? '1' : '0'}) OR
      (e.kind = 'cloudflare' AND json_extract(st.value,'$.cloudflare_usage_rule.publicNotice') = 1) OR
      (e.kind = 'traffic_pool_gap' AND COALESCE(json_extract(st.value,'$.show_tf'),'true')='true' AND ${publishedTrafficPool('e.server_id')}) OR
      (e.kind NOT IN ('cloudflare','traffic_pool_gap') AND NOT (${renewalKind}) AND s.is_hidden = '0' AND trim(s.name) != ''))
      AND json_extract(st.value,'$.public_notice_enabled') = 'true'
      AND (e.expires_on IS NULL OR COALESCE(json_extract(st.value,'$.show_expire'),'true') = 'true')
      AND (e.kind != 'expiry_online' OR COALESCE(json_extract(st.value,'$.notification_delivery.publicAlerts.expiry'),'') != '')`;
const LIVE_EVENTS = `FROM fable_notice_events e LEFT JOIN servers s ON s.id = e.server_id
    LEFT JOIN settings st ON st.key = 'site_options' WHERE e.is_deleted = 0`;

export async function listNoticeEvents(db, view, page = 0) {
  await ensureEventLog(db);
  const admin = view === 'management' || view === 'archive';
  const visible = visibleEvent(view === 'signed-in');
  const {results} = await db.prepare(`SELECT e.*, CASE WHEN e.kind = 'cloudflare' THEN 'Cloudflare' WHEN e.kind = 'traffic_pool_gap' THEN 'Traffic pool' ELSE COALESCE(s.name,e.server_id) END AS name,
      COALESCE(json_extract(st.value,'$.show_price'),'true') = 'true' AS show_price
    ${LIVE_EVENTS} ${admin ? (view === 'archive' ? 'AND e.is_archived = 1' : 'AND e.is_archived = 0') : 'AND ' + visible}
    ORDER BY e.is_pinned DESC, e.occurred_at DESC, CASE WHEN e.phase = 'recovery' THEN 0 ELSE 1 END, e.id DESC
    LIMIT ? OFFSET ?`).bind(LIMIT+1,page*LIMIT).all();
  const unread = !admin && page === 0 ? await db.prepare(`SELECT count(*) AS n ${LIVE_EVENTS} AND e.is_read = 0 AND ${visible}`).first('n') : undefined;
  return {unread, events:results.slice(0,LIMIT).map(r => ({
    id:r.id, name:r.name, kind:r.kind, phase:r.phase, started_at:r.occurred_at, read:!!r.is_read, pinned:!!r.is_pinned,
    ...detailView(r),
    ...(r.kind === 'cloudflare' && Number.isFinite(r.usage_percent) ? {usage_percent:r.usage_percent} : {}),
    ...(r.kind.startsWith('renewal_') ? Object.fromEntries(['renewal_from_date','renewal_from_ms','renewal_from_timezone',
      'renewal_to_date','renewal_to_ms','renewal_to_timezone'].filter(k=>r[k] != null).map(k=>[k,r[k]])) : {}),
    ...(r.metric ? {metric:r.metric} : {}), ...(r.expires_on ? {expires_on:r.expires_on,...billingView(r),
      ...(r.expire_at_ms !== null && r.expire_timezone ? {expire_at_ms:r.expire_at_ms,expire_timezone:r.expire_timezone} : {})} : {}),
    ...(admin ? {hidden:!!r.is_hidden, archived:!!r.is_archived} : {})
  })),more:results.length > LIMIT};
}

// Legacy themes consume a separate feed. Apply the same archive state there
// without changing the read or hide flags of either source.
export async function archivedLegacyNoticeIds(db, ids) {
  if (!ids.length) return new Set();
  await ensureEventLog(db);
  const { results } = await db.prepare(`SELECT legacy.value AS id FROM json_each(?) legacy
    JOIN fable_notice_events e ON e.id=legacy.value OR e.id=legacy.value || ':date'
    WHERE (e.kind='expiry' AND e.expire_at_ms IS NULL
      AND (e.is_archived=1 OR e.is_deleted=1 OR e.is_hidden=1))
      OR (e.kind!='expiry' AND e.id=legacy.value AND e.is_archived=1)`).bind(JSON.stringify(ids)).all();
  return new Set(results.map(row => row.id));
}

export async function updateNoticeEvent(db, id, data, now = Date.now()) {
  if (typeof id !== 'string' || id.length > 310) return false;
  const fields = {read:'is_read',hidden:'is_hidden',pinned:'is_pinned',archived:'is_archived',deleted:'is_deleted'};
  const keys = Object.keys(fields).filter(key => Object.hasOwn(data,key));
  if (keys.length !== 1 || typeof data[keys[0]] !== 'boolean' || (keys[0] === 'deleted' && data.deleted !== true)) return false;
  await ensureEventLog(db);
  const key = keys[0];
  const stamp = key === 'read' ? ', read_at = CASE WHEN ? = 1 THEN COALESCE(read_at, ?) END' : '';
  const keepOccurrence = key === 'archived' || key === 'hidden' ?
    ", manual_renewal_archive_id=CASE WHEN manual_renewal_archive_id IS NOT NULL THEN '' END" : '';
  const {meta} = await db.prepare(`UPDATE fable_notice_events SET ${fields[key]} = ?${stamp}${keepOccurrence} WHERE id = ? AND is_deleted = 0`)
    .bind(+data[key],...(key === 'read' ? [+data.read,now] : []),id).run();
  return meta.changes > 0;
}

const batchEdits = Object.freeze({
  read: 'is_read=1, read_at=COALESCE(read_at,?)',
  unread: 'is_read=0, read_at=NULL',
  archive: "is_archived=1, manual_renewal_archive_id=CASE WHEN manual_renewal_archive_id IS NOT NULL THEN '' END",
  restore: "is_archived=0, manual_renewal_archive_id=CASE WHEN manual_renewal_archive_id IS NOT NULL THEN '' END",
  delete: 'is_deleted=1',
});
export async function batchUpdateNoticeEvents(db, ids, operation, archive, now = Date.now()) {
  if (typeof archive !== 'boolean' || !Object.hasOwn(batchEdits,operation) ||
      (operation === 'archive' && archive) || (operation === 'restore' && !archive) ||
      !Array.isArray(ids) || !ids.length || ids.length > LIMIT ||
      ids.some(id => typeof id !== 'string' || !id.length || id.length > 310) ||
      new Set(ids).size !== ids.length) return null;
  await ensureEventLog(db);
  const timestamps=operation==='read'?[now]:[];
  const {meta}=await db.prepare(`UPDATE fable_notice_events SET ${batchEdits[operation]}
    WHERE is_deleted=0 AND is_archived=? AND id IN (SELECT value FROM json_each(?))`)
    .bind(...timestamps,+archive,JSON.stringify(ids)).run();
  return meta.changes;
}

// The dashboard disclosure can change only the read bit of a currently public event.
export async function readVisibleNoticeEvent(db, id, administrator = false, now = Date.now()) {
  if (typeof id !== 'string' || !id.length || id.length > 310) return null;
  await ensureEventLog(db);
  const visible = visibleEvent(administrator);
  const [update, total] = await db.batch([
    db.prepare(`UPDATE fable_notice_events SET is_read = 1, read_at = COALESCE(read_at, ?) WHERE id = ? AND id IN
      (SELECT e.id ${LIVE_EVENTS} AND e.id = ? AND ${visible})`).bind(now,id,id),
    db.prepare(`SELECT count(*) AS n ${LIVE_EVENTS} AND e.is_read = 0 AND ${visible}`)
  ]);
  return update.meta.changes > 0 ? Number(total.results[0]?.n ?? 0) : null;
}
