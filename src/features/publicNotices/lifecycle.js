import { deletableDateNotices, longOfflineSql, offlineRetiredDateDetail, staleDateNoticeCutoff } from './staleDateNotices.js';
import { ensureEventLog, timedCleanupEvents } from './events.js';

const DAY = 86_400_000;
const retentionMs = `COALESCE((SELECT CASE
  WHEN json_type(value,'$.public_notice_retention_hours')='integer'
    AND json_extract(value,'$.public_notice_retention_hours') BETWEEN 1 AND 8760
  THEN json_extract(value,'$.public_notice_retention_hours') END
  FROM settings WHERE key='site_options'),24) * 3600000`;
const policy = `EXISTS (SELECT 1 FROM settings WHERE key='site_options'
  AND json_extract(value,'$.public_notice_enabled')='true'
  AND json_extract(value,'$.public_notice_auto_cleanup')='true')`;
const cfPolicy = `EXISTS (SELECT 1 FROM settings WHERE key='site_options'
  AND json_extract(value,'$.cloudflare_usage_rule.publicNotice')=1)`;

export function retireRecoveredOffline(db, observations) {
  return db.prepare(`UPDATE fable_notice_events SET is_deleted=1
    WHERE kind='offline' AND phase='notice' AND is_archived=0 AND is_deleted=0 AND ${policy}
      AND id IN (SELECT 'alert:' || a.id FROM fable_active_notices a JOIN json_each(?) o
        ON a.scope=json_extract(o.value,'$[0]') AND a.server_id=json_extract(o.value,'$[1]')
        JOIN fable_notice_events r ON r.id='recovery:' || a.id AND r.kind='offline')`).bind(JSON.stringify(observations));
}

export async function maintainPublicNoticeLifecycle(db, settings, now = Date.now()) {
  if (settings.public_notice_enabled !== 'true' || settings.public_notice_auto_cleanup !== 'true') return;
  await ensureEventLog(db);
  const boundary = Math.floor(now / DAY) * DAY;
  const prior = 'cloudflare:' + new Date(boundary - DAY).toISOString().slice(0,10);
  const reset = 'cloudflare-reset:' + new Date(boundary).toISOString().slice(0,10);
  await db.batch([
    // The UTC boundary is independent of Analytics availability and display time zone.
    db.prepare(`INSERT INTO fable_notice_events (id,server_id,kind,phase,occurred_at,is_hidden)
      SELECT ?,'Cloudflare','cloudflare','recovery',?,e.is_hidden FROM fable_notice_events e
      WHERE e.id=? AND e.kind='cloudflare' AND e.phase='notice' AND e.is_deleted=0 AND e.is_archived=0
        AND ${policy} AND ${cfPolicy} ON CONFLICT(id) DO NOTHING`).bind(reset,boundary,prior),
    db.prepare(`UPDATE fable_notice_events SET is_deleted=1 WHERE id=? AND is_deleted=0 AND is_archived=0
      AND ${policy} AND ${cfPolicy} AND EXISTS (SELECT 1 FROM fable_notice_events WHERE id=?)`).bind(prior,reset),
    // Match the existing delete semantics: tombstones prevent scheduled writes resurrecting a notice.
    db.prepare(`UPDATE fable_notice_events SET is_deleted=1 WHERE is_deleted=0 AND is_archived=0 AND is_pinned=0
      AND ${timedCleanupEvents} AND is_read=1
      AND read_at IS NOT NULL AND read_at <= ? - ${retentionMs} AND ${policy}`).bind(now)
  ]);
}

export async function retireLongOfflineDateNotices(db, now = Date.now()) {
  await ensureEventLog(db);
  // Only inspect nodes with live date notices, once per node. A reconnected
  // node's new live report is read in the same statement as the deletion.
  const {meta} = await db.prepare(`WITH candidates AS MATERIALIZED (
    SELECT DISTINCT server_id FROM fable_notice_events INDEXED BY idx_fable_open_date_notices WHERE ${deletableDateNotices}
  ), stale AS MATERIALIZED (
    SELECT s.id FROM candidates c JOIN servers s ON s.id=c.server_id WHERE ${longOfflineSql('s')}
  )
  UPDATE fable_notice_events INDEXED BY idx_fable_open_date_notices SET is_deleted=1,detail=? WHERE ${deletableDateNotices}
    AND server_id IN (SELECT id FROM stale)`).bind(staleDateNoticeCutoff(now),offlineRetiredDateDetail).run();
  return Number(meta?.changes || 0);
}
