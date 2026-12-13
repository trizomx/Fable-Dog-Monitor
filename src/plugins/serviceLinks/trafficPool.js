import { publishTrafficPoolGapNotice } from "../../features/publicNotices/trafficPoolGap.js";
import { getHistoryIdRange } from '../../database/indexOptimization.js';
import { normalizeTrafficResetObservation, normalizeTrafficRecurrence, normalizeTrafficResetSchedule,
 supportsPreciseTrafficReset, supportsTrafficRecurrence, supportsExpiryTrafficReset } from '../../shared/traffic-reset-schedule.js';

const KEY='plugin:service-links:policy', ID=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const HOUR=3600000, STEP=600000, GAP=2*STEP, OFFSET=8*HOUR;
const POOL_REFRESH_MS=STEP, POOL_LEASE_MS=3*60000;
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
const bootMillis=value=>{
 const n=numeric(value);
 return bytes(n)&&n>0?(n<10_000_000_000?n*1000:n):0;
};
function trafficDelta(a,b,atBoundary){
 const rx=numeric(b.net_rx),tx=numeric(b.net_tx);
 const dr=rx-numeric(a.net_rx),dt=tx-numeric(a.net_tx);
 const boot=bootMillis(b.boot_time);
 // A boot after the previous sample establishes a new counter epoch, even
 // when one direction has already exceeded its pre-restart counter.
 if(boot>a.timestamp&&boot<=b.timestamp)return {rx,tx};
 if(dr>=0&&dt>=0)return {rx:dr,tx:dt};
 if(!atBoundary&&dr<=0&&dt<=0&&(rx||tx))return {rx,tx};
 return null;
}
function recentGapRanges(gaps){
 const merged=[];
 for(const gap of gaps.filter(g=>bytes(g?.from)&&bytes(g?.to)&&g.to>g.from).sort((a,b)=>a.from-b.from||a.to-b.to)){
  const previous=merged.at(-1);
  if(previous&&gap.from<=previous.to)previous.to=Math.max(previous.to,gap.to);
  else merged.push({from:gap.from,to:gap.to});
 }
 return merged.slice(-12);
}
export function windowUsage(samples,boundary,diagnostic,skippedGaps){
 const stop=(code,from,to)=>{
  if(diagnostic)Object.assign(diagnostic,{code,...(bytes(from)?{from}:{}),...(bytes(to)?{to}:{})});
  return null;
 };
 const points=samples.filter(s=>[s.timestamp,numeric(s.net_rx),numeric(s.net_tx)].every(bytes));
 const after=points.findIndex(s=>s.timestamp>=boundary);
 if(after<0)return stop('noUsableSamples',boundary);
 let rx=0,tx=0,start=after+1;
 if(points[after].timestamp!==boundary){
  if(after===0)return stop('noBaseline',boundary,points[after].timestamp);
  const a=points[after-1],b=points[after];
  // Use the last observed counter before midnight as the baseline. Count
  // the whole crossing interval rather than prorating it and risking a low total.
  if(boundary-a.timestamp>STEP||b.timestamp-boundary>STEP)return stop('boundaryGap',a.timestamp,b.timestamp);
  start=after;
 }
 for(let j=start;j<points.length;j++){
  const a=points[j-1],b=points[j];
  if(b.timestamp<=a.timestamp)return stop('sampleGap',a.timestamp,b.timestamp);
  if(b.timestamp-a.timestamp>GAP){
   if(!skippedGaps)return stop('sampleGap',a.timestamp,b.timestamp);
   // Don't assume counter continuity across a real outage. Start a new
   // baseline at b, retaining all usage already earned on either side.
   skippedGaps.push({from:Math.max(boundary,a.timestamp),to:b.timestamp});
   continue;
  }
  const delta=trafficDelta(a,b,j===after);
  if(!delta)return stop('counterRollback',a.timestamp,b.timestamp);
  rx+=delta.rx;tx+=delta.tx;
  if(!bytes(rx)||!bytes(tx))return stop('invalidCounter',a.timestamp,b.timestamp);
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
async function sampleMonth(db,node,start,end,archive,firstBucket=start-STEP){
 if(firstBucket>=end)return [];
 const prefix=getHistoryIdRange(node.history_partition_id).startId, from=firstBucket, to=Math.min(firstBucket+STEP,end);
 const query=table=>`(SELECT json_object('timestamp',timestamp,'net_rx',net_rx,'net_tx',net_tx,'boot_time',boot_time)
   FROM ${table} WHERE id BETWEEN bucket.low AND bucket.high AND server_id=? ORDER BY id DESC LIMIT 1)`;
 const sample=archive?`COALESCE(${query('metrics_history')},${query('metrics_history_old')})`:query('metrics_history');
 const {results}=await db.prepare(`WITH RECURSIVE windows(a,b) AS (
 SELECT ?,? UNION ALL SELECT b,min(b+?,?) FROM windows WHERE b<?
 ),bucket AS(SELECT ?+CAST(substr(strftime('%Y%m%d%H%M%S',a/1000,'unixepoch'),3) AS INTEGER) AS low,
 ?+CAST(substr(strftime('%Y%m%d%H%M%S',(b-1)/1000,'unixepoch'),3) AS INTEGER) AS high FROM windows)
 SELECT ${sample} AS point FROM bucket ORDER BY low`)
  .bind(from,to,STEP,end,end,prefix,prefix,node.id,...(archive?[node.id]:[])).all();
 return results.flatMap(r=>r.point?[JSON.parse(r.point)]:[]);
}
async function addGapBoundaryPoints(db,node,points,archive){
 // The normal scan retains only the last sample in a 10-minute bucket.
 // Seek the earliest usable row after each apparent break so a late bucket
 // endpoint cannot manufacture a gap, and the notice uses actual endpoints.
 // Cap extra indexed seeks per node to protect D1 on old, sparse histories.
 let remaining=16;
 const firstAfter=async (a,b)=>{
  const {startId,endId}=getHistoryIdRange(node.history_partition_id,a+1,b-1);
  const pick=table=>db.prepare(`SELECT timestamp,net_rx,net_tx,boot_time FROM ${table}
   WHERE id BETWEEN ? AND ? AND server_id=? AND timestamp>? AND timestamp<?
   AND net_rx IS NOT NULL AND net_tx IS NOT NULL AND net_rx>=0 AND net_tx>=0
   ORDER BY id LIMIT 1`).bind(startId,endId,node.id,a,b).first();
  const current=await pick('metrics_history');
  if(!archive)return current;
  const old=await pick('metrics_history_old');
  return old&&(!current||old.timestamp<current.timestamp)?old:current;
 };
 const enriched=points.slice(0,1);
 for(const b of points.slice(1)){
  while(remaining>0&&b.timestamp-enriched.at(-1).timestamp>GAP){
   remaining--;
   const first=await firstAfter(enriched.at(-1).timestamp,b.timestamp);
   if(!first)break;
   enriched.push(first);
  }
  enriched.push(b);
 }
 return enriched;
}
const quotaWindow=(quota,used,nextResetAt)=>({quota,used,remaining:Math.max(0,quota-used),
 ...(nextResetAt?{nextResetAt}:{})});
const completePeriod=(r,latest,now)=>r&&r.start>0&&r.start<=latest.timestamp&&r.next>now;
async function getLiveQuotaSamples(db,nodes,now){
 const inputs=[];
 for(const n of nodes){
  const {startId,endId}=getHistoryIdRange(n.history_partition_id,now-GAP,now+1000);
  inputs.push(n.id,startId,endId);
 }
 const fields=['timestamp','net_rx','net_tx','boot_time','net_rx_monthly','net_tx_monthly','agent_version',
  'traffic_reset_key','traffic_period_started_at_ms','traffic_next_reset_at_ms'];
 const {results}=await db.prepare(`WITH wanted(server_id,lo,hi) AS (VALUES ${nodes.map(()=>'(?,?,?)').join(',')})
  SELECT wanted.server_id AS id,(SELECT json_object(${fields.map(k=>"'"+k+"',m."+k).join(',')})
   FROM metrics_history m WHERE m.id BETWEEN wanted.lo AND wanted.hi AND m.server_id=wanted.server_id
   ORDER BY m.id DESC LIMIT 1) AS point FROM wanted`).bind(...inputs).all();
 return new Map(results.flatMap(({id,point})=>{
  const latest=point&&JSON.parse(point);
  return latest&&latest.timestamp<=now&&latest.timestamp>=now-STEP?[[id,latest]]:[];
 }));
}
async function getLiveQuotaSample(db,n,now){
 return (await getLiveQuotaSamples(db,[n],now)).get(n.id);
}
const monthlySignature=n=>[n.id,n.history_partition_id,n.timestamp,n.net_interface,n.traffic_calc_type];
function activeCorrection(c,pool,rows,month){
 if(c?.monthStart!==month.start||!Array.isArray(c.anchors)||c.anchors.length!==pool.members.length)return null;
 const directional=c.version===2;
 if(!directional&&!bytes(c.used))return null;
 if(c.anchors.some((a,i)=>{
  const n=rows.get(pool.members[i]);
  return !n||JSON.stringify(a.signature)!==JSON.stringify(monthlySignature(n))||
   ![a.timestamp,a.net_rx,a.net_tx].every(bytes)||a.timestamp<month.start||a.timestamp>=month.next||
   (directional&&![a.usedRx,a.usedTx].every(bytes));
 }))return null;
 return c;
}
async function naturalUsage(db,n,latest,month,archive,anchor=null,checkpoint=null){
 const epoch=JSON.stringify([month.start,monthlySignature(n),anchor?.timestamp,anchor?.net_rx,anchor?.net_tx,anchor?.boot_time]);
 let cached=checkpoint?.epoch===epoch&&checkpoint.point.timestamp<=latest.timestamp?checkpoint:null;
 let samples;
 if(cached){
  const lastBucket=cached.start+Math.floor((cached.point.timestamp-cached.start)/STEP)*STEP;
  const tail=await sampleMonth(db,n,cached.start,latest.timestamp+1,archive,lastBucket);
  if(JSON.stringify(tail[0])===JSON.stringify(cached.point))samples=tail.slice(1);
  else cached=null;
 }
 let first=anchor;
 // New nodes begin at their first observation rather than their lifetime count.
 if(!cached&&!first&&n.timestamp>=month.start&&n.timestamp<=latest.timestamp){
  const {startId,endId}=getHistoryIdRange(n.history_partition_id,n.timestamp,latest.timestamp);
  first=await db.prepare(`SELECT timestamp,net_rx,net_tx,boot_time FROM metrics_history WHERE id BETWEEN ? AND ?
    AND server_id=? AND timestamp>=? ORDER BY id LIMIT 1`).bind(startId,endId,n.id,n.timestamp).first();
  if(!first)return {usage:null,diagnostic:{code:'noInitialReport'}};
 }
 const start=cached?.start??first?.timestamp??month.start;
 samples??=await sampleMonth(db,n,start,latest.timestamp+1,archive);
 const sampled=cached?[cached.point,...samples]:first?[first,...samples.filter(x=>x.timestamp>start)]:samples;
 const points=await addGapBoundaryPoints(db,n,sampled,archive);
 const base=cached?.point.timestamp??start;
 const add=(delta,gaps)=>delta&&({rx:(cached?.rx??0)+delta.rx,tx:(cached?.tx??0)+delta.tx,
  gaps:recentGapRanges([...(cached?.gaps??[]),...gaps])});
 const diagnostic={},gaps=[];
 const usage=points.at(-1)?.timestamp===latest.timestamp?add(windowUsage(points,base,diagnostic,gaps),gaps):null;
 if(!usage&&!diagnostic.code)Object.assign(diagnostic,{code:'latestSampleMismatch',to:latest.timestamp});
 // Do not finalize the open or previous bucket. Its tail can still change and
 // replacing it preserves the exact same gap/reset calculation as the full scan.
 const cutoff=start+Math.max(0,Math.floor((latest.timestamp-start)/STEP)-1)*STEP;
 const closed=points.filter(x=>x.timestamp<cutoff);
 const closedGaps=[];
 const closedUsage=closed.at(-1)?.timestamp>=start?add(windowUsage(closed,base,null,closedGaps),closedGaps):null;
 return {usage,checkpoint:closedUsage?{epoch,start,point:closed.at(-1),...closedUsage}:cached,...(!usage?{diagnostic}:{})};
}
export async function calculateTrafficPool(db,pool,rows,now,storedCorrection=null,checkpoints=null,nextCheckpoints=null){
 const month=calendarMonth(now),single=pool.members.length===1;
 const correction=activeCorrection(storedCorrection,pool,rows,month);
 const legacy=!!correction&&correction.version!==2;
 const needsDirections=legacy&&pool.members.some(id=>rows.get(id)?.traffic_calc_type==='max');
 const monthlyByNode=[], monthlyGaps=[];
 let quota=0,bill=0,natural=legacy?correction.used:0,bounds=null,approximate=false,capture=now;
 let billingOK=true,monthlyOK=!needsDirections,billingResetAt=null,scheduleIssue=null;
 let monthlyDiagnostic=needsDirections?{code:'directionRequired'}:null;
 const archivedCorrection=storedCorrection?.monthStart===month.start;
 const nodes=pool.members.map(id=>rows.get(id));
 if(nodes.some(n=>!n?.history_partition_id))return unavailable('members');
 // Fail cheaply for offline/missing members before any monthly scans.
 const live=await getLiveQuotaSamples(db,nodes,now);
 if(live.size!==nodes.length)return unavailable('freshness');
 const archive=!!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metrics_history_old'").first();
 for(const [i,id] of pool.members.entries()){
  const n=rows.get(id);
  if(!n?.history_partition_id)return unavailable('members');
  const limit=Math.round(numeric(n.traffic_limit)*1024**3),mode=n.traffic_calc_type;
  if(!bytes(limit)||limit<=0||!modes.has(mode))return unavailable('quota');
  const configured=rule(n);
  const latest=live.get(id);
  const observed=configured?.support(latest.agent_version)?normalizeTrafficResetObservation(latest):null;
  const r=observed?.key===configured?.key?observed:null;
  const periodOK=completePeriod(r,latest,now);
  if(!single){
   if(!configured)scheduleIssue='notConfigured';
   else if(!periodOK)scheduleIssue??=r?.start===0&&r.next>now?'pendingFirstReset':'notConfirmed';
   else if(bounds&&(r.start!==bounds.start||r.next!==bounds.next))scheduleIssue='mismatch';
   if(periodOK&&!bounds)bounds=r;
  }
  if(r?.next>now&&r.start<=latest.timestamp)billingResetAt=r.next;
  const rx=numeric(latest.net_rx_monthly),tx=numeric(latest.net_tx_monthly);
  const used=bytes(rx)&&bytes(tx)?traffic(rx,tx,mode):null;
  if(bytes(used))bill+=used;
  else billingOK=false;
  if(monthlyOK){
   const sameWindow=!correction&&periodOK&&r.start===month.start&&bytes(used);
   const reconstructed=sameWindow?{usage:{rx,tx}}:await naturalUsage(db,n,latest,month,archive,correction?.anchors[i],checkpoints?.[id]);
   const {usage,checkpoint,diagnostic}=reconstructed??{};
   if(checkpoint&&nextCheckpoints)nextCheckpoints[id]=checkpoint;
   if(!usage){
    monthlyOK=false;
    monthlyDiagnostic={nodeId:id,...(diagnostic??{code:'noUsableSamples'}),
     correction:correction?'active':archivedCorrection?'invalidated':'none',
     ...(correction?.anchors[i]?.timestamp?{anchorAt:correction.anchors[i].timestamp}:{})};
   }
   else {
    const currRx=(correction?.anchors[i]?.usedRx??0)+usage.rx;
    const currTx=(correction?.anchors[i]?.usedTx??0)+usage.tx;
    const charge=traffic(currRx,currTx,mode);
    if(![currRx,currTx,charge].every(bytes))monthlyOK=false;
    else {
     natural+=charge;
     if(!legacy)monthlyByNode.push({id,rx:currRx,tx:currTx});
     monthlyGaps.push(...(usage.gaps??[]));
     approximate||=!sameWindow||monthlyGaps.length>0;
    }
   }
  }
  capture=Math.min(capture,latest.timestamp);quota+=limit;
 }
 if(!bytes(quota)||quota<=0)return unavailable('quota');
 billingOK&&=bytes(bill)&&!scheduleIssue;
 monthlyOK&&=bytes(natural);
 const estimated=monthlyOK&&monthlyGaps.length?{monthlyGaps:recentGapRanges(monthlyGaps)}:{};
 if(billingOK&&monthlyOK&&billingResetAt)return {...poolSummary(quota,bill,natural,billingResetAt,month.next,approximate,capture),monthlyByNode,...estimated};
 return {
  ...(scheduleIssue?scheduleUnavailable(scheduleIssue):unavailable(monthlyOK&&billingOK?'schedule':'history')),
  capturedAt:capture,
  ...(needsDirections?{correctionIssue:'directionRequired'}:{}),
  ...(monthlyDiagnostic?{monthlyDiagnostic}:{}),
  ...(billingOK?{billingWindow:quotaWindow(quota,bill,billingResetAt)}:{}),
  ...(monthlyOK?{monthlyWindow:quotaWindow(quota,natural,month.next),monthlyByNode,...estimated}:{})
 };
}
async function load(db){
 const row=await db.prepare('SELECT value FROM settings WHERE key=?').bind(KEY).first();
 if(!row)return null;
 const p=JSON.parse(row.value),state=p.trafficPools||{};
 return {enabled:p.enabled===true,cards:p.cards||[],pools:normalizeTrafficPools(state.pools??[])||[],state,showPoolDetails:p.showPoolDetails===true};
}
function redactAmbiguousCorrection(result,correction,month){
 if(!result||correction?.version===2||correction?.monthStart!==month.start||
    !correction.anchors?.some(a=>a.signature?.[4]==='max'))return result;
 const billingWindow=result.available?quotaWindow(result.quota,result.billingUsed,result.billingResetAt):result.billingWindow;
 return {...unavailable('history'),correctionIssue:'directionRequired',capturedAt:result.capturedAt,monthlyDiagnostic:{code:'directionRequired'},
  ...(billingWindow?{billingWindow}:{})};
}
const adminView=async(db,p)=>{
 const now=Date.now(),month=calendarMonth(now);
 const relevant=p.pools.filter(item=>{
  const snapshot=p.state.results?.[item.id];
  return snapshot?.lastGoodMonthly&&!snapshot.result?.available&&!snapshot.result?.monthlyWindow;
 });
 const nodes=await inventory(db,[...new Set(relevant.flatMap(item=>item.members))]);
 const relevantById=new Map(relevant.map(item=>[item.id,item]));

 return {
  pools:p.pools,showPoolDetails:p.showPoolDetails,
  results:Object.fromEntries(Object.entries(p.state.results||{}).map(([id,s])=>{
   const {monthlyByNode,...summary}=redactAmbiguousCorrection(s.result,p.state.monthlyCorrections?.[id],month)??{};
   const currentMonthEnd=summary.monthlyResetAt??summary.monthlyWindow?.nextResetAt;
   const item=relevantById.get(id);
   const known=!summary.available&&!summary.monthlyWindow&&!summary.correctionIssue&&item&&
    item.members.every(nodeId=>nodes.has(nodeId))&&matchesSignature(s,item.members.map(nodeId=>signature(nodes.get(nodeId))))&&onlyCurrentMonthly(s.lastGoodMonthly,now);
   return [id,{...summary,...(known?{lastKnownMonthlyWindow:known}:{}),...(currentMonthEnd===month.next&&summary.capturedAt>=now-STEP&&monthlyByNode?.length?{monthlyByNode}:{})}];
  })),
  monthlyCorrections:Object.fromEntries(Object.entries(p.state.monthlyCorrections||{})
   .filter(([,v])=>v?.monthStart===month.start).map(([id,v])=>[id,v.version===2?{directional:true}:{directional:false,used:v.used}]))
 };
};
function correctionDirections(value,members){
 if(!Array.isArray(value)||value.length!==members.length)return null;
 const map=new Map();
 for(const row of value){
  if(!row||!members.includes(row.id)||map.has(row.id)||![row.rx,row.tx].every(bytes))return null;
  map.set(row.id,{rx:row.rx,tx:row.tx});
 }
 return map;
}
async function handle({env,data}){
 const db=env.DB.withSession?.('first-primary')||env.DB,p=await load(db);
 if(!p)return fail(404,'链路插件未安装');
 if(data.action==='list_link_traffic_pools')return response(200,await adminView(db,p));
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
  const monthlyCorrections={};
  for(const item of pools){
   const previous=p.pools.find(x=>x.id===item.id);
   const correction=p.state.monthlyCorrections?.[item.id];
   if(previous&&correction?.monthStart===calendarMonth(Date.now()).start&&
      JSON.stringify(previous.members)===JSON.stringify(item.members))monthlyCorrections[item.id]=correction;
  }
  await db.prepare("UPDATE settings SET value=json_set(value,'$.trafficPools',json(?)) WHERE key=?")
   .bind(JSON.stringify({pools,results:{},monthlyCorrections,revision:crypto.randomUUID()}),KEY).run();
 }else if(data.action==='set_link_traffic_pool_monthly_usage'){
  const item=p.pools.find(x=>x.id===data.id);
  if(!item)return fail(404,'流量池不存在');
  // Clearing an older correction is safe; creating one now requires both
  // directions for each actual pool member rather than an ambiguous total.
  const clear=data.usageByNode===null||(data.usageByNode===undefined&&data.usedBytes===null);
  const directions=clear?null:correctionDirections(data.usageByNode,item.members);
  if(!clear&&!directions)return fail(400,'请填写每个成员的上行和下行已用流量。');
  const now=Date.now(),month=calendarMonth(now);
  const correctionPath='$.trafficPools.monthlyCorrections.'+JSON.stringify(item.id);
  const opsPath='$.trafficPools.ops.'+JSON.stringify(item.id);
  const resultPath='$.trafficPools.results.'+JSON.stringify(item.id);
  let correction=null;
  if(directions){
   const rows=await inventory(db,item.members);
   const anchors=await Promise.all(item.members.map(async id=>{
    const n=rows.get(id);
    if(!n?.history_partition_id||!modes.has(n.traffic_calc_type))return null;
    const sample=await getLiveQuotaSample(db,n,now);
    const rx=numeric(sample?.net_rx),tx=numeric(sample?.net_tx);
    if(!sample||sample.timestamp<month.start||!bytes(rx)||!bytes(tx))return null;
    const used=directions.get(id);
    return {signature:monthlySignature(n),timestamp:sample.timestamp,net_rx:rx,net_tx:tx,boot_time:sample.boot_time,usedRx:used.rx,usedTx:used.tx};
   }));
   if(anchors.some(x=>!x))return fail(409,'成员暂无本月的近期流量样本，等 Agent 上报后再纠正。');
   correction={version:2,monthStart:month.start,anchors};
  }
  const write=correction?'json_set(value,?,json(?))':'value';
  const args=correction?[correctionPath,JSON.stringify(correction),opsPath,resultPath,KEY,p.state.revision]:
   [correctionPath,opsPath,resultPath,KEY,p.state.revision];
  const remove=correction?'?,?':'?,?,?';
  const saved=await db.prepare(`UPDATE settings SET value=json_remove(${write},${remove})
   WHERE key=? AND json_extract(value,'$.trafficPools.revision')=?`).bind(...args).run();
  if(!saved.meta.changes)return fail(409,'流量池设置已变化，请刷新后再试。');
  return handle({env,data:{action:'refresh_link_traffic_pool',id:item.id}});
 }else if(data.action==='refresh_link_traffic_pool'){
  const item=p.pools.find(x=>x.id===data.id);
  if(!item)return fail(404,'流量池不存在');
  if(!await refreshPool(env,db,p,item,Date.now(),false))return fail(409,'流量池设置已变化，请重新打开后刷新。');
 }else return fail(404,'不支持的操作');
 const current=await load(db);
 return current?response(200,await adminView(db,current)):fail(404,'插件已卸载');
}
function matchesSignature(stored,sig){
 return stored&&JSON.stringify(stored.signature)===JSON.stringify(sig);
}
function verifiedMonthlyWindow(result,now){
 if(result?.monthlyGaps?.length)return null;
 const monthly=result?.available?quotaWindow(result.quota,result.monthlyUsed,result.monthlyResetAt):result?.monthlyWindow;
 if(!monthly)return null;
 return onlyCurrentMonthly({...monthly,asOf:result.capturedAt},now);
}
function onlyCurrentMonthly(value,now){
 const month=calendarMonth(now);
 return value&&value.nextResetAt===month.next&&bytes(value.asOf)&&value.asOf>=month.start&&value.asOf<=now&&
  bytes(value.quota)&&value.quota>0&&bytes(value.used)&&value.remaining===Math.max(0,value.quota-value.used)?value:null;
}
async function refreshPool(env,db,p,item,now,automatic){
 const op=crypto.randomUUID(),at='$.trafficPools.results.'+JSON.stringify(item.id);
 const opPath='$.trafficPools.ops.'+JSON.stringify(item.id);
 const tickPath='$.trafficPools.autoTick';
 const tick=Math.floor(now/60000);
 // Automatic jobs share one lease claim per UTC minute globally. Manual refresh
 // may supersede an older operation for the same pool, just as before.
 const condition=automatic?` AND json_extract(value,'$.enabled')=1
   AND COALESCE(json_extract(value,?),-1)<?
   AND COALESCE(json_extract(value,?||'.until'),0)<=?`:'';
 const claim=[opPath,JSON.stringify({id:op,until:now+POOL_LEASE_MS}),...(automatic?[tickPath,tick]:[])];
 const value=automatic?'?,json(?),?,?':'?,json(?)';
 const hold=await db.prepare(`UPDATE settings SET value=json_set(value,${value})
   WHERE key=? AND json_extract(value,'$.trafficPools.revision')=?${condition}`)
  .bind(...claim,KEY,p.state.revision,...(automatic?[tickPath,tick,opPath,now]:[])).run();
 if(!hold.meta.changes)return false;
 // A correction may have committed after discovery but before the claim.
 const claimed=await load(db);
 if(claimed?.state.revision!==p.state.revision||claimed.state.ops?.[item.id]?.id!==op)return false;
 const rows=await inventory(db,item.members);
 const sig=item.members.map(id=>rows.has(id)?signature(rows.get(id)):null);
 const old=claimed.state.results?.[item.id],compatible=matchesSignature(old,sig);
 const correction=claimed.state.monthlyCorrections?.[item.id];
 const checkpoints=automatic&&compatible?{...old.checkpoints}:{};
 let result;
 try{result=await calculateTrafficPool(db,item,rows,now,correction,checkpoints,checkpoints)}
 catch{result={...unavailable('history'),monthlyDiagnostic:{code:'queryFailed'}}}
 // Keep a verified older monthly value separately with its own timestamp.
 // Fresh billing remains visible; stale usage never yields a current combined quota.
 const cleanResult=redactAmbiguousCorrection(result,correction,calendarMonth(now));
 const monthlyFresh=verifiedMonthlyWindow(cleanResult,now);
 const lastGoodMonthly=monthlyFresh??(compatible&&!cleanResult.correctionIssue?
  (onlyCurrentMonthly(old.lastGoodMonthly,now)??verifiedMonthlyWindow(old.result,now)):null);
 const failures=result.available?0:Math.min((compatible?old.failures??0:0)+1,5);
 // Missing historical baselines are expensive and often permanent. Retry
 // separately from cheap freshness failures. Manual refresh ignores cooldown.
 const historyDelay=Math.min(6,2**failures)*HOUR;
 const hasMonthly=result.available||!!result.monthlyWindow;
 const delay=result.available?POOL_REFRESH_MS:['history','schedule'].includes(result.reason)&&!hasMonthly?historyDelay:
  Math.min(60*60000,60000*2**failures);
 const snapshot={result,signature:sig,checkpoints,lastGoodMonthly,failures,nextAttemptAt:now+delay,attemptedAt:now,monthStart:calendarMonth(now).start};
 const stored=await db.prepare(`UPDATE settings SET value=json_remove(json_set(value,?,json(?)),?)
   WHERE key=? AND json_extract(value,'$.trafficPools.revision')=? AND json_extract(value,?)=?${automatic?" AND json_extract(value,'$.enabled')=1":'' }`)
  .bind(at,JSON.stringify(snapshot),opPath,KEY,p.state.revision,opPath+'.id',op).run();
 if(!stored.meta.changes)return false;
 // Report only recently closed gaps for the current committed snapshot.
 // D1 enforces idempotency even across manual refresh, cron and deletion.
 for(const gap of (result.monthlyGaps??[]).filter(gap=>gap.to>=now-2*HOUR).slice(-2)){
  await publishTrafficPoolGapNotice(env,{poolId:item.id,from:gap.from,to:gap.to,monthStart:snapshot.monthStart},now)
   .catch(()=>false);
 }
 return true;
}
export async function refreshDueTrafficPools(env,now=Date.now()){
 const db=env.DB.withSession?.('first-primary')||env.DB,p=await load(db);
 if(!p?.enabled||!p.state.revision)return false;
 const knownCards=new Set(p.cards.map(c=>c.nodeId));
 const due=p.pools.filter(item=>{
  // Unattached pools remain manually refreshable in admin.
  if(!item.cards.some(id=>knownCards.has(id))||(p.state.ops?.[item.id]?.until??0)>now)return false;
  const prev=p.state.results?.[item.id];
  if(!prev)return true;
  const r=prev.result, resets=[r?.billingResetAt??r?.billingWindow?.nextResetAt,
   r?.monthlyResetAt??r?.monthlyWindow?.nextResetAt];
  return prev.monthStart!==calendarMonth(now).start||(prev.nextAttemptAt??0)<=now||
   resets.some(reset=>reset<=now&&reset>(prev.attemptedAt??0));
 });
 due.sort((a,b)=>(p.state.results?.[a.id]?.attemptedAt??0)-(p.state.results?.[b.id]?.attemptedAt??0));
 return due.length?refreshPool(env,db,p,due[0],now,true):false;
}
export const trafficPoolAdminActions=Object.fromEntries(['list_link_traffic_pools','set_link_traffic_pools','refresh_link_traffic_pool','set_link_traffic_pool_visibility','set_link_traffic_pool_monthly_usage'].map(a=>[a,handle]));
export async function publicTrafficPools(db,cards,now=Date.now()){
 const p=await load(db),out=new Map(),bound=new Map();
 if(!p?.pools.length)return out;
 for(const pool of p.pools)for(const card of pool.cards)bound.set(card,pool);
 const selected=cards.filter(c=>bound.has(c.nodeId));
 if(!selected.length)return out;
 const rows=await inventory(db,[...new Set(selected.flatMap(c=>bound.get(c.nodeId).members))]);
 for(const card of selected){
  const pool=bound.get(card.nodeId), stored=p.state.results?.[pool.id];
  const r=redactAmbiguousCorrection(stored?.result,p.state.monthlyCorrections?.[pool.id],calendarMonth(now));
  if(!pool.members.every(id=>rows.has(id))){out.set(card.nodeId,unavailable('members'));continue}
  if(!stored||JSON.stringify(stored.signature)!==JSON.stringify(pool.members.map(id=>signature(rows.get(id))))){
   out.set(card.nodeId,unavailable('refresh'));continue;
  }
  if(!r?.available||r.billingResetAt<=now||r.monthlyResetAt<=now){
   const summary=unavailable(r?.available?'refresh':r?.reason||'refresh');
   if(r?.capturedAt>=now-24*HOUR){
    const billing=r.available?quotaWindow(r.quota,r.billingUsed,r.billingResetAt):r.billingWindow;
    const monthly=r.available?quotaWindow(r.quota,r.monthlyUsed,r.monthlyResetAt):r.monthlyWindow;
    if(billing&&(!billing.nextResetAt||billing.nextResetAt>now))summary.billingWindow=billing;
    if(monthly?.nextResetAt>now){
     summary.monthlyWindow=monthly;
     if(r.monthlyGaps?.length)summary.monthlyHasGaps=true;
    }
   }
   // Historical reference only, with the same public TTL and privacy checks.
   const lastKnownMonthly=!summary.monthlyWindow&&!r?.correctionIssue&&onlyCurrentMonthly(stored.lastGoodMonthly,now);
   if(lastKnownMonthly&&lastKnownMonthly.asOf>=now-24*HOUR)summary.lastKnownMonthlyWindow=lastKnownMonthly;
   if(p.showPoolDetails&&(summary.billingWindow||summary.monthlyWindow))summary.showDetails=true;
   out.set(card.nodeId,summary);continue;
  }
  if(!(r.capturedAt>=now-24*HOUR)){out.set(card.nodeId,unavailable('refresh'));continue;}
  const {quota,billingUsed,monthlyUsed,remaining,nextResetAt,approximate}=r;
  out.set(card.nodeId,{available:true,remaining,nextResetAt,approximate,
    ...(r.monthlyGaps?.length?{monthlyHasGaps:true}:{}),
   billingRatio:Math.max(0,quota-billingUsed)/quota,monthlyRatio:Math.max(0,quota-monthlyUsed)/quota,
   ...(p.showPoolDetails?{details:{quota,billingUsed,monthlyUsed,used:r.used,locked:r.locked,
    billingResetAt:r.billingResetAt,monthlyResetAt:r.monthlyResetAt,limiting:r.limiting}}:{})});

 }
 return out;
}
