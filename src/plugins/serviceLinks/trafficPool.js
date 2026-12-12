import { getHistoryIdRange } from '../../database/indexOptimization.js';
import { normalizeTrafficResetObservation, normalizeTrafficRecurrence, normalizeTrafficResetSchedule,
 supportsPreciseTrafficReset, supportsTrafficRecurrence, supportsExpiryTrafficReset } from '../../shared/traffic-reset-schedule.js';

const KEY='plugin:service-links:policy', ID=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const HOUR=3600000, STEP=600000, GAP=2*STEP, OFFSET=8*HOUR, RETENTION=30*24*HOUR;
const response=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const fail=(s,message)=>response(s,{message,error:message});
const unavailable=reason=>({available:false,reason});
const scheduleUnavailable=issue=>({...unavailable('schedule'),scheduleIssue:issue});
const bytes=x=>Number.isSafeInteger(x)&&x>=0;
const numeric=x=>x==null||x===''?NaN:Number(x);
const traffic=(r,t,mode)=>mode==='ul'?t:mode==='dl'?r:mode==='max'?Math.max(r,t):r+t;
const modes=new Set(['ul','dl','max','total']);
export function normalizeTrafficPools(list) {
 if(!Array.isArray(list)||list.length>8)return null;
 const ids=new Set(),members=new Set(),cards=new Set();
 const collect=(arr,set,max,min=0)=>{
  if(!Array.isArray(arr)||arr.length>max||arr.length<min)return null;
  const out=[];
  for(const raw of arr){
   const id=typeof raw==='string'?raw.toLowerCase():'';
   if(!ID.test(id)||set.has(id))return null;
   set.add(id);out.push(id);
  }
  return out.sort();
 };
 const result=[];
 for(const item of list){
  const id=typeof item?.id==='string'?item.id.toLowerCase():'',name=typeof item?.name==='string'?item.name.trim():'';
  if(!ID.test(id)||ids.has(id)||!name||name.length>60||/[\x00-\x1f\x7f]/.test(name))return null;
  const m=collect(item.members,members,8,1),c=collect(item.cards??[],cards,24);
  if(!m||!c||members.size>24)return null;
  ids.add(id);result.push({id,name,members:m,cards:c});
 }
 return result;
}
export function calendarMonth(now){
 const d=new Date(now+OFFSET),y=d.getUTCFullYear(),m=d.getUTCMonth();
 return {start:Date.UTC(y,m,1)-OFFSET,next:Date.UTC(y,m+1,1)-OFFSET};
}
export function poolSummary(quota,billingUsed,monthlyUsed,billingResetAt,monthlyResetAt,approximate,capturedAt){
 if(![quota,billingUsed,monthlyUsed].every(bytes)||!quota)return unavailable('quota');
 const b=Math.max(0,quota-billingUsed),m=Math.max(0,quota-monthlyUsed);
 const remaining=Math.min(b,m), used=Math.min(quota,billingUsed,monthlyUsed), locked=quota-used-remaining;
 const limiting=b<m?'billing':m<b?'monthly':'both';
 return {available:true,quota,billingUsed,monthlyUsed,remaining,used,locked,limiting,billingResetAt,monthlyResetAt,
  nextResetAt:limiting==='billing'?billingResetAt:limiting==='monthly'?monthlyResetAt:Math.min(billingResetAt,monthlyResetAt),approximate,capturedAt};
}
export function windowUsage(samples,boundary){
 const points=samples.filter(s=>[s.timestamp,numeric(s.net_rx),numeric(s.net_tx)].every(bytes));
 const i=points.findIndex(s=>s.timestamp>boundary);
 if(i<=0||boundary-points[i-1].timestamp>STEP||points[i].timestamp-boundary>STEP)return null;
 let rx=0,tx=0;
 for(let j=i;j<points.length;j++){
  const a=points[j-1],b=points[j];
  const r=numeric(b.net_rx),t=numeric(b.net_tx),dr=r-numeric(a.net_rx),dt=t-numeric(a.net_tx);
  if(b.timestamp-a.timestamp>GAP)return null;
  if(dr<0||dt<0){
   if(dr>0||dt>0||(!r&&!t))return null;
   rx+=r;tx+=t;
  }else{rx+=dr;tx+=dt}
  if(!bytes(rx)||!bytes(tx))return null;
 }
 return {rx,tx};
}
function rule(n){
 const x=normalizeTrafficRecurrence(n.traffic_reset_recurrence);
 if(x?.mode==='expiry')return {key:'e1|'+n.traffic_expiry_revision,support:supportsExpiryTrafficReset};
 if(x)return {key:x.key,support:supportsTrafficRecurrence};
 const e=normalizeTrafficResetSchedule(n.reset_day,n.traffic_reset_time,n.traffic_reset_timezone);
 return e?{key:e.key,support:supportsPreciseTrafficReset}:null;
}
const signature=r=>[r.traffic_limit,r.traffic_calc_type,r.reset_day,r.traffic_reset_time,r.traffic_reset_timezone,
 r.traffic_reset_recurrence,r.traffic_expiry_revision,r.traffic_expiry_due_ms,r.history_partition_id,r.timestamp,r.net_interface];
