import { MONITOR_ID } from '../../features/monitoring/protocol.js';
import { SERVER_ONLINE_WINDOW_MS } from '../../utils/config.js';
import { getHistoryIdRange, normalizeHistoryPartitionId, normalizeHistoryTimestamp } from '../../database/indexOptimization.js';
import { serviceLinkEvidence } from '../../features/monitoring/store.js';

const modes=new Set(['sum','avg','min','max']);
const rank={normal:0,unknown:1,congested:2,fault:3};
const unknown=(sourceOffline=false)=>({state:'unknown',latencyMs:null,sourceOffline});
const key=({nodeId,taskId})=>nodeId+':'+taskId;
const between=(n,a,b)=>Number.isFinite(n)&&n>=a&&n<=b;

function parseColorRule(value) {
  const {enabled,referenceMs=50,redOffsetMs=20}=value??{};
  if(typeof enabled!=='boolean'||!between(referenceMs,0,10000)||!between(redOffsetMs,0.1,10000)) return null;
  return {enabled,referenceMs,redOffsetMs};
}

export function parseLatencyColor(value) {
  if (value===undefined) return {};
  const rule=parseColorRule(value),mode=value?.mode;
  if(!rule||(mode!==undefined&&mode!=='aggregate'&&mode!=='perCheck')) return null;
  return {latencyColor:{...rule,...(mode===undefined?{}:{mode})}};
}

export function parseComposition(card) {
  if(card.checks===undefined||(Array.isArray(card.checks)&&!card.checks.length)) return {};
  const latencyMode=card.latencyMode??'max';
  if(!Array.isArray(card.checks)||card.checks.length>8||!modes.has(latencyMode)) return null;
  const checks=[],unique=new Set();
  for(const row of card.checks) {
    const {nodeId,taskId,latencyThresholdMs=180,lossThresholdPercent=10}=row??{};
    if(typeof nodeId!=='string'||!MONITOR_ID.test(nodeId)||typeof taskId!=='string'||!MONITOR_ID.test(taskId)
      ||!between(latencyThresholdMs,1,10000)||!between(lossThresholdPercent,0,100)) return null;
    const pair=key({nodeId,taskId}).toLowerCase();
    if(unique.has(pair)) return null;
    const color=row.latencyColor===undefined?undefined:parseColorRule(row.latencyColor);
    if(color===null) return null;
    unique.add(pair); checks.push({nodeId,taskId,latencyThresholdMs,lossThresholdPercent,...(color?{latencyColor:color}:{})});
  }
  return {latencyMode,checks};
}

function observations(row) {
  try {
    const values=JSON.parse(row.link_observations??'[]');
    return Array.isArray(values)&&values.at(-1)?.[0]===row.checked_at?values:[];
  } catch { return []; }
}

export function recentPacketLoss(row,now,window=600000,{ignoreFailed=false}={}) {
  if(!row) return null;
  let sent=0,lost=0;
  for(const [ts,ok,s,l] of observations(row)) {
    if(ignoreFailed&&ok===0) continue;
    if(!between(ts,now-window,now+30000)||!Number.isSafeInteger(s)||s<1||!Number.isSafeInteger(l)||l<0||l>s) continue;
    sent+=s; lost+=l;
  }
  // Failed TCP connections are not packet counts.
  return sent?100*lost/sent:null;
}

function recentProbeCounts(row,now) {
  let reported=0,failed=0;
  for(const [at,ok] of observations(row)) {
    if(!between(at,now-600_000,now+30_000)||(ok!==0&&ok!==1)) continue;
    reported++;
    if(ok===0) failed++;
  }
  return {reported,failed};
}

export function recentProbeFailure(row,now) {
  const {reported,failed}=recentProbeCounts(row,now);
  // Halo counts failed observations, not missing intervals or packets.
  return reported?100*failed/reported:null;
}

function delayColorLevel(latency,rule) {
  const {enabled,referenceMs,redOffsetMs}=rule??{};
  return enabled===true&&between(latency,0,Number.MAX_SAFE_INTEGER)&&
    between(referenceMs,0,10000)&&between(redOffsetMs,.1,10000)
    ?latency>=referenceMs+redOffsetMs?2:latency>referenceMs?1:0
    :0;
}

export function curveSeverity(loss,latency,rule,checks=[],evaluated=[]) {
  const lossLevel=loss===null?0:loss>=3?2:loss>=1?1:0;
  const delayLevel=rule?.mode==='perCheck'
    ?rule.enabled===true?Math.max(0,...checks.map((check,i)=>delayColorLevel(evaluated[i]?.latencyMs,check.latencyColor))):0
    :delayColorLevel(latency,rule);
  const level=Math.max(lossLevel,delayLevel);
  return level===2?'bad':level===1?'warn':null;
}

