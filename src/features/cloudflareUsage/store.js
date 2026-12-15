import { CLOUDFLARE_USAGE_FIELDS, CLOUDFLARE_USAGE_FREE_LIMITS, CLOUDFLARE_USAGE_LABELS, normalizeCloudflareUsageRule } from '../../shared/cloudflare-usage.js';
import { loadSiteSettings } from '../../utils/settings.js';
import { sendNotification } from '../../services/notification.js';
import { ensureEventLog } from '../publicNotices/events.js';
import { fetchCloudflareUsage, getUtcTodayRange } from './analytics.js';

const SLOT_MS = 15 * 60 * 1000;
const enabled = value => value === 'true' || value === true;
const credentials = settings => [String(settings.cloudflare_account_id || '').trim(), String(settings.cloudflare_token || '').trim()];

export function canViewCloudflareUsage(settings, signedIn) {
  return enabled(settings.cloudflare_usage_front_enabled) && credentials(settings).every(Boolean) &&
    (signedIn || (enabled(settings.is_public) && enabled(settings.public_notice_enabled) &&
      enabled(settings.public_notice_guest_enabled) && enabled(settings.cloudflare_usage_guest_enabled)));
}

async function fingerprint(account, token) {
  const input = new TextEncoder().encode(JSON.stringify([account,token]));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',input))].map(x=>x.toString(16).padStart(2,'0')).join('');
}

