import { longOfflineSql, staleDateNoticeCutoff } from './staleDateNotices.js';
import { NO_AUTO_RENEWAL } from '../renewal/store.js';
import { setActiveAlertState } from './alerts.js';
import { getExpireReminderDays, normalizeNotificationTimezone } from '../../utils/settings.js';
import { normalizeCurrency, normalizeOptionalBillingCycle } from '../../utils/serverBilling.js';

const DAY = 86400000;
const NOTICE_LIMIT = 100;
const STATE_LIMIT = 500;
const noticeSchema = new WeakMap();
const noticeIdPattern = /^expiry:([a-z0-9_-]{1,128}):(\d{4}-\d{2}-\d{2})$/i;

function expiryNoticeRange(settings, now) {
  const scope = settings.notification_delivery?.publicAlerts?.expiry;
  const days = getExpireReminderDays(settings.expire_reminder);
  if (!scope || days <= 0) return null;

  const zone = normalizeNotificationTimezone(settings.expire_notification_timezone || settings.notification_timezone);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now).map(p => [p.type, p.value]));
  const start = `${parts.year}-${parts.month}-${parts.day}`;
  const end = new Date(Date.parse(start) + DAY * days).toISOString().slice(0, 10);
  return [start, end, staleDateNoticeCutoff(now), scope, String(days)];
}

function ensureNoticeState(db) {
  if (!noticeSchema.has(db)) {
    noticeSchema.set(db, db.prepare(`
      CREATE TABLE IF NOT EXISTS fable_notice_state (
        server_id TEXT NOT NULL,
        expires_on TEXT NOT NULL,
        is_read INTEGER NOT NULL DEFAULT 0,
        is_hidden INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (server_id, expires_on)
      )
    `).run().catch(error => {
      noticeSchema.delete(db);
      throw error;
    }));
  }
  return noticeSchema.get(db);
}

// Both views operate on the same bounded inventory. Suppression can't cause
// unmanageable rows outside the admin list to appear in the visitor feed.
const upcoming = `
  SELECT id, name, expire_date, price, currency, billing_cycle FROM servers s
  WHERE is_hidden = '0' AND length(trim(name)) > 0
    AND expire_at_ms IS NULL AND expire_date > ? AND expire_date <= ? AND NOT ${longOfflineSql('s')}
    AND ${NO_AUTO_RENEWAL}
    AND date(expire_date, '+0 days') = expire_date
    AND EXISTS (SELECT 1 FROM settings WHERE key = 'site_options'
      AND json_extract(value, '$.notification_delivery.publicAlerts.expiry') = ?
      AND CAST(json_extract(value, '$.expire_reminder') AS TEXT) = ?)
  ORDER BY expire_date, id LIMIT ${NOTICE_LIMIT}
`;

const billingProjection = `, s.price, s.currency, s.billing_cycle,
  EXISTS (SELECT 1 FROM settings WHERE key = 'site_options'
    AND COALESCE(json_extract(value, '$.show_price'), 'true') = 'true') AS show_price`;

function noticeBilling(row) {
  if (row.show_price !== 1) return {};
  // Prices are normalized on write; the -1 sentinel is the application's explicit "free" value.
  const raw = String(row.price ?? '').trim();
  const amount = /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : NaN;
  const price = amount === -1 ? 0 : Number.isFinite(amount) && amount >= 0 ? amount : undefined;
  const currency = price !== undefined ? normalizeCurrency(row.currency) : '';
  const cycle = normalizeOptionalBillingCycle(row.billing_cycle);
  return {
    ...(price !== undefined ? { price } : {}),
    ...(currency ? { currency } : {}),
    ...(cycle ? { billing_cycle: cycle } : {})
  };
}

export async function listNoticeItems(db, settings, view = 'visitor', now = Date.now()) {
  // The authenticated front page may know its read state, but its display
  // scope is identical to the visitor feed, not the management inventory.
  const range = expiryNoticeRange(settings, now);
  if (!range) return [];

  const management = view === 'management';
  const includeRead = management || view === 'signed-in';
  await ensureNoticeState(db);
  const { results } = await db.prepare(`
    SELECT s.id, s.name, s.expire_date${includeRead ? ', state.is_read' : ''}${management ? ', state.is_hidden' : ''}
      ${settings.show_price === 'true' ? billingProjection : ''}
    FROM (${upcoming}) AS s
    LEFT JOIN fable_notice_state AS state ON state.server_id = s.id AND state.expires_on = s.expire_date
    ${management ? '' : 'WHERE COALESCE(state.is_hidden, 0) = 0'}
    ORDER BY s.expire_date, s.id
  `).bind(...range).all();
  return results.map(s => ({
    id: `expiry:${s.id}:${s.expire_date}`,
    name: s.name,
    expires_on: s.expire_date,
    ...noticeBilling(s),
    ...(includeRead ? { read: s.is_read === 1 } : {}),
    ...(management ? { hidden: s.is_hidden === 1 } : {})
  }));
}

export function parseNoticeStateUpdate(data) {
  const id = typeof data.id === 'string' && data.id.match(noticeIdPattern);
  const alert = typeof data.id === 'string' && /^alert:([a-f0-9]{32})$/.exec(data.id);
  if (!id && !alert) return null;
  const { read, hidden } = data;
  if ((read === undefined) === (hidden === undefined) ||
      (read !== undefined && typeof read !== 'boolean') ||
      (hidden !== undefined && typeof hidden !== 'boolean')) return null;
  return { ...(alert ? {alertId:alert[1]} : {serverId:id[1],expiresOn:id[2]}), read: read === undefined ? null : +read, hidden: hidden === undefined ? null : +hidden };
}

export async function setNoticeState(db, settings, update, now = Date.now()) {
  if (update.alertId) return setActiveAlertState(db, settings, update);
  const range = expiryNoticeRange(settings, now);
  if (!range) return false;

  await ensureNoticeState(db);
  const [start] = range;
  const { serverId, expiresOn, read, hidden } = update;
  const [, result] = await db.batch([
    db.prepare(`
      DELETE FROM fable_notice_state
      WHERE expires_on < ? OR NOT EXISTS (
        SELECT 1 FROM servers
        WHERE servers.id = fable_notice_state.server_id AND servers.expire_date = fable_notice_state.expires_on
      )
    `).bind(start),
    db.prepare(`
      INSERT INTO fable_notice_state (server_id, expires_on, is_read, is_hidden)
      SELECT id, expire_date, COALESCE(?, 0), COALESCE(?, 0)
      FROM (${upcoming}) AS s WHERE s.id = ? AND s.expire_date = ? AND (
        EXISTS (SELECT 1 FROM fable_notice_state WHERE server_id = s.id AND expires_on = s.expire_date)
        OR (SELECT count(*) FROM fable_notice_state) < ${STATE_LIMIT}
      )
      ON CONFLICT (server_id, expires_on) DO UPDATE SET
        is_read = COALESCE(?, fable_notice_state.is_read),
        is_hidden = COALESCE(?, fable_notice_state.is_hidden)
    `).bind(read, hidden, ...range, serverId, expiresOn, read, hidden),
    db.prepare('DELETE FROM fable_notice_state WHERE server_id = ? AND expires_on = ? AND is_read = 0 AND is_hidden = 0').bind(serverId, expiresOn)
  ]);
  return result.meta.changes > 0;
}
