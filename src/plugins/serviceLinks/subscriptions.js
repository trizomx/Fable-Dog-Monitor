import { calibrateSubscriptionQuota, needsQuotaCalibration, normalizeSubscriptionOptions, reconfigureSubscriptionEstimate, subscriptionOptions } from './subscriptionQuota.js';
import { checkSubscriptionResponse, normalizeSubscriptionUserAgent, safeSubscriptionCode, SubscriptionFailure, subscriptionFailureText, SUBSCRIPTION_USER_AGENT } from '../../shared/subscription-feedback.js';
import { readProxiedHeader } from './subscriptionTransport.js';
import { openSubscription, sealSubscription } from './subscriptionSecrets.js';
const KEY='plugin:service-links:policy';
const subscriptionId=id=>typeof id==='string' && /^p_[a-f0-9]{32}$/.test(id);
const domain=h=>typeof h==='string'&&h.length<=253&&/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(h)
 && !/\.(localhost|internal|local|test|invalid|onion|arpa|localdomain|home|lan)$/i.test(h);
function publicHttps(raw) {
 if(typeof raw!=='string'||!raw||raw.length>2048||/[\s\\\x00-\x1f\x7f]/.test(raw))return null;
 try{
  const u=new URL(raw);
  return u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&!u.hash&&domain(u.hostname)
   &&u.href.length<=2048 ? u : null;
 }catch{return null;}
}
export function parseSocks5(raw) {
 if(typeof raw!=='string'||!raw||raw.length>1024||/[\s\\\x00-\x1f\x7f]/.test(raw))return null;
 try {
  const url=new URL(raw);
  const hostname=url.hostname.toLowerCase().replace(/^\[|\]$/g,'');
  const port=Number(url.port||1080);
  const username=decodeURIComponent(url.username),password=decodeURIComponent(url.password);
  if(url.protocol!=='socks5:'||url.search||url.hash||!['','/'].includes(url.pathname)
    ||(!domain(hostname)&&!publicIp(hostname))||port<1||port>65535
    ||(password&&!username)||/[\x00-\x1f\x7f]/.test(username+password)
    ||[username,password].some(s=>new TextEncoder().encode(s).length>255))return null;
  return {url,hostname,port,username,password};
 }catch{return null;}
}
function publicIp(ip){
 if(typeof ip!=='string')return false;
 if(ip.includes(':')){
  try{const s=new URL('https://['+ip+']/').hostname.slice(1,-1);
   if(!/^[23][0-9a-f]{3}:/.test(s))return false;
   const [a,b]=s.split(':').map(x=>parseInt(x||'0',16));
   return !(a===0x2001&&(b<0x200||b===0xdb8)||a===0x2002||a===0x3fff&&b<0x1000);
  }catch{return false}
 }
 if(!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip))return false;
 const [a,b,c,d]=ip.split('.').map(Number);
 return [a,b,c,d].every(x=>x<=255)&&a>0&&a<224&&a!==10&&a!==127&&!(a===100&&b>=64&&b<128||
  a===169&&b===254||a===172&&b>=16&&b<32||a===192&&(b===168||b===0||b===88&&c===99)
  ||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
const unavailable=()=>new Error('subscriptionUnavailable');
export function parseUserinfo(header){
 if(!header||header.length>2048)return null;
 const o=Object.create(null);
 for(const p of header.split(';')){
  const [key,v,...extra]=p.trim().split('=').map(t=>t.trim());
  const k=key.toLowerCase();
  if(!['upload','download','total','expire'].includes(k))continue;
  if(k in o||extra.length||!/^\d{1,16}$/.test(v||'')||!Number.isSafeInteger(Number(v)))return null;
  o[k]=Number(v);
 }
 const used=o.upload!==undefined&&o.download!==undefined?o.upload+o.download:null;
 if(!Object.keys(o).length||(used!==null&&!Number.isSafeInteger(used))||(o.expire||0)>253402300799)return null;
 return {upload:o.upload??null,download:o.download??null,used,total:o.total||null,expiresAt:o.expire||null};
}
async function publicAddress(hostname, io, signal) {
 if(publicIp(hostname))return hostname;
 const addresses=[];
 for(const type of ['A','AAAA']){
  const query=new URL('https://cloudflare-dns.com/dns-query');
  query.search=new URLSearchParams({name:hostname,type});
  const dns=await io(query.href,{headers:{Accept:'application/dns-json'},redirect:'manual',signal});
  if(!dns.ok)throw unavailable();
  const json=await dns.json();
  if(json.Status!==0||(json.Answer&&!Array.isArray(json.Answer)))throw unavailable();
  for(const a of json.Answer||[]){
   if(a.type===5&&!domain(String(a.data).replace(/\.$/,'')))throw unavailable();
   if(a.type===1||a.type===28){if(!publicIp(a.data))throw unavailable();addresses.push(a.data);}
  }
 }
 if(!addresses.length)throw unavailable();
 return addresses[0];
}
export async function loadUsage(u,io=fetch,proxy=null,proxyRequest=readProxiedHeader,userAgent=SUBSCRIPTION_USER_AGENT){
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),10000);
 try{
  const signal=ctrl.signal, ua=normalizeSubscriptionUserAgent(userAgent)??SUBSCRIPTION_USER_AGENT;
  const resolve = async (hostname, code) => {
   try { return await publicAddress(hostname,io,signal); }
   catch { throw new SubscriptionFailure(signal.aborted ? 'subscription_timeout' : code); }
  };
  const targetIp=await resolve(u.hostname,'subscription_dns');
  let header;
  if(proxy){
   const hostname=await resolve(proxy.hostname,'socks5_dns');
   header=await proxyRequest({url:u,targetIp,proxy:{
    protocol:'socks5',hostname,port:proxy.port,username:proxy.username||undefined,password:proxy.password||undefined
   },signal,userAgent:ua});
  }else{
   const r=await io(u.href,{method:'GET',redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal,headers:{'User-Agent':ua}});
   if(r.body)void r.body.cancel().catch(()=>{});
   checkSubscriptionResponse(r);
   header=r.headers.get('subscription-userinfo');
  }
  if(!header)throw new SubscriptionFailure('subscription_no_header');
  const stats=parseUserinfo(header);
  if(!stats)throw new SubscriptionFailure('subscription_bad_header');
  return stats;
 }catch(err){throw signalSafeError(err,ctrl.signal)}finally{clearTimeout(timer)}
}
const signalSafeError = (error,signal) => error instanceof SubscriptionFailure ? error :
 new SubscriptionFailure(signal.aborted ? 'subscription_timeout' : 'subscription_unavailable');
