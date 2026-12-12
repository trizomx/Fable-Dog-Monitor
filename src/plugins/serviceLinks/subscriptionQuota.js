import { getHistoryIdRange } from '../../database/indexOptimization.js';

const KEY='plugin:service-links:policy';
const NODE=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const MINUTE=60000;
const bytes=n=>Number.isSafeInteger(n)&&n>=0;
export const isSubscriptionId=id=>typeof id==='string'&&/^p_[a-f0-9]{32}$/.test(id);

export function parseSubscriptionCard(card) {
 const id=card.subscriptionId;
 if(id==null||id==='')return {};
 const nodes=card.estimateNodes??[],direction=card.estimateDirection??'both',multiplier=card.estimateMultiplier??1;
 if(!isSubscriptionId(id)||!Array.isArray(nodes)||nodes.length>8||nodes.some(node=>typeof node!=='string'||!NODE.test(node))
  ||new Set(nodes.map(x=>x.toLowerCase())).size!==nodes.length||!['both','up','down'].includes(direction)||
  typeof multiplier!=='number'||!Number.isFinite(multiplier)||multiplier<=0||multiplier>1000||
  (card.showSubscriptionDetails!==undefined&&typeof card.showSubscriptionDetails!=='boolean'))return null;
 return {subscriptionId:id,estimateNodes:nodes.map(x=>x.toLowerCase()).sort(),estimateDirection:direction,
  estimateMultiplier:multiplier,showSubscriptionDetails:card.showSubscriptionDetails===true};
}

export function normalizeSubscriptionOptions(id, options) {
 if(!isSubscriptionId(id)||!options||typeof options!=='object'||Array.isArray(options)||
  typeof options.published!=='boolean'||typeof options.estimateEnabled!=='boolean'||
  typeof options.allowPartialOnline!=='boolean'||typeof options.name!=='string')return null;
 const name=options.name.trim();
 if(name.length>60||/[\x00-\x1f\x7f]/.test(name)||(options.published&&!name))return null;
 const config=parseSubscriptionCard({...options,subscriptionId:id});
 if(!config)return null;
 return {...config,name,published:options.published,estimateEnabled:options.estimateEnabled,allowPartialOnline:options.allowPartialOnline};
}

