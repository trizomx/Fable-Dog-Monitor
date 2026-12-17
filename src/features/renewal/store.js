import { ensureEventLog } from '../publicNotices/events.js';
import { autoRenewalStatements } from '../publicNotices/renewal.js';
import { isExpiryTrafficMode, expiryTrafficBoundary } from '../trafficExpiry/follow.js';
import { clearServersListCache } from '../../utils/cache.js';
import { nextRenewal, parseRenewalSchedule } from './schedule.js';
import { loadSiteSettings, saveSiteOptions } from '../../utils/settings.js';

// Read-side compatibility for both the event ledger and the old date-only feed.
export const NO_AUTO_RENEWAL = `(CASE WHEN s.renewal_schedule IS NULL THEN COALESCE(s.auto_renewal,'0') NOT IN ('1','true')
  WHEN json_valid(s.renewal_schedule) THEN json_extract(s.renewal_schedule,'$.mode') = 'manual' ELSE 0 END)`;

export async function optIntoRenewalScan(db, raw) {
  const rule = raw && parseRenewalSchedule(raw);
  if (!rule || rule.mode === 'manual') return;
  const settings = await loadSiteSettings(db);
  if (settings.renewal_schedule_enabled !== 'true') {
    // Set before saving an opted-in node. A failed edit can only leave a cheap
    // empty scan, never an active renewal without its scanner.
    await saveSiteOptions(db,{renewal_schedule_enabled:'true'});
  }
}

export async function advanceDueRenewals(db, now = Date.now()) {
  // The date prefilter includes UTC+14. nextRenewal enforces the provider's actual local date.
  const dateHorizon = new Date(now+14*3600000).toISOString().slice(0,10);
  let results;
  try {
    ({results} = await db.prepare(`SELECT * FROM servers
    WHERE renewal_schedule IS NOT NULL AND CASE WHEN json_valid(renewal_schedule)
      THEN json_extract(renewal_schedule,'$.mode') IN ('days','months') ELSE 0 END AND ((expire_at_ms IS NOT NULL AND expire_at_ms <= ?) OR
      (expire_at_ms IS NULL AND expire_date != '' AND expire_date <= ?))`).bind(now,dateHorizon).all());
  } catch (error) {
    // A pre-migration database cannot have opted-in rules. Do not run DDL in
    // the minute job; the normal database/admin upgrade adds the columns.
    if (/no such column: (?:[^. ]+\.)?(?:renewal_schedule|expire_at_ms)/i.test(String(error?.message))) return 0;
    throw error;
  }
  const changes = [];
  for (const row of results) {
    const follow = isExpiryTrafficMode(row);
    const due = follow ? expiryTrafficBoundary(row) : null;
    if (follow && (!due || due > now)) continue;
    const next = nextRenewal(row,row.renewal_schedule,now);
    if (!next) continue;
    let update;
    if (follow) {
      update=db.prepare(`UPDATE servers SET expire_date=?,expire_at_ms=?,traffic_expiry_due_ms=MAX(COALESCE(traffic_expiry_due_ms,0),?)
        WHERE id=? AND expire_date IS ? AND expire_at_ms IS ? AND expire_timezone IS ? AND renewal_schedule IS ?
        AND traffic_reset_recurrence='expiry' AND traffic_expiry_revision IS ?`)
        .bind(next.expire_date,next.expire_at_ms,due,row.id,row.expire_date,row.expire_at_ms,row.expire_timezone,row.renewal_schedule,row.traffic_expiry_revision);
    } else if (Object.hasOwn(row,'traffic_reset_recurrence')) {
      update=db.prepare(`UPDATE servers SET expire_date=?,expire_at_ms=?
        WHERE id=? AND expire_date IS ? AND expire_at_ms IS ? AND expire_timezone IS ? AND renewal_schedule IS ? AND traffic_reset_recurrence IS ?`)
        .bind(next.expire_date,next.expire_at_ms,row.id,row.expire_date,row.expire_at_ms,row.expire_timezone,row.renewal_schedule,row.traffic_reset_recurrence);
    } else {
      update=db.prepare(`UPDATE servers SET expire_date=?,expire_at_ms=?
        WHERE id=? AND expire_date IS ? AND expire_at_ms IS ? AND expire_timezone IS ? AND renewal_schedule IS ?`)
        .bind(next.expire_date,next.expire_at_ms,row.id,row.expire_date,row.expire_at_ms,row.expire_timezone,row.renewal_schedule);
    }
    changes.push(autoRenewalStatements(db,update,row.id,now,row,{...row,...next}));
  }
  if (!changes.length) return 0;
  await ensureEventLog(db);
  const stepsPerRenewal=changes[0].length;
  let count = 0;
  try {
    for (let i=0;i<changes.length;i+=20) {
      const results = await db.batch(changes.slice(i,i+20).flat());
      count += results.reduce((n,r,j)=>n+(j%stepsPerRenewal===0 ? Number(r.meta?.changes || 0) : 0),0);
    }
    return count;
  } finally {
    if (count > 0) clearServersListCache();
  }
}
