import { longOfflineSql, offlineRetiredDateDetail, retiredDateNotices, staleDateNoticeCutoff } from './staleDateNotices.js';
import { shiftExpiryDays } from '../../shared/expiry-schedule.js';
import { DEFAULT_NOTIFICATION_TIMEZONE, getExpireReminderDays, normalizeNotificationTimezone } from '../../utils/settings.js';
import { NO_AUTO_RENEWAL } from '../renewal/store.js';

const kinds = ['expiry', 'billing'];
const DAY = 86400000;

export const dateNoticeZoneSql = alias => `COALESCE(
  NULLIF(TRIM(CAST(json_extract(${alias}.value,'$.expire_notification_timezone') AS TEXT)),''),
  NULLIF(TRIM(CAST(json_extract(${alias}.value,'$.notification_timezone') AS TEXT)),''),
  '${DEFAULT_NOTIFICATION_TIMEZONE}')`;

export function dateNoticeSerial(now, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit'
  }).formatToParts(now).map(p => [p.type,p.value]));
  return Date.parse(`${parts.year}-${parts.month}-${parts.day}`);
}

// Keep legacy keys unless an earlier occurrence has been made immutable
// by manual renewal or the long-offline cleanup. The system cleanup identifies
// a precise deadline by its epoch across display zone/date corrections.
export function dateNoticeIdSql(kind) {
  const base = `('${kind}' || ':' || s.id || ':' || s.expire_date)`;
  return `COALESCE(
    CASE WHEN s.expire_at_ms IS NOT NULL THEN (
      SELECT id FROM fable_notice_events INDEXED BY idx_fable_retired_date_occurrence
      WHERE ${retiredDateNotices} AND server_id=s.id AND kind='${kind}' AND expire_at_ms=s.expire_at_ms
      LIMIT 1
    ) END,
    CASE WHEN EXISTS (SELECT 1 FROM fable_notice_events previous
      WHERE previous.id=${base} AND (
        (previous.detail='${offlineRetiredDateDetail}' AND previous.is_deleted=1 AND previous.expire_at_ms IS NOT s.expire_at_ms)
        OR (previous.detail IS NOT '${offlineRetiredDateDetail}' AND previous.manual_renewal_archive_id IS NOT NULL
          AND (previous.expire_at_ms IS NOT s.expire_at_ms OR
            (s.expire_at_ms IS NOT NULL AND previous.expire_timezone IS NOT s.expire_timezone)))))
      THEN ${base} || CASE WHEN s.expire_at_ms IS NULL THEN ':date'
        ELSE ':' || s.expire_at_ms || ':' || s.expire_timezone END
      ELSE ${base} END)`;
}

function occurrenceIds(id, occurrence) {
  const suffix = occurrence.expire_at_ms == null ? ':date' : `:${occurrence.expire_at_ms}:${occurrence.expire_timezone}`;
  return kinds.flatMap(kind => {
    const key = `${kind}:${id}:${occurrence.expire_date}`;
    return [key, key + suffix];
  });
}

const sameOccurrence = `server_id=? AND kind IN ('billing','expiry') AND phase='notice'
  AND expires_on=? AND expire_at_ms IS ? AND (expire_at_ms IS NULL OR expire_timezone IS ?)`;
const occurrenceParams = (id, o) => [id,o.expire_date ?? null,o.expire_at_ms ?? null,o.expire_timezone ?? null];

function eligibleWindows(id, restored, settings, now) {
  const scope = settings.notification_delivery?.publicAlerts?.expiry || '';
  const expiryDays = scope ? getExpireReminderDays(settings.expire_reminder) : 0;
  const overrides = settings.billing_notice_overrides || {};
  const billingDays = getExpireReminderDays(Object.hasOwn(overrides,id) ? overrides[id] : settings.billing_notice_days);
  if (restored.expire_at_ms != null) {
    const ms = restored.expire_at_ms;
    const due = days => days > 0 && (shiftExpiryDays(ms,restored.expire_timezone,-days) ?? Infinity) <= now;
    return [ms > now && due(expiryDays) ? expiryDays : 0,
      ms >= now && due(billingDays) ? billingDays : 0, scope];
  }
  const today = dateNoticeSerial(now,normalizeNotificationTimezone(settings.expire_notification_timezone || settings.notification_timezone));
  const date = Date.parse(restored.expire_date);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0,10)!==restored.expire_date) return [0,0,scope];
  const days = (date - today) / DAY;
  return [days > 0 && days <= expiryDays ? expiryDays : 0,
    days >= 0 && days <= billingDays ? billingDays : 0, scope];
}

// Must immediately follow the audit insert in the same atomic D1 batch. A
// losing CAS emits no audit row; changes()=0 then forbids either transition.
export function linkManualDateNotices(db,id,before,after,actionId,undo,now,settings) {
  const [expiryDays,billingDays,scope] = eligibleWindows(id,after,settings,now);
  const zone=normalizeNotificationTimezone(settings.expire_notification_timezone || settings.notification_timezone);
  return db.prepare(`WITH linked AS (
    SELECT id,1 AS archive FROM fable_notice_events
    WHERE id IN (?,?,?,?) AND ${sameOccurrence}
      AND (manual_renewal_archive_id IS NULL OR (is_archived=0 AND is_deleted=0 AND is_hidden=0))
    UNION ALL
    SELECT e.id,0 AS archive FROM fable_notice_events e
    WHERE e.id IN (?,?,?,?) AND ${sameOccurrence} AND e.is_archived=1
      AND e.is_hidden=0 AND e.is_deleted=0 AND e.manual_renewal_archive_id<>'' AND (?=0 OR e.manual_renewal_archive_id=?)
      AND EXISTS (
        SELECT 1 FROM servers s JOIN settings st ON st.key='site_options'
        WHERE s.id=e.server_id AND s.is_hidden='0' AND trim(s.name) != '' AND NOT ${longOfflineSql('s')}
          AND json_extract(st.value,'$.public_notice_enabled')='true'
          AND COALESCE(json_extract(st.value,'$.show_expire'),'true')='true'
          AND (e.expire_at_ms IS NOT NULL OR ${dateNoticeZoneSql('st')}=?)
          AND ((e.kind='expiry' AND ?>0 AND ${NO_AUTO_RENEWAL}
            AND json_extract(st.value,'$.notification_delivery.publicAlerts.expiry')=?
            AND CAST(json_extract(st.value,'$.expire_reminder') AS INTEGER)=?)
            OR (e.kind='billing' AND ?>0 AND COALESCE(
              (SELECT value FROM json_each(st.value,'$.billing_notice_overrides') WHERE key=s.id AND type='integer'),
              CAST(json_extract(st.value,'$.billing_notice_days') AS INTEGER),0)=?))
      )
    )
    UPDATE fable_notice_events AS e SET
      is_archived=CASE WHEN linked.archive=0 THEN 0 WHEN e.is_deleted=1 OR e.is_hidden=1 THEN e.is_archived ELSE 1 END,
      manual_renewal_archive_id=CASE WHEN linked.archive=1 AND e.is_archived=0
        AND e.is_deleted=0 AND e.is_hidden=0 THEN ?
        ELSE COALESCE(CASE WHEN linked.archive=1 THEN e.manual_renewal_archive_id END,'') END
    FROM linked WHERE e.id=linked.id AND changes()>0`).bind(
    ...occurrenceIds(id,before),...occurrenceParams(id,before),
    ...occurrenceIds(id,after),...occurrenceParams(id,after),+undo,actionId,
    staleDateNoticeCutoff(now),zone,expiryDays,scope,expiryDays,billingDays,billingDays,actionId);
}
