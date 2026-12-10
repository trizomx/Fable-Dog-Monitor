import { ensureEventLog } from '../publicNotices/events.js';
import { NO_AUTO_RENEWAL } from '../renewal/store.js';
import { expiryTrafficBoundary } from '../trafficExpiry/follow.js';
import { normalizeExpiryZone } from '../../shared/expiry-schedule.js';
import { getLatestTimestampsForAllServers } from '../../database/schema.js';
import { SERVER_ONLINE_WINDOW_MS } from '../../utils/config.js';

const eventId = `'expiry-online:' || s.id || ':' || COALESCE(CAST(s.expire_at_ms AS TEXT),s.expire_date)`;
const scopeKey = "$.notification_delivery.publicAlerts.expiry";

export async function collectExpiryOnlineNotices(db, settings, now=Date.now()) {
  const scope=settings.notification_delivery?.publicAlerts?.expiry;
  if (settings.public_notice_enabled!=='true' || settings.show_expire!=='true' || !scope) return 0;
  await ensureEventLog(db);
  const horizon=new Date(now+14*3600000).toISOString().slice(0,10);
  const {results}=await db.prepare(`SELECT s.* FROM servers s
    WHERE s.is_hidden='0' AND trim(s.name) != '' AND ${NO_AUTO_RENEWAL}
    AND ((s.expire_at_ms IS NOT NULL AND s.expire_at_ms < ?) OR
         (s.expire_at_ms IS NULL AND s.expire_date != '' AND s.expire_date <= ?))
    AND NOT EXISTS (SELECT 1 FROM fable_notice_events e WHERE e.id=${eventId})`).bind(now,horizon).all();
  const fallback=normalizeExpiryZone(settings.expire_notification_timezone || settings.notification_timezone) || 'UTC';
  const boundaries=new Map();
  const candidates=results.filter(row=>{
    const edge=expiryTrafficBoundary({...row,traffic_expiry_zone:row.traffic_expiry_zone || fallback});
    if (!edge || edge>=now) return false;
    boundaries.set(row.id,edge);
    return true;
  });
  if (!candidates.length) return 0;
  // Offline-history replay never participates in the live metrics timestamp.
  const latest=await getLatestTimestampsForAllServers(db,{servers:candidates});
  if (!latest) return 0;
  const actions=candidates.filter(row=>{
    const ts=Number(latest.get(row.id) || 0);
    return ts>boundaries.get(row.id) && ts<=now && now-ts<SERVER_ONLINE_WINDOW_MS;
  }).map(row=>db.prepare(`INSERT INTO fable_notice_events
    (id,server_id,kind,phase,occurred_at,expires_on,expire_at_ms,expire_timezone)
    SELECT ${eventId},s.id,'expiry_online','notice',?,s.expire_date,s.expire_at_ms,s.expire_timezone
    FROM servers s JOIN settings st ON st.key='site_options'
    WHERE s.id=? AND s.is_hidden='0' AND trim(s.name)!='' AND ${NO_AUTO_RENEWAL}
      AND s.expire_date IS ? AND s.expire_at_ms IS ? AND s.expire_timezone IS ? AND s.renewal_schedule IS ? AND s.traffic_expiry_zone IS ?
      AND json_extract(st.value,'$.public_notice_enabled')='true' AND COALESCE(json_extract(st.value,'$.show_expire'),'true')='true'
      AND json_extract(st.value,'${scopeKey}')=?
    ON CONFLICT(id) DO NOTHING`).bind(now,row.id,row.expire_date,row.expire_at_ms,row.expire_timezone,row.renewal_schedule,row.traffic_expiry_zone,scope));
  let count=0;
  for(let i=0;i<actions.length;i+=40) {
    const batch=await db.batch(actions.slice(i,i+40));
    count+=batch.reduce((sum,entry)=>sum+Number(entry.meta?.changes || 0),0);
  }
  return count;
}
