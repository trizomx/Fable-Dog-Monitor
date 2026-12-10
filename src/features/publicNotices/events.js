import { getExpireReminderDays, normalizeNotificationTimezone } from '../../utils/settings.js';
import { normalizeCurrency, normalizeOptionalBillingCycle } from '../../utils/serverBilling.js';

const ready = new WeakMap();
const LIMIT = 100;
const DAY = 86400000;

export function ensureEventLog(db) {
  if (!ready.has(db)) ready.set(db, db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS fable_notice_events (
      id TEXT PRIMARY KEY NOT NULL, server_id TEXT NOT NULL, kind TEXT NOT NULL,
      phase TEXT NOT NULL, occurred_at INTEGER NOT NULL, metric TEXT, expires_on TEXT,
      is_read INTEGER NOT NULL DEFAULT 0, is_hidden INTEGER NOT NULL DEFAULT 0,
      is_pinned INTEGER NOT NULL DEFAULT 0, is_deleted INTEGER NOT NULL DEFAULT 0,
      price TEXT, currency TEXT, billing_cycle TEXT
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_fable_notice_events_order ON fable_notice_events(is_deleted,is_pinned DESC,occurred_at DESC,id DESC)')
  ]).catch(error => { ready.delete(db); throw error; }));
  return ready.get(db);
}

// An episode is still tracked separately, even if someone reads or deletes either event.
export function appendTransition(db, observations, phase, now) {
  const match = observations === null ? '' : `AND (a.scope,a.server_id) IN (
    SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))`;
  return db.prepare(`INSERT INTO fable_notice_events
    (id,server_id,kind,phase,occurred_at,metric,is_read,is_hidden)
    SELECT (CASE WHEN ? = 'recovery' THEN 'recovery:' ELSE 'alert:' END) || a.id, s.id,
      CASE WHEN p.key LIKE 'resource:%' THEN 'resource' ELSE p.key END,
      ?, CASE WHEN ? = 'recovery' THEN ? ELSE a.started_at END, json_extract(rule.value,'$.metric'),
      CASE WHEN ? = 'recovery' THEN 0 ELSE a.is_read END,
      CASE WHEN ? = 'recovery' THEN 0 ELSE a.is_hidden END
    FROM fable_active_notices a
    JOIN servers s ON s.id = a.server_id
    JOIN settings st ON st.key = 'site_options'
    JOIN json_each(st.value,'$.notification_delivery.publicAlerts') p ON p.value = a.scope
    LEFT JOIN json_each(st.value,'$.resource_alert_rules') rule ON p.key = ('resource:' || json_extract(rule.value,'$.id'))
    WHERE s.is_hidden = '0' AND length(trim(s.name)) > 0
      ${match}
    ON CONFLICT(id) DO NOTHING`).bind(phase,phase,phase,now,phase,phase,...(observations === null ? [] : [JSON.stringify(observations)]));
}

function serial(now, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit'
  }).formatToParts(now).map(p => [p.type,p.value]));
  return Date.parse(`${parts.year}-${parts.month}-${parts.day}`);
}
const date = serial => new Date(serial).toISOString().slice(0,10);

