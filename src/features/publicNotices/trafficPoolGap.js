import { ensureEventLog } from './events.js';
import { publishedTrafficPool } from './trafficPoolGapPolicy.js';

const HOUR=3600000;
const utc8=8*HOUR;
const MAX_EVENT_AGE=2*HOUR;
const MAX_GAPS_PER_DAY=3;
const MAX_GAPS_PER_MONTH=12;
const UUID=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const millis=value=>Number.isSafeInteger(value)&&value>0&&value<=8.64e15;
const monthAt=now=>{
  const d=new Date(now+utc8);
  return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)-utc8;
};
const localDayAt=now=>Math.floor((now+utc8)/(24*HOUR))*24*HOUR-utc8;

// Call only after a successful write of the pool result which excluded this
// interval. No external delivery; public notices remain gated by site policy.
export async function publishTrafficPoolGapNotice(env,{poolId,from,to,monthStart}={},now=Date.now()){
  if(typeof poolId!=='string'||!UUID.test(poolId)||!millis(now)||!millis(monthStart)||!millis(from)||!millis(to)||
    from>=to||to>now||to<now-MAX_EVENT_AGE||monthStart!==monthAt(now)||to<=monthStart)return false;
  const db=env?.DB?.withSession?.('first-primary')||env?.DB;
  if(!db)return false;
  poolId=poolId.toLowerCase();
  const text=new TextEncoder().encode(`${poolId}:${monthStart}:${from}:${to}`);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',text)),n=>n.toString(16).padStart(2,'0')).join('');
  const id='traffic-pool-gap:'+hash;
  await ensureEventLog(env.DB);
  const inserted=await db.prepare(`WITH event(pool_id,start_at,end_at,month_at,day_at) AS (VALUES(?,?,?,?,?))
    INSERT INTO fable_notice_events(id,server_id,kind,phase,occurred_at,detail)
    SELECT ?,event.pool_id,'traffic_pool_gap','notice',?,json_object('gap_from',event.start_at,'gap_to',event.end_at)
    FROM event JOIN settings st ON st.key='site_options'
    WHERE json_extract(st.value,'$.public_notice_enabled')='true' AND COALESCE(json_extract(st.value,'$.show_tf'),'true')='true'
      AND ${publishedTrafficPool('event.pool_id')}
      AND NOT EXISTS (
        SELECT 1 FROM fable_notice_events e
        WHERE e.kind='traffic_pool_gap' AND e.server_id=event.pool_id AND e.occurred_at>=event.month_at
          AND json_extract(e.detail,'$.gap_from')<event.end_at AND json_extract(e.detail,'$.gap_to')>event.start_at
      )
      AND (SELECT count(*) FROM fable_notice_events e
        WHERE e.kind='traffic_pool_gap' AND e.server_id=event.pool_id AND e.occurred_at>=event.day_at)<?
      AND (SELECT count(*) FROM fable_notice_events e
        WHERE e.kind='traffic_pool_gap' AND e.server_id=event.pool_id AND e.occurred_at>=event.month_at)<?
    ON CONFLICT(id) DO NOTHING`).bind(poolId,from,to,monthStart,localDayAt(now),id,now,MAX_GAPS_PER_DAY,MAX_GAPS_PER_MONTH).run();
  return inserted.meta.changes>0;
}