const response=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const fail=(s,message)=>response(s,{error:message,message});
const policy=async db=>{const row=await db.prepare('SELECT value FROM settings WHERE key=?').bind(KEY).first();return row?JSON.parse(row.value):null};
const intervalHours=value=>Number.isInteger(value)&&value>=1&&value<=720?value:0;
const view=p=>({
 items:Object.entries(p.urlSubscriptions||{}).filter(([id])=>subscriptionId(id)).map(([id,v])=>({
  id,name:v.name,userAgent:normalizeSubscriptionUserAgent(v.userAgent)??SUBSCRIPTION_USER_AGENT,autoHours:intervalHours(v.autoHours),hasProxy:typeof v.proxySecret==='string',
  stats:v.stats||null,refreshedAt:v.refreshedAt||null,failed:v.failed===true,
  ...(subscriptionOptions(p,id)?{card:Object.fromEntries(Object.entries(subscriptionOptions(p,id)).filter(([k])=>k!=='legacyNodeId'&&k!=='subscriptionId'))}:{}),
  ...(v.failed===true && v.failureCode ? {failureCode:safeSubscriptionCode(v.failureCode)} : {})
 }))
});
async function handle({env,data}, scheduledAt=null){
 const db=env.DB.withSession?.('first-primary')||env.DB,p=await policy(db);
 if(!p)return fail(404,'未安装链路插件');
 const action=data.action;
 const allowed=action==='set_link_subscription'?['action','id','name','url','proxy','autoHours','card','userAgent']:action==='list_link_subscriptions'?['action']:['action','id'];
 if(Object.keys(data).some(k=>!allowed.includes(k)))return fail(400,'不支持的参数');
 if(action==='list_link_subscriptions')return response(200,view(p));
 const id=data.id===undefined&&action==='set_link_subscription'?'p_'+crypto.randomUUID().replaceAll('-',''):data.id;
 if(!subscriptionId(id))return fail(400,'不支持的订阅');
 const at='$.urlSubscriptions.'+JSON.stringify(id),sub=p.urlSubscriptions?.[id];
 if(action==='set_link_subscription'){
  const requestedName=typeof data.name==='string'?data.name.trim():'';
  const hasUrl=Object.hasOwn(data,'url'),hasProxy=Object.hasOwn(data,'proxy');
  const currentUserAgent=normalizeSubscriptionUserAgent(sub?.userAgent)??SUBSCRIPTION_USER_AGENT;
  const userAgent=Object.hasOwn(data,'userAgent')?normalizeSubscriptionUserAgent(data.userAgent):currentUserAgent;
  if(userAgent===null)return fail(400,'User-Agent 须为不超过 256 个可打印 ASCII 字符');
  if((data.name!==undefined&&typeof data.name!=='string')||requestedName.length>60||/[\x00-\x1f\x7f]/.test(requestedName))
   return fail(400,'订阅名称无效');
  const autoHours=data.autoHours??intervalHours(sub?.autoHours);
  if(autoHours!==0&&!intervalHours(autoHours))return fail(400,'自动刷新间隔须为 1–720 小时');
  if(data.id!==undefined&&!sub)return fail(404,'订阅不存在');
  if(!hasUrl&&!sub)return fail(400,'请填写订阅链接');
  const url=hasUrl?publicHttps(data.url):null;
  if(hasUrl&&!url)return fail(400,'请填写公网 HTTPS 订阅链接');
  const socks=hasProxy&&data.proxy!==null?parseSocks5(data.proxy):null;
  if(hasProxy&&data.proxy!==null&&!socks)return fail(400,'请填写有效的 SOCKS5 代理地址');
  const name=requestedName||(url?.hostname.slice(0,60)??sub.name);
  const hasCard=Object.hasOwn(data,'card');
  const card=hasCard?normalizeSubscriptionOptions(id,data.card):null;
  if(hasCard&&!card)return fail(400,'订阅卡片设置无效');
  if(card?.estimateNodes.length){
   const count=await db.prepare("SELECT count(*) AS n FROM servers WHERE is_hidden='0' AND id IN (SELECT value FROM json_each(?))")
     .bind(JSON.stringify(card.estimateNodes)).first('n');
   if(count!==card.estimateNodes.length)return fail(400,'请选公开且存在的关联服务');
  }
  let secret=sub?.secret,proxySecret=sub?.proxySecret??null;
  try {
   if(url)secret=await sealSubscription(env,id,url);
   if(hasProxy)proxySecret=socks?await sealSubscription(env,id,socks.url,'proxy'):null;
  }catch{return fail(503,'无法保存订阅配置');}
  const payload={name,secret,proxySecret,userAgent,autoHours,...(hasCard?{card}:sub?.card?{card:sub.card}:{})};
  if(!hasUrl&&sub?.stats){payload.stats=sub.stats;payload.refreshedAt=sub.refreshedAt;if(sub.estimateState)payload.estimateState=sub.estimateState;}
  if(hasCard&&!hasUrl&&sub?.stats)payload.estimateState=await reconfigureSubscriptionEstimate(db,p,id,card,Date.now());
  if(!hasUrl&&!hasProxy&&userAgent===currentUserAgent&&sub?.failed){payload.failed=true;if(sub.failureCode)payload.failureCode=safeSubscriptionCode(sub.failureCode);}
  const r=await db.prepare(`UPDATE settings SET value=json_set(value,?,json_set(json(?),'$.attempt',coalesce(json_extract(value,?),0))) WHERE key=? AND
      ((? AND (SELECT count(*) FROM json_each(value,'$.urlSubscriptions'))<16)
      OR (json_type(value,?)='object' AND json_extract(value,?) IS ? AND json_extract(value,?) IS ?
      AND json_extract(value,?) IS ? AND json_extract(value,?) IS ? AND json_extract(value,?) IS ? AND json_extract(value,?) IS ?))`)
    .bind(at,JSON.stringify(payload),at+'.attempt',KEY,sub?0:1,at,at+'.secret',sub?.secret??null,
     at+'.proxySecret',sub?.proxySecret??null,at+'.op',sub?.op??null,at+'.refreshedAt',sub?.refreshedAt??null,
     at+'.estimateState',sub?.estimateState?JSON.stringify(sub.estimateState):null,at+'.userAgent',sub?.userAgent??null).run();
  if(!r.meta.changes)return fail(409,'订阅配置已变更、数量已满或插件已移除');
 }else if(action==='remove_link_subscription'&&sub){
  await db.prepare('UPDATE settings SET value=json_remove(value,?) WHERE key=?').bind(at,KEY).run();
 }else if(action==='refresh_link_subscription'&&sub){
  if(!p.enabled)return fail(409,'请启用链路插件');
  const autoHours=intervalHours(sub.autoHours);
  if(scheduledAt!==null&&!autoHours)return fail(409,'已关闭自动刷新');
  const now=scheduledAt??Date.now(),op=crypto.randomUUID();
  const retryAfter=scheduledAt===null?30000:autoHours*3600000;
  const held=await db.prepare(`UPDATE settings SET value=json_set(value,?,?,?,?) WHERE key=? AND
   json_extract(value,'$.enabled')=1 AND json_type(value,?)='object' AND coalesce(json_extract(value,?),0)<=?
   AND json_extract(value,?) IS ? AND json_extract(value,?) IS ? AND json_extract(value,?) IS ? AND coalesce(json_extract(value,?),0)=?`)
   .bind(at+'.op',op,at+'.attempt',now,KEY,at,at+'.attempt',now-retryAfter,at+'.secret',sub.secret??null,at+'.proxySecret',sub.proxySecret??null,at+'.userAgent',sub.userAgent??null,at+'.autoHours',autoHours).run();
  if(!held.meta.changes)return fail(429,'请稍后再刷新');
  let stats;
  try{
   let url,proxy;
   try {
    url=publicHttps(await openSubscription(env,id,sub.secret));
    proxy=sub.proxySecret?parseSocks5(await openSubscription(env,id,sub.proxySecret,'proxy')):null;
    if(!url||(sub.proxySecret&&!proxy))throw unavailable();
   }catch{throw new SubscriptionFailure('subscription_config');}
   stats=await loadUsage(url,fetch,proxy,readProxiedHeader,sub.userAgent);
   if(needsQuotaCalibration(p,id)&&(!Number.isSafeInteger(stats.upload)||!Number.isSafeInteger(stats.download)))
    throw new SubscriptionFailure('subscription_incomplete_header');
  }catch(err){
   const code=err instanceof SubscriptionFailure ? err.code : 'subscription_unavailable';
   const changed=await db.prepare("UPDATE settings SET value=json_set(value,?,json('true'),?,?) WHERE key=? AND json_extract(value,?)=?")
    .bind(at+'.failed',at+'.failureCode',code,KEY,at+'.op',op).run();
   if(!changed.meta.changes)return fail(409,'插件或配置已更改，未写入旧结果');
   return response(502,{code,error:subscriptionFailureText(code)});
  }
  const observedAt=Date.now();
  const estimates=await calibrateSubscriptionQuota(db,p,id,stats,observedAt).catch(()=>({}));
  const saved=await db.prepare(`UPDATE settings SET value=json_remove(json_set(value,?,json(?),?,?,?,json('false'),?,json(?)),?) WHERE key=?
   AND json_extract(value,'$.enabled')=1 AND json_extract(value,?)=?`)
   .bind(at+'.stats',JSON.stringify(stats),at+'.refreshedAt',observedAt,at+'.failed',at+'.estimateState',JSON.stringify(estimates),at+'.failureCode',KEY,at+'.op',op).run();
  if(!saved.meta.changes)return fail(409,'插件或配置已更改，未写入旧结果');
 }else return fail(404,'订阅不存在');
 const next=await policy(db);
 return next?response(200,view(next)):fail(404,'插件已移除');
}
// Keep refreshes bounded; if more entries are due, older attempts are serviced first.
export async function refreshDueLinkSubscriptions(env,now=Date.now()) {
 const p=await policy(env.DB.withSession?.('first-primary')||env.DB);
 if(p?.enabled!==true)return;
 const due=Object.entries(p.urlSubscriptions||{}).filter(([id,item])=>{
  const hours=intervalHours(item?.autoHours);
  return subscriptionId(id)&&hours>0&&now-Number(item.attempt||0)>=hours*3600000;
 }).sort(([,a],[,b])=>Number(a.attempt||0)-Number(b.attempt||0)).slice(0,4);
 await Promise.allSettled(due.map(([id])=>handle({env,data:{action:'refresh_link_subscription',id}},now)));
}
export const subscriptionAdminActions=Object.fromEntries(['list_link_subscriptions','set_link_subscription','refresh_link_subscription','remove_link_subscription'].map(k=>[k,handle]));