function latestSuccess(row,now) {
  if(!row) return null;
  const valid=(at,value)=>between(at,now-3600000,now+30000)&&between(value,0,Number.MAX_SAFE_INTEGER);
  if(row.ok===1&&valid(row.checked_at,row.latency_ms)) return row.latency_ms;
  for(const [at,ok,,,latency] of observations(row).slice().reverse()) if(ok===1&&valid(at,latency)) return latency;
  return null;
}

export function evaluateCheck(check,row,heartbeat,now) {
  if(!row||!Number.isFinite(heartbeat)||heartbeat<=0||heartbeat>now+30000) return unknown();
  if(now-heartbeat>=SERVER_ONLINE_WINDOW_MS) return unknown(true);
  const cadence=Math.max(60,row.interval_seconds)*1000,stamp=row.checked_at;
  if(!between(stamp,now-(3*cadence+30000),now+30000)) return unknown();
  if(row.ok!==1) {
    const three=observations(row).slice(-3),gap=cadence+Math.min(15000,cadence*.25);
    const fault=three.length===3&&three.every(([at,ok],i)=>ok===0&&now-at<=3*cadence+30000&&
      (!i||(at>three[i-1][0]&&at-three[i-1][0]<=gap)));
    return {...unknown(),state:fault?'fault':'unknown'};
  }
  if(!between(row.latency_ms,0,Number.MAX_SAFE_INTEGER)) return unknown();
  const loss=recentPacketLoss(row,now,3600000);
  return {state:(loss>0&&loss>=check.lossThresholdPercent)||row.latency_ms>check.latencyThresholdMs?'congested':'normal',
    latencyMs:row.latency_ms,sourceOffline:false};
}

export function combineChecks(checks,mode) {
  let state='normal';
  for(const c of checks) if(rank[c.state]>rank[state]) state=c.state;
  const values=checks.map(c=>c.latencyMs),sum=values.reduce((a,b)=>a+(b??0),0);
  const latencyMs=!checks.length||values.some(v=>v===null)?null:
    mode==='sum'?sum:mode==='avg'?sum/values.length:mode==='min'?Math.min(...values):Math.max(...values);
  return {state:checks.length?state:'unknown',latencyMs,sourceOffline:checks.some(c=>c.sourceOffline)};
}

export async function getLinkHealth(db,cards,now=Date.now(),{presentation=false,showChecks=false,packed=null}={}) {
  const all=cards.flatMap(card=>card.checks??[]);
  if(!all.length) return new Map();
  const rows=await serviceLinkEvidence(db,all,packed),byPair=new Map(rows.map(r=>[key(r),r]));
  const nodes=new Map(rows.map(r=>[r.nodeId,r]));
  const ranges=[];
  for(const n of nodes.values()) {
    if(!normalizeHistoryPartitionId(n.history_partition_id)) continue;
    try { ranges.push({id:n.nodeId,...getHistoryIdRange(n.history_partition_id,normalizeHistoryTimestamp(n.timestamp,0)||null)}); }
    catch { /* Unknown heartbeat is not a confirmed outage. */ }
  }
  const beats=new Map();
  if(ranges.length) {
    const {results}=await db.prepare(`SELECT json_extract(j.value,'$.id') id,
      (SELECT h.timestamp FROM metrics_history h WHERE h.id BETWEEN json_extract(j.value,'$.startId')
        AND json_extract(j.value,'$.endId') AND h.server_id=json_extract(j.value,'$.id') ORDER BY h.id DESC LIMIT 1) heartbeat
      FROM json_each(?) j`).bind(JSON.stringify(ranges)).all();
    for(const r of results) beats.set(r.id,r.heartbeat);
  }
  return new Map(cards.filter(c=>c.checks?.length).map(card=>{
    const linked=card.checks.map(check=>byPair.get(key(check)));
    const evaluated=card.checks.map((check,i)=>evaluateCheck(check,linked[i],beats.get(check.nodeId),now));
    const health=combineChecks(evaluated,card.latencyMode);
    if(!presentation) return [card.nodeId,health];
    // Keep measured packet loss and reported probe failure separate. Both
    // affect presentation, without turning a TCP timeout into lost packets.
    const impairments=linked.flatMap(row=>{
      const {reported,failed}=recentProbeCounts(row,now);
      // A lone failure is history-only. A failed ICMP probe can carry
      // packet counts, so do not let that same sample color the card via loss.
      return [recentPacketLoss(row,now,600000,{ignoreFailed:failed===1}),
        failed>=2?100*failed/reported:null];
    }).filter(n=>n!==null);
    const visual={warning:curveSeverity(impairments.length?Math.max(...impairments):null,health.latencyMs,card.latencyColor,card.checks,evaluated),sourceOffline:health.sourceOffline};
    if(showChecks&&!health.sourceOffline) visual.checks=linked.filter(Boolean).map(row=>({
      nodeName:row.node_name,taskName:row.task_name,latencyMs:latestSuccess(row,now)
    }));
    return [card.nodeId,visual];
  }));
}