const schemaCache = new WeakMap();
function ensureUsageTables(db) {
  if (!schemaCache.has(db)) schemaCache.set(db,db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS fable_cf_usage (
      id INTEGER PRIMARY KEY CHECK(id=1), source TEXT NOT NULL, slot INTEGER NOT NULL,
      observed_at INTEGER, utc_day TEXT, usage TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS fable_cf_usage_delivery (
      metric TEXT PRIMARY KEY, utc_day TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS fable_cf_usage_admin (
      source TEXT NOT NULL, utc_day TEXT NOT NULL, observed_at INTEGER NOT NULL, usage TEXT NOT NULL,
      PRIMARY KEY (source, utc_day)
    )`)
  ]).catch(error=>{schemaCache.delete(db);throw error;}));
  return schemaCache.get(db);
}

export async function readCloudflareUsage(db, settings, now = Date.now()) {
  if (!canViewCloudflareUsage(settings,true)) return null;
  const source = await fingerprint(...credentials(settings));
  await ensureUsageTables(db);
  const today = getUtcTodayRange(now).date;
  const row = await db.prepare(`SELECT observed_at,utc_day,usage FROM (
      SELECT observed_at,utc_day,usage FROM fable_cf_usage WHERE id=1 AND source=? AND utc_day=? AND usage IS NOT NULL
      UNION ALL
      SELECT observed_at,utc_day,usage FROM fable_cf_usage_admin WHERE source=? AND utc_day=?
    ) ORDER BY observed_at DESC LIMIT 1`).bind(source,today,source,today).first();
  if (!row) return null;
  const saved = JSON.parse(row.usage);
  const usage = Object.fromEntries(Object.values(CLOUDFLARE_USAGE_FIELDS).map(field=>[field,saved[field]]));
  usage.durableObjectsRequestsEstimated = true;
  return {
    observed_at:row.observed_at, utc_day:row.utc_day, usage,
    limits:normalizeCloudflareUsageRule(settings.cloudflare_usage_rule)?.limits || CLOUDFLARE_USAGE_FREE_LIMITS
  };
}

async function writeAdminUsage(db, source, now, samples) {
  await ensureUsageTables(db);
  const today = getUtcTodayRange(now).date;
  const yesterday = getUtcTodayRange(now - 86400000).date;
  await db.batch([
    ...samples.map(([day, sample]) => db.prepare(`INSERT INTO fable_cf_usage_admin(source,utc_day,observed_at,usage)
      VALUES(?,?,?,?) ON CONFLICT(source,utc_day) DO UPDATE SET
        observed_at=max(excluded.observed_at,fable_cf_usage_admin.observed_at),
        usage=CASE
          WHEN excluded.observed_at >= fable_cf_usage_admin.observed_at
            THEN CASE WHEN json_type(excluded.usage,'$.doDurationBreakdown') IS NULL
                    AND json_type(fable_cf_usage_admin.usage,'$.doDurationBreakdown')='object'
                 THEN json_set(excluded.usage,'$.doDurationBreakdown',
                   json_extract(fable_cf_usage_admin.usage,'$.doDurationBreakdown'))
                 ELSE excluded.usage END
          ELSE json_set(fable_cf_usage_admin.usage,'$.doDurationBreakdown',
            json_extract(excluded.usage,'$.doDurationBreakdown'))
          END
      WHERE excluded.observed_at >= fable_cf_usage_admin.observed_at
        OR coalesce(json_extract(excluded.usage,'$.doDurationBreakdown.observedAt'),0)
           > coalesce(json_extract(fable_cf_usage_admin.usage,'$.doDurationBreakdown.observedAt'),0)`).bind(source,day,now,JSON.stringify(sample))),
    db.prepare('DELETE FROM fable_cf_usage_admin WHERE utc_day < ? OR utc_day > ?').bind(yesterday,today)
  ]);
}

export async function storeManualCloudflareUsage(db, account, token, result, now) {
  const source = await fingerprint(account,token);
  await writeAdminUsage(db, source, now, [
    [getUtcTodayRange(now).date,result.today],
    [getUtcTodayRange(now - 86400000).date,result.yesterday]
  ]);
}

export async function readAdminCloudflareUsage(db, account, token, now = Date.now()) {
  if (!account || !token) return null;
  await ensureUsageTables(db);
  const source = await fingerprint(account,token);
  const today_date = getUtcTodayRange(now).date;
  const yesterday_date = getUtcTodayRange(now - 86400000).date;
  const {results} = await db.prepare('SELECT utc_day,observed_at,usage FROM fable_cf_usage_admin WHERE source=? AND utc_day IN (?,?)')
    .bind(source,today_date,yesterday_date).all();
  const today = results.find(row=>row.utc_day === today_date);
  const yesterday = results.find(row=>row.utc_day === yesterday_date);
  if (!today && !yesterday) return null;
  return {
    observed_at:Math.max(today?.observed_at || 0, yesterday?.observed_at || 0),
    usage:{today:today ? JSON.parse(today.usage) : null,yesterday:yesterday ? JSON.parse(yesterday.usage) : null,today_date,yesterday_date}
  };
}

function publicEvent(db, metric, percent, threshold, utcDay, now) {
  return db.prepare(`INSERT INTO fable_notice_events (id,server_id,kind,phase,occurred_at,metric,usage_percent,detail)
    SELECT ?,'Cloudflare','cloudflare','notice',?,?,?,? FROM settings
    WHERE key='site_options' AND json_extract(value,'$.public_notice_enabled')='true'
      AND json_extract(value,'$.cloudflare_usage_rule.publicNotice')=1
    ON CONFLICT(id) DO UPDATE SET usage_percent=excluded.usage_percent,metric=excluded.metric,occurred_at=excluded.occurred_at,detail=excluded.detail
      WHERE is_deleted=0 AND excluded.occurred_at >= occurred_at`).bind(`cloudflare:${utcDay}`,now,metric,percent,JSON.stringify({threshold}));
}

export async function checkCloudflareUsage(db, settings, now = Date.now(), deps = {}) {
  const [account,token] = credentials(settings);
  if (!account || !token) return false;
  await ensureUsageTables(db);
  const source = await fingerprint(account,token);
  const slot = Math.floor(now/SLOT_MS);
  // Claim a slot before the network call: concurrent invocations share one query,
  // and failures retain the last successful sample rather than displaying zero.
  const claim = await db.prepare(`INSERT INTO fable_cf_usage (id,source,slot) VALUES(1,?,?)
    ON CONFLICT(id) DO UPDATE SET slot=excluded.slot,
      observed_at=CASE WHEN source=excluded.source THEN observed_at END,
      utc_day=CASE WHEN source=excluded.source THEN utc_day END,
      usage=CASE WHEN source=excluded.source THEN usage END,source=excluded.source
    WHERE slot < excluded.slot OR (source != excluded.source AND slot <= excluded.slot)`).bind(source,slot).run();
  if (!claim.meta.changes) return false;
  const range = getUtcTodayRange(now);
  const result = await (deps.fetchUsage || fetchCloudflareUsage)(token, account,range);
  const usage = Object.fromEntries(Object.values(CLOUDFLARE_USAGE_FIELDS).map(field=>[field,result?.[field]]));
  if (Object.values(usage).some(value=>!Number.isFinite(value)||value<0)) throw new Error('Cloudflare analytics incomplete');
  usage.durableObjectsRequestsEstimated = true;
  const settingsNow = await (deps.loadSettings || loadSiteSettings)(db,{requireFresh:true});
  if (await fingerprint(...credentials(settingsNow)) !== source) return false;
  const stored = await db.prepare('UPDATE fable_cf_usage SET observed_at=?,utc_day=?,usage=? WHERE id=1 AND source=? AND slot=?')
    .bind(now,range.date,JSON.stringify(usage),source,slot).run();
  if (!stored.meta.changes) return false;
  await writeAdminUsage(db, source, now, [[range.date,result]]);
  const current = normalizeCloudflareUsageRule(settingsNow.cloudflare_usage_rule);
  if (!current) return true;
  const hits = current.metrics.filter(metric=>usage[CLOUDFLARE_USAGE_FIELDS[metric]] >= current.limits[metric]*current.percent/100);
  if (!hits.length) return true;
  const pct = metric=>Math.min(1e6,Math.floor(1000*usage[CLOUDFLARE_USAGE_FIELDS[metric]]/current.limits[metric])/10);
  const highest = hits.reduce((max,metric)=>pct(metric)>pct(max) ? metric : max);
  if (current.publicNotice && enabled(settingsNow.public_notice_enabled)) {
    await ensureEventLog(db);
    await publicEvent(db,highest,pct(highest),current.percent,range.date,now).run();
  }
  const targets = settingsNow.notification_delivery?.routes?.cloudflare;
  if (!Array.isArray(targets) || !targets.length) return true;
  const sent = await db.prepare(`INSERT INTO fable_cf_usage_delivery(metric,utc_day) VALUES('summary',?)
    ON CONFLICT(metric) DO UPDATE SET utc_day=excluded.utc_day WHERE utc_day < excluded.utc_day`).bind(range.date).run();
  if (sent.meta.changes) await (deps.notify || sendNotification)(settingsNow,
    `${CLOUDFLARE_USAGE_LABELS[highest]}: ${pct(highest)}% · ${range.date} UTC`, {category:'cloudflare',event:'Cloudflare 用量告警'});
  return true;
}