async function inventory(db,ids){
 if(!ids.length)return new Map();
 const {results}=await db.prepare(`SELECT id,traffic_limit,traffic_calc_type,reset_day,traffic_reset_time,traffic_reset_timezone,
  traffic_reset_recurrence,traffic_expiry_revision,traffic_expiry_due_ms,history_partition_id,timestamp,"interface" AS net_interface
  FROM servers WHERE is_hidden='0' AND id IN (${ids.map(()=>'?').join(',')})`).bind(...ids).all();
 return new Map(results.map(r=>[r.id,r]));
}
async function sampleMonth(db,node,start,end,archive){
 const prefix=getHistoryIdRange(node.history_partition_id).startId, from=start-STEP;
 const query=table=>`(SELECT json_object('timestamp',timestamp,'net_rx',net_rx,'net_tx',net_tx)
   FROM ${table} WHERE id BETWEEN bucket.low AND bucket.high AND server_id=? ORDER BY id DESC LIMIT 1)`;
 const sample=archive?`COALESCE(${query('metrics_history')},${query('metrics_history_old')})`:query('metrics_history');
 const {results}=await db.prepare(`WITH RECURSIVE windows(a,b) AS (
 SELECT ?,? UNION ALL SELECT b,min(b+?,?) FROM windows WHERE b<?
 ),bucket AS(SELECT ?+CAST(substr(strftime('%Y%m%d%H%M%S',a/1000,'unixepoch'),3) AS INTEGER) AS low,
 ?+CAST(substr(strftime('%Y%m%d%H%M%S',(b-1)/1000,'unixepoch'),3) AS INTEGER) AS high FROM windows)
 SELECT ${sample} AS point FROM bucket ORDER BY low`)
  .bind(from,start,STEP,end,end,prefix,prefix,node.id,...(archive?[node.id]:[])).all();
 return results.flatMap(r=>r.point?[JSON.parse(r.point)]:[]);
}
export async function calculateTrafficPool(db,pool,rows,now){
 const month=calendarMonth(now);
 let quota=0,bill=0,natural=0,bounds=null,approximate=false,capture=now;
 const archive=!!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metrics_history_old'").first();
 for(const id of pool.members){
  const n=rows.get(id);
  if(!n?.history_partition_id)return unavailable('members');
  const limit=Math.round(numeric(n.traffic_limit)*1024**3),mode=n.traffic_calc_type;
  if(!bytes(limit)||limit<=0||!modes.has(mode))return unavailable('quota');
  const configured=rule(n);
  if(!configured)return scheduleUnavailable('notConfigured');
  const {startId,endId}=getHistoryIdRange(n.history_partition_id,now-GAP,now+1000);
  const latest=await db.prepare(`SELECT timestamp,net_rx_monthly,net_tx_monthly,agent_version,
   traffic_reset_key,traffic_period_started_at_ms,traffic_next_reset_at_ms FROM metrics_history
   WHERE id BETWEEN ? AND ? AND server_id=? ORDER BY id DESC LIMIT 1`).bind(startId,endId,id).first();
  if(!latest||latest.timestamp>now||latest.timestamp<now-STEP)return unavailable('freshness');
  const r=configured.support(latest.agent_version)?normalizeTrafficResetObservation(latest):null;
  if(!r||r.key!==configured.key||r.start<=0||r.start>latest.timestamp||r.next<=now)return scheduleUnavailable('notConfirmed');
  if(bounds&&(r.start!==bounds.start||r.next!==bounds.next))return scheduleUnavailable('mismatch');
  bounds=r;
  const rx=numeric(latest.net_rx_monthly),tx=numeric(latest.net_tx_monthly);
  if(!bytes(rx)||!bytes(tx))return unavailable('history');
  const used=traffic(rx,tx,mode);
  bill+=used;
  if(r.start===month.start)natural+=used;
  else{
   if(month.start-STEP<now-RETENTION)return unavailable('history');
   const series=await sampleMonth(db,n,month.start,latest.timestamp+1,archive),usage=windowUsage(series,month.start);
   if(series.at(-1)?.timestamp!==latest.timestamp||!usage)return unavailable('history');
   natural+=traffic(usage.rx,usage.tx,mode);
   approximate=true;
  }
  capture=Math.min(capture,latest.timestamp);quota+=limit;
 }
 return poolSummary(quota,bill,natural,bounds.next,month.next,approximate,capture);
}
async function load(db){
 const row=await db.prepare('SELECT value FROM settings WHERE key=?').bind(KEY).first();
 if(!row)return null;
 const p=JSON.parse(row.value),state=p.trafficPools||{};
 return {cards:p.cards||[],pools:normalizeTrafficPools(state.pools??[])||[],state,showPoolDetails:p.showPoolDetails===true};
}
const adminView=p=>({pools:p.pools, showPoolDetails:p.showPoolDetails,results:Object.fromEntries(Object.entries(p.state.results||{}).map(([id,s])=>[id,s.result]))});
async function handle({env,data}){
 const db=env.DB.withSession?.('first-primary')||env.DB,p=await load(db);
 if(!p)return fail(404,'链路插件未安装');
 if(data.action==='list_link_traffic_pools')return response(200,adminView(p));
 if(data.action==='set_link_traffic_pool_visibility'){
  if(typeof data.showPoolDetails!=='boolean')return fail(400,'详情开关无效。');
  await db.prepare("UPDATE settings SET value=json_set(value,'$.showPoolDetails',json(?)) WHERE key=?")
   .bind(JSON.stringify(data.showPoolDetails),KEY).run();
 }else if(data.action==='set_link_traffic_pools'){
  const pools=normalizeTrafficPools(data.pools);
  if(!pools)return fail(400,'每个池需要 1–8 台不同节点；同一节点不可重复加入。');
  const cards=new Set(p.cards.map(c=>c.nodeId)), all=[...new Set(pools.flatMap(x=>[...x.members,...x.cards]))];
  if(pools.some(x=>x.cards.some(id=>!cards.has(id))))return fail(400,'请先保存要关联的链路卡片。');
  if((await inventory(db,all)).size!==all.length)return fail(400,'只允许使用公开节点。');
  await db.prepare("UPDATE settings SET value=json_set(value,'$.trafficPools',json(?)) WHERE key=?")
   .bind(JSON.stringify({pools,results:{},revision:crypto.randomUUID()}),KEY).run();
 }else if(data.action==='refresh_link_traffic_pool'){
  const item=p.pools.find(x=>x.id===data.id);
  if(!item)return fail(404,'流量池不存在');
  const now=Date.now(),op=crypto.randomUUID();
  const opPath='$.trafficPools.ops.'+JSON.stringify(item.id);
  // Supersede only an older refresh of this pool; no time-based cooldown.
  const hold=await db.prepare(`UPDATE settings SET value=json_set(value,?,?)
   WHERE key=? AND json_extract(value,'$.trafficPools.revision')=?`)
   .bind(opPath,op,KEY,p.state.revision).run();
  if(!hold.meta.changes)return fail(409,'流量池设置已变化，请重新打开后刷新。');
  const rows=await inventory(db,item.members);
  let result;
  try{result=await calculateTrafficPool(db,item,rows,now)}catch{result=unavailable('history')}
  const sig=item.members.map(id=>rows.has(id)?signature(rows.get(id)):null),at='$.trafficPools.results.'+JSON.stringify(item.id);
  await db.prepare(`UPDATE settings SET value=json_remove(json_set(value,?,json(?)),?)
   WHERE key=? AND json_extract(value,'$.trafficPools.revision')=? AND json_extract(value,?)=?`)
   .bind(at,JSON.stringify({result,signature:sig}),opPath,KEY,p.state.revision,opPath,op).run();
 }else return fail(404,'不支持的操作');
 const current=await load(db);
 return current?response(200,adminView(current)):fail(404,'插件已卸载');
}
export const trafficPoolAdminActions=Object.fromEntries(['list_link_traffic_pools','set_link_traffic_pools','refresh_link_traffic_pool','set_link_traffic_pool_visibility'].map(a=>[a,handle]));
export async function publicTrafficPools(db,cards,now=Date.now()){
 const p=await load(db),out=new Map(),bound=new Map();
 if(!p?.pools.length)return out;
 for(const pool of p.pools)for(const card of pool.cards)bound.set(card,pool);
 const selected=cards.filter(c=>bound.has(c.nodeId));
 if(!selected.length)return out;
 const rows=await inventory(db,[...new Set(selected.flatMap(c=>bound.get(c.nodeId).members))]);
 for(const card of selected){
  const pool=bound.get(card.nodeId), stored=p.state.results?.[pool.id],r=stored?.result;
  if(!pool.members.every(id=>rows.has(id))){out.set(card.nodeId,unavailable('members'));continue}
  if(!stored||JSON.stringify(stored.signature)!==JSON.stringify(pool.members.map(id=>signature(rows.get(id))))||
     (r?.available&&(!(r.nextResetAt>now)||!(r.capturedAt>=now-24*HOUR)))){
   out.set(card.nodeId,unavailable('refresh'));continue;
  }
  if(!r?.available){out.set(card.nodeId,unavailable(r?.reason||'refresh'));continue}
  const {quota,billingUsed,monthlyUsed,remaining,nextResetAt,approximate}=r;
  out.set(card.nodeId,{available:true,remaining,nextResetAt,approximate,
   billingRatio:Math.max(0,quota-billingUsed)/quota,monthlyRatio:Math.max(0,quota-monthlyUsed)/quota,
   ...(p.showPoolDetails?{details:{quota,billingUsed,monthlyUsed,used:r.used,locked:r.locked,
    billingResetAt:r.billingResetAt,monthlyResetAt:r.monthlyResetAt,limiting:r.limiting}}:{})});

 }
 return out;
}