const signature=card=>JSON.stringify([card.subscriptionId,card.estimateNodes,card.estimateDirection,card.estimateMultiplier]);
const relative=card=>card.estimateEnabled===true&&card.estimateNodes?.length>0;
export function subscriptionOptions(policy,id) {
 const sub=policy.urlSubscriptions?.[id];
 if(!sub)return null;
 if(Object.hasOwn(sub,'card'))return normalizeSubscriptionOptions(id,sub.card);
 // Convert only an unambiguous legacy binding. Never expose the old private
 // source label. Ambiguous bindings are left unpublished for administrator review.
 const links=(Array.isArray(policy.cards)?policy.cards:[]).filter(r=>r?.subscriptionId===id);
 if(links.length!==1)return null;
 const old=links[0],config=parseSubscriptionCard(old);
 if(!config)return null;
 return {...config,name:typeof old.name==='string'&&old.name.trim()?old.name.trim():'订阅',
  published:true,estimateEnabled:config.estimateNodes.length>0,allowPartialOnline:false,legacyNodeId:old.nodeId};
}
function configured(policy) {
 return Object.keys(policy.urlSubscriptions||{}).slice(0,16).flatMap(id=>{
  if(!isSubscriptionId(id))return [];
  const opt=subscriptionOptions(policy,id);
  return opt?[{...opt,nodeId:id}]:[];
 });
}
export async function hasPublishedSubscriptionCards(db) {
 const row=await db.prepare('SELECT value FROM settings WHERE key=?').bind(KEY).first();
 return !!row&&configured(JSON.parse(row.value)).some(c=>c.published);
}
export const needsQuotaCalibration=(policy,id)=>configured(policy).some(c=>c.subscriptionId===id&&relative(c));
const distinct=cards=>[...new Set(cards.flatMap(c=>c.estimateNodes))];
async function visible(db,ids) {
 if(!ids.length)return new Map();
 const {results}=await db.prepare(`SELECT id,history_partition_id,report_interval FROM servers
  WHERE is_hidden='0' AND id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all();
 return new Map(results.map(n=>[n.id,n]));
}
async function samples(db,cards,now) {
 const nodes=await visible(db,distinct(cards)), result=new Map();
 const requested=[];
 for(const [id,node] of nodes){
  if(!Number.isSafeInteger(node.history_partition_id)||node.history_partition_id<=0)continue;
  const gap=Math.max(2*MINUTE,Math.min(15*MINUTE,(Number(node.report_interval)||60)*2500));
  const {startId,endId}=getHistoryIdRange(node.history_partition_id,now-gap,now);
  requested.push([id,startId,endId,gap]);
 }
 if(!requested.length)return result;
 // History IDs have second precision. Filter the actual millisecond cutoff and
 // counter validity before LIMIT so a newer unusable row cannot hide a valid one.
 const {results}=await db.prepare(`SELECT json_extract(j.value,'$[0]') AS id,json_extract(j.value,'$[3]') AS gap,
  (SELECT json_object('at',h.timestamp,'rx',CAST(h.net_rx AS INTEGER),'tx',CAST(h.net_tx AS INTEGER))
    FROM metrics_history h
    WHERE h.id BETWEEN json_extract(j.value,'$[1]') AND json_extract(j.value,'$[2]')
      AND h.server_id=json_extract(j.value,'$[0]')
      AND typeof(h.timestamp)='integer' AND h.timestamp BETWEEN ?-json_extract(j.value,'$[3]') AND ?
      AND h.net_rx BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER} AND h.net_rx=CAST(h.net_rx AS INTEGER)
      AND h.net_tx BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER} AND h.net_tx=CAST(h.net_tx AS INTEGER)
      AND (h.net_rx>0 OR h.net_tx>0)
    ORDER BY h.id DESC LIMIT 1) AS sample
  FROM json_each(?) j`).bind(now,now,JSON.stringify(requested)).all();
 for(const row of results){
  if(!row.sample)continue;
  const p=JSON.parse(row.sample);
  if(bytes(p.at)&&bytes(p.rx)&&bytes(p.tx)&&(p.rx>0||p.tx>0)&&p.at<=now&&p.at>=now-row.gap)
   result.set(row.id,{...p,gap:row.gap});
 }
 return result;
}
const point=p=>({at:p.at,rx:p.rx,tx:p.tx});
function seed(card,points) {
 const last={};
 for(const id of card.estimateNodes)if(points.has(id))last[id]=point(points.get(id));
 return {signature:signature(card),last,up:0,down:0,incomplete:Object.keys(last).length!==card.estimateNodes.length};
}

export function advanceSubscriptionEstimate(ledger,card,points) {
 if(!ledger||ledger.signature!==signature(card))return null;
 const next={...ledger,last:{...ledger.last}};
 for(const id of card.estimateNodes){
  const before=ledger.last[id],after=points.get(id);
  if(!after){next.incomplete=true;delete next.last[id];continue;}
  if(before&&after.at<=before.at)continue;
  next.last[id]=point(after);
  if(!before||after.at-before.at>after.gap||after.rx<before.rx||after.tx<before.tx){
   next.incomplete=true;
   continue;
  }
  const up=next.up+(card.estimateDirection==='down'?0:(after.tx-before.tx)*card.estimateMultiplier);
  const down=next.down+(card.estimateDirection==='up'?0:(after.rx-before.rx)*card.estimateMultiplier);
  if(Number.isFinite(up)&&Number.isFinite(down)&&up+down<=Number.MAX_SAFE_INTEGER){
   next.up=up;next.down=down;
  }else next.incomplete=true;
 }
 return next;
}

export async function reconfigureSubscriptionEstimate(db,policy,id,options,now){
 const source=policy.urlSubscriptions?.[id],old=subscriptionOptions(policy,id);
 if(!source?.stats||!old||!relative(options)||!relative(old))return {};
 const previous=source.estimateState?.[id]||source.estimateState?.[old.legacyNodeId];
 if(previous?.signature!==signature(old))return {};
 if(signature(old)===signature(options))return {[id]:previous};
 const points=await samples(db,[old,options],now);
 const settled=advanceSubscriptionEstimate(previous,old,points);
 const next=seed(options,points);
 // Keep already attributed bytes, then baseline the new rule. No retroactive
 // charging for newly linked services or applying a new multiplier to old data.
 next.up=settled.up;next.down=settled.down;
 next.incomplete ||= settled.incomplete;
 next.contributors=[...new Set([...(previous.contributors||[]),...old.estimateNodes])];
 return {[id]:next};
}

export async function calibrateSubscriptionQuota(db,policy,id,stats,observedAt){
 const cards=configured(policy).filter(c=>c.subscriptionId===id&&relative(c));
 if(!cards.length)return {};
 const points=bytes(stats.upload)&&bytes(stats.download)?await samples(db,cards,observedAt):new Map();
 return Object.fromEntries(cards.map(card=>[card.nodeId,seed(card,points)]));
}

export async function advanceSubscriptionQuotas(env,now=Date.now()){
 const db=env.DB.withSession?.('first-primary')||env.DB;
 const row=await db.prepare('SELECT value FROM settings WHERE key=?').bind(KEY).first();
 if(!row)return;
 const policy=JSON.parse(row.value);
 if(policy.enabled!==true)return;
 const cards=configured(policy).filter(c=>{
  const sub=policy.urlSubscriptions?.[c.subscriptionId];
  return relative(c)&&(sub?.estimateState?.[c.nodeId]||sub?.estimateState?.[c.legacyNodeId])&&bytes(sub.stats?.used)&&(!sub.stats.expiresAt||sub.stats.expiresAt*1000>now);
 });
 if(!cards.length)return;
 const points=await samples(db,cards,now),updates=new Map();
 for(const c of cards){
  const sub=policy.urlSubscriptions[c.subscriptionId],previous=sub.estimateState[c.nodeId]||sub.estimateState[c.legacyNodeId];
  const next=advanceSubscriptionEstimate(previous,c,points);
  if(!next||(sub.estimateState[c.nodeId]&&JSON.stringify(previous)===JSON.stringify(next)))continue;
  if(!updates.has(c.subscriptionId))updates.set(c.subscriptionId,{...sub.estimateState});
  updates.get(c.subscriptionId)[c.nodeId]=next;
 }
 const writes=[...updates].map(([id,next])=>{
  const path='$.urlSubscriptions.'+JSON.stringify(id),sub=policy.urlSubscriptions[id];
  return db.prepare(`UPDATE settings SET value=json_set(value,?,json(?)) WHERE key=? AND json_extract(value,'$.enabled')=1
   AND json_extract(value,?)=? AND json_extract(value,?)=? AND json_extract(value,'$.cards')=?`)
   .bind(path+'.estimateState',JSON.stringify(next),KEY,path+'.refreshedAt',sub.refreshedAt,
    path+'.estimateState',JSON.stringify(sub.estimateState),JSON.stringify(policy.cards));
 });
 if(writes.length)await db.batch(writes);
}

export async function publicSubscriptionCards(db,settings,now=Date.now()){
 const row=await db.prepare('SELECT value FROM settings WHERE key=?').bind(KEY).first();
 const policy=row?JSON.parse(row.value):{};
 if(policy.enabled!==true)return [];
 const linked=configured(policy).filter(c=>c.published);
 if(!linked.length)return [];
 const historical=linked.flatMap(c=>{
  const estimates=policy.urlSubscriptions[c.subscriptionId].estimateState;
  return (estimates?.[c.nodeId]||estimates?.[c.legacyNodeId])?.contributors||[];
 });
 const eligible=await visible(db,[...new Set([...distinct(linked),...historical,...linked.map(c=>c.legacyNodeId).filter(x=>typeof x==='string'&&NODE.test(x))])]);
 return linked.flatMap(c=>{
  if(c.legacyNodeId&&!eligible.has(c.legacyNodeId))return [];
  const sub=policy.urlSubscriptions[c.subscriptionId],data=sub?.stats;
  const entry={kind:'subscription',id:c.subscriptionId,name:c.name,
   serviceNodeIds:c.estimateNodes.every(id=>eligible.has(id))?c.estimateNodes:[],allowPartialOnline:c.allowPartialOnline};
  if(settings.show_tf!=='true'||!bytes(data?.used)||!bytes(data?.total)||data.total===0)
   return [{...entry,subscription:{available:false}}];
  const expiry=bytes(data.expiresAt)&&data.expiresAt>0&&data.expiresAt<=253402300799?data.expiresAt*1000:null;
  const ledger=sub.estimateState?.[c.nodeId]||sub.estimateState?.[c.legacyNodeId];
  const canEstimate=relative(c)&&(!expiry||expiry>now)&&ledger?.signature===signature(c)&&[...c.estimateNodes,...(ledger?.contributors||[])].every(id=>eligible.has(id));
  const increment=canEstimate?Math.max(0,Math.round(ledger.up+ledger.down)):0;
  const valid=bytes(increment)&&bytes(data.used+increment);
  const applied=valid?increment:0;
  return [{...entry,subscription:{available:true,quota:data.total,remaining:Math.max(0,data.total-data.used-applied),
   approximate:applied>0,incomplete:relative(c)&&(!canEstimate||!valid||ledger.incomplete),
   ...(expiry&&settings.show_expire==='true'?{expiresAt:expiry}:{}),
   ...(c.showSubscriptionDetails?{details:{officialUsed:data.used,estimatedIncrement:applied,observedAt:sub.refreshedAt}}:{})}}];
 });
}
