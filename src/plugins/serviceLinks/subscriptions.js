const KEY='plugin:service-links:policy';
const alias=id=>typeof id==='string' && id!=='constructor' && /^[a-z][a-z0-9_-]{0,39}$/.test(id);
const domain=h=>typeof h==='string'&&h.length<=253&&/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(h)
 && !/\.(localhost|internal|local|test|invalid|onion|arpa|localdomain|home|lan)$/i.test(h);
function sources(env){
 const out=new Map();
 try{
  const allow=new Set(String(env.FABLE_LINK_SUBSCRIPTION_HOSTS||'').split(',').map(x=>x.trim().toLowerCase()).filter(domain));
  const settings=JSON.parse(env.FABLE_LINK_SUBSCRIPTIONS||'{}');
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||Object.keys(settings).length>16)return out;
  for(const [id,x] of Object.entries(settings)){
   if(!alias(id)||typeof x!=='string'||x.length>2048)continue;
   let u;try{u=new URL(x)}catch{continue}
   if(u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&!u.hash&&allow.has(u.hostname))out.set(id,u);
  }
 }catch{/* Invalid config is empty. */}
 return out;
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
  const [k,v,...extra]=p.trim().split('=').map(t=>t.trim());
  if(!['upload','download','total','expire'].includes(k))continue;
  if(k in o||extra.length||!/^\d{1,16}$/.test(v||'')||!Number.isSafeInteger(Number(v)))return null;
  o[k]=Number(v);
 }
 if(!('upload'in o&&'download'in o)||!Number.isSafeInteger(o.upload+o.download)||(o.expire||0)>253402300799)return null;
 return {upload:o.upload,download:o.download,used:o.upload+o.download,total:o.total||null,expiresAt:o.expire||null};
}
export async function loadUsage(u,io=fetch){
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),6500);
 try{
  let seen=false;
  for(const type of ['A','AAAA']){
   const query=new URL('https://cloudflare-dns.com/dns-query');query.search=new URLSearchParams({name:u.hostname,type});
   const dns=await io(query.href,{headers:{Accept:'application/dns-json'},redirect:'manual',signal:ctrl.signal});
   if(!dns.ok)throw unavailable();
   const json=await dns.json();
   if(json.Status!==0||(json.Answer&&!Array.isArray(json.Answer)))throw unavailable();
   for(const a of json.Answer||[]){
    if(a.type===5&&!domain(String(a.data).replace(/\.$/,'')))throw unavailable();
    if(a.type===1||a.type===28){if(!publicIp(a.data))throw unavailable();seen=true}
   }
  }
  if(!seen)throw unavailable();
  for(const method of ['HEAD','GET']){
   const r=await io(u.href,{method,redirect:'manual',credentials:'omit',cache:'no-store',signal:ctrl.signal,
     headers:method==='GET'?{Range:'bytes=0-0'}:{}});
   if(r.body)await r.body.cancel();
   if(method==='HEAD'&&[405,501].includes(r.status))continue;
   if(!r.ok)throw unavailable();
   const h=r.headers.get('subscription-userinfo');
   if(!h&&method==='HEAD')continue;
   const stats=parseUserinfo(h);
   if(!stats)throw unavailable();
   return stats;
  }
  throw unavailable();
 }catch{throw unavailable()}finally{clearTimeout(timer)}
}
const response=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const fail=(s,message)=>response(s,{error:message,message});
const policy=async db=>{const row=await db.prepare('SELECT value FROM settings WHERE key=?').bind(KEY).first();return row?JSON.parse(row.value):null};
const view=(p,s)=>({sources:[...s.keys()],items:Object.entries(p.subscriptions||{}).filter(([k])=>alias(k)).map(([id,v])=>({
 id,name:v.name,configured:s.has(id),stats:v.stats||null,refreshedAt:v.refreshedAt||null,failed:v.failed===true
}))});
async function handle({env,data}){
 const db=env.DB.withSession?.('first-primary')||env.DB,s=sources(env),p=await policy(db);
 if(!p)return fail(404,'未安装链路插件');
 const action=data.action,id=data.id;
 const allowed=action==='set_link_subscription'?['action','id','name']:action==='list_link_subscriptions'?['action']:['action','id'];
 if(Object.keys(data).some(k=>!allowed.includes(k)))return fail(400,'不支持的参数');
 if(action==='list_link_subscriptions')return response(200,view(p,s));
 if(!alias(id))return fail(400,'不支持的订阅');
 const at='$.subscriptions.'+JSON.stringify(id),sub=p.subscriptions?.[id];
 if(action==='set_link_subscription'){
  const name=typeof data.name==='string'?data.name.trim():'';
  if(!s.has(id)||!name||name.length>60||/[\x00-\x1f\x7f]/.test(name))return fail(400,'清单中无此订阅来源或名称无效');
  const r=await db.prepare(`UPDATE settings SET value=json_set(value,?,?) WHERE key=? AND
   (json_type(value,?) IS NOT NULL OR (SELECT count(*) FROM json_each(value,'$.subscriptions'))<16)`).bind(at+'.name',name,KEY,at).run();
  if(!r.meta.changes)return fail(409,'订阅数量已满或插件已移除');
 }else if(action==='remove_link_subscription'&&sub){
  await db.prepare('UPDATE settings SET value=json_remove(value,?) WHERE key=?').bind(at,KEY).run();
 }else if(action==='refresh_link_subscription'&&sub){
  if(!p.enabled||!s.has(id))return fail(409,'请启用插件并配置可信订阅源');
  const now=Date.now(),op=crypto.randomUUID();
  const held=await db.prepare(`UPDATE settings SET value=json_set(value,?,?,?,?) WHERE key=? AND
   json_extract(value,'$.enabled')=1 AND json_type(value,?)='object' AND coalesce(json_extract(value,?),0)<=?`)
   .bind(at+'.op',op,at+'.attempt',now,KEY,at,at+'.attempt',now-30000).run();
  if(!held.meta.changes)return fail(429,'请稍后再刷新');
  let stats;
  try{stats=await loadUsage(s.get(id))}catch{
   await db.prepare("UPDATE settings SET value=json_set(value,?,json('true')) WHERE key=? AND json_extract(value,?)=?")
    .bind(at+'.failed',KEY,at+'.op',op).run();
   return fail(502,'未取得用量，保留上次成功结果');
  }
  const saved=await db.prepare(`UPDATE settings SET value=json_set(value,?,json(?),?,?,?,json('false')) WHERE key=?
   AND json_extract(value,'$.enabled')=1 AND json_extract(value,?)=?`)
   .bind(at+'.stats',JSON.stringify(stats),at+'.refreshedAt',Date.now(),at+'.failed',KEY,at+'.op',op).run();
  if(!saved.meta.changes)return fail(409,'插件或配置已更改，未写入旧结果');
 }else return fail(404,'订阅不存在');
 const next=await policy(db);
 return next?response(200,view(next,s)):fail(404,'插件已移除');
}
export const subscriptionAdminActions=Object.fromEntries(['list_link_subscriptions','set_link_subscription','refresh_link_subscription','remove_link_subscription'].map(k=>[k,handle]));