export async function collectDateNotices(db, settings, now = Date.now()) {
  if (settings.public_notice_enabled !== 'true' || settings.show_expire !== 'true') return;
  const expiry = getExpireReminderDays(settings.expire_reminder);
  const billing = getExpireReminderDays(settings.billing_notice_days);
  const scope = settings.notification_delivery?.publicAlerts?.expiry;
  if (!billing && (!expiry || !scope)) return;
  await ensureEventLog(db);
  // Preserve existing per-expiry moderation, but do not depend on opportunistic state cleanup afterward.
  await db.prepare(`CREATE TABLE IF NOT EXISTS fable_notice_state (
    server_id TEXT NOT NULL, expires_on TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0,
    is_hidden INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(server_id,expires_on))`).run();
  const today = serial(now, normalizeNotificationTimezone(settings.expire_notification_timezone || settings.notification_timezone));
  const plan = [];
  if (expiry && scope) plan.push(['expiry', expiry, scope]);
  if (billing) plan.push(['billing', billing, String(billing)]);
  for (const [kind, days, current] of plan) {
    await db.prepare(`INSERT INTO fable_notice_events
      (id,server_id,kind,phase,occurred_at,expires_on,is_read,is_hidden,price,currency,billing_cycle)
      SELECT ? || ':' || s.id || ':' || s.expire_date, s.id, ?, 'notice', ?, s.expire_date,
        COALESCE(old.is_read,0), COALESCE(old.is_hidden,0), s.price, s.currency, s.billing_cycle
      FROM servers s JOIN settings st ON st.key = 'site_options'
      LEFT JOIN fable_notice_state old ON ? = 'expiry' AND old.server_id = s.id AND old.expires_on = s.expire_date
      WHERE s.is_hidden = '0' AND length(trim(s.name)) > 0 AND date(s.expire_date,'+0 days') = s.expire_date
        AND s.expire_date >= ? AND s.expire_date <= ?
        AND json_extract(st.value,'$.public_notice_enabled') = 'true'
        AND COALESCE(json_extract(st.value,'$.show_expire'),'true') = 'true'
        AND (${kind === 'expiry'
          ? "COALESCE(s.auto_renewal,'0') NOT IN ('1','true') AND json_extract(st.value,'$.notification_delivery.publicAlerts.expiry') = ? AND CAST(json_extract(st.value,'$.expire_reminder') AS TEXT) = ?"
          : "CAST(json_extract(st.value,'$.billing_notice_days') AS TEXT) = ?"})
      ON CONFLICT(id) DO NOTHING`).bind(kind,kind,now,kind,date(today + (kind === 'expiry' ? DAY : 0)),date(today+days*DAY),current,...(kind === 'expiry' ? [String(days)] : [])).run();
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

export async function listNoticeEvents(db, view, page = 0) {
  await ensureEventLog(db);
  const admin = view === 'management';
  const visible = `e.is_hidden = 0 AND s.is_hidden = '0' AND trim(s.name) != ''
      AND json_extract(st.value,'$.public_notice_enabled') = 'true'
      AND (e.expires_on IS NULL OR COALESCE(json_extract(st.value,'$.show_expire'),'true') = 'true')`;
  const source = `FROM fable_notice_events e LEFT JOIN servers s ON s.id = e.server_id
    LEFT JOIN settings st ON st.key = 'site_options' WHERE e.is_deleted = 0`;
  const {results} = await db.prepare(`SELECT e.*, COALESCE(s.name,e.server_id) AS name,
      COALESCE(json_extract(st.value,'$.show_price'),'true') = 'true' AS show_price
    ${source} ${admin ? '' : 'AND ' + visible}
    ORDER BY e.is_pinned DESC, e.occurred_at DESC, CASE WHEN e.phase = 'recovery' THEN 0 ELSE 1 END, e.id DESC
    LIMIT ? OFFSET ?`).bind(LIMIT+1,page*LIMIT).all();
  const unread = !admin && page === 0 ? await db.prepare(`SELECT count(*) AS n ${source} AND e.is_read = 0 AND ${visible}`).first('n') : undefined;
  return {unread, events:results.slice(0,LIMIT).map(r => ({
    id:r.id, name:r.name, kind:r.kind, phase:r.phase, started_at:r.occurred_at, read:!!r.is_read, pinned:!!r.is_pinned,
    ...(r.metric ? {metric:r.metric} : {}), ...(r.expires_on ? {expires_on:r.expires_on,...billingView(r)} : {}),
    ...(admin ? {hidden:!!r.is_hidden} : {})
  })),more:results.length > LIMIT};
}

export async function updateNoticeEvent(db, id, data) {
  if (typeof id !== 'string' || id.length > 160) return false;
  const fields = {read:'is_read',hidden:'is_hidden',pinned:'is_pinned',deleted:'is_deleted'};
  const keys = Object.keys(fields).filter(key => Object.hasOwn(data,key));
  if (keys.length !== 1 || typeof data[keys[0]] !== 'boolean' || (keys[0] === 'deleted' && data.deleted !== true)) return false;
  await ensureEventLog(db);
  const {meta} = await db.prepare(`UPDATE fable_notice_events SET ${fields[keys[0]]} = ? WHERE id = ? AND is_deleted = 0`).bind(+data[keys[0]],id).run();
  return meta.changes > 0;
}
