import assert from 'node:assert/strict';
import test from 'node:test';
import {Miniflare} from 'miniflare';
import worker from '../src/index.js';
import {initDatabase} from '../src/database/schema.js';
import {generateToken} from '../src/middleware/auth.js';
import {clearSiteSettingsCache} from '../src/utils/settings.js';
import {SERVICE_LINKS_PACKAGE} from '../src/plugins/serviceLinks/package.js';


const url='https://quota.fixture.example.com/usage?token=synthetic-private-token-only';
const proxy='socks5://tester:proxy-private-password@relay.fixture.example.com:1080';

test('SOCKS5 uses validated destination and proxy addresses without a direct fallback',async()=>{
 const {loadUsage,parseSocks5}=await import('../src/plugins/serviceLinks/subscriptions.js');
 for(const bad of ['socks5://localhost','socks5://127.0.0.1:1080','socks5://10.0.0.1','http://proxy.example.com','socks5://proxy.example.com/path','socks5://%00:secret@proxy.example.com'])
  assert.equal(parseSocks5(bad),null);
 assert.equal(parseSocks5('socks5://93.184.215.14').port,1080);
 let requests=0,privateProxy=false;
 const dns=async(input)=>{
  const u=new URL(input);
  assert.equal(u.hostname,'cloudflare-dns.com','must never directly fetch subscription in SOCKS5 mode');
  const relay=u.searchParams.get('name')==='relay.fixture.example.com';
  return Response.json({Status:0,Answer:u.searchParams.get('type')==='A'?[{type:1,data:relay?(privateProxy?'10.0.0.1':'93.184.215.15'):'93.184.215.14'}]:[]});
 };
 const read=async({url:target,targetIp,proxy:route})=>{
  requests++;
  assert.equal(target.href,url);
  assert.equal(targetIp,'93.184.215.14');
  assert.deepEqual(route,{protocol:'socks5',hostname:'93.184.215.15',port:1080,username:'tester',password:'proxy-private-password'});
  return 'UPLOAD=1; download=2; total=99';
 };
 assert.equal((await loadUsage(new URL(url),dns,parseSocks5(proxy),read)).used,3);
 await assert.rejects(loadUsage(new URL(url),dns,parseSocks5(proxy),async()=>{throw Error('proxy down')}));
 privateProxy=true;
 await assert.rejects(loadUsage(new URL(url),dns,parseSocks5(proxy),read));
 assert.equal(requests,1);
});

test('admin saves an original URL and optional SOCKS5 without Worker settings',async t=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());
 const DB=await mf.getD1Database('DB');
 const env={DB,API_SECRET:'test-only'};
 const cfg={is_public:'true',turnstile_enabled:'false',jwt_secret:'u'.repeat(32)};
 await initDatabase(DB);
 await DB.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('site_options',?)").bind(JSON.stringify(cfg)).run();
 clearSiteSettingsCache();
 const token=await generateToken(env,cfg);
 const admin=(action,extra={},auth=true)=>worker.fetch(new Request('https://fixture.example.com/admin/api',{method:'POST',
  headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+token}:{})},
  body:JSON.stringify({action,...extra})}),env,{waitUntil(){}});
 const row=async()=>JSON.parse((await DB.prepare("SELECT value FROM settings WHERE key='plugin:service-links:policy'").first()).value);
 assert.equal((await admin('install_plugin',{manifest:JSON.stringify(SERVICE_LINKS_PACKAGE)})).status,200);
 assert.equal((await admin('set_service_links',{enabled:true})).status,200);
 await DB.prepare("UPDATE settings SET value=json_set(value,'$.subscriptions',json(?)) WHERE key='plugin:service-links:policy'")
  .bind(JSON.stringify({legacy:{autoHours:2,secret:'obsolete'}})).run();
 assert.deepEqual(await (await admin('list_link_subscriptions')).json(),{items:[]});
 assert.equal((await admin('set_link_subscription',{url},false)).status,401);
 assert.equal((await admin('set_link_subscription',{id:'legacy',url})).status,400);
 assert.equal((await admin('set_link_subscription',{url,userAgent:'unused'})).status,400);
 assert.equal((await admin('set_link_subscription',{url,proxy:'socks5://10.0.0.1'})).status,400);
 const saved=await admin('set_link_subscription',{url,proxy,autoHours:2});
 assert.equal(saved.status,200);
 const {items:[created]}=await saved.json();
 assert.equal(created.name,'quota.fixture.example.com');
 assert.equal(created.autoHours,2);
 assert.equal(created.hasProxy,true);
 const id=created.id;
 const {openSubscription}=await import('../src/plugins/serviceLinks/subscriptionSecrets.js');
 const stored=(await row()).urlSubscriptions[id];
 assert.equal(await openSubscription(env,id,stored.secret),url);
 assert.equal(await openSubscription(env,id,stored.proxySecret,'proxy'),proxy);
 await assert.rejects(openSubscription(env,id,stored.proxySecret));
 await assert.rejects(openSubscription(env,id+'0',stored.secret));
 for(const action of ['list_link_subscriptions','get_plugins','export_servers'])
  assert.doesNotMatch(await (await admin(action)).text(),/synthetic-private-token-only|proxy-private-password|relay\.fixture|obsolete|"secret"/);
 assert.equal((await admin('set_link_subscription',{id,name:'edited'})).status,200);
 assert.equal((await row()).urlSubscriptions[id].proxySecret,stored.proxySecret);
 assert.equal((await admin('set_link_subscription',{id,proxy:null})).status,200);
 assert.equal((await row()).urlSubscriptions[id].proxySecret,null);
 const originalFetch=globalThis.fetch;
 t.after(()=>{globalThis.fetch=originalFetch});
 let calls=0,success=true;
 globalThis.fetch=(input,options)=>{
  const u=new URL(input);
  if(u.hostname==='cloudflare-dns.com'){
   assert.equal(u.searchParams.get('name'),'quota.fixture.example.com');
   return Promise.resolve(Response.json({Status:0,Answer:u.searchParams.get('type')==='A'?[{type:1,data:'93.184.215.14'}]:[]}));
  }
  if(u.hostname==='quota.fixture.example.com'){
   assert.equal(input,url);
   assert.equal(options.method,'GET');
   assert.equal(options.redirect,'manual');
   assert.equal(options.headers,undefined);
   calls++;
   return Promise.resolve(success?new Response(null,{headers:{'subscription-userinfo':'upload=3;download=7;total=100'}}):
    new Response(null,{status:302,headers:{Location:'https://elsewhere.example.com/'}}));
  }
  assert.notEqual(u.hostname,'elsewhere.example.com');
  return originalFetch(input,options);
 };
 const refresh=()=>admin('refresh_link_subscription',{id});
 assert.equal((await refresh()).status,200);
 assert.equal((await row()).urlSubscriptions[id].stats.used,10);
 assert.equal((await refresh()).status,429);
 await DB.prepare("UPDATE settings SET value=json_set(value,?,0) WHERE key='plugin:service-links:policy'").bind('$.urlSubscriptions.'+id+'.attempt').run();
 success=false;
 assert.equal((await refresh()).status,502);
 assert.equal((await row()).urlSubscriptions[id].stats.used,10);
 const attempted=(await row()).urlSubscriptions[id].attempt;
 const {refreshDueLinkSubscriptions}=await import('../src/plugins/serviceLinks/subscriptions.js');
 await refreshDueLinkSubscriptions(env,attempted+2*3600000-1);
 assert.equal(calls,2);
 success=true;
 await Promise.all([refreshDueLinkSubscriptions(env,attempted+2*3600000),refreshDueLinkSubscriptions(env,attempted+2*3600000)]);
 assert.equal(calls,3);
 assert.equal((await admin('set_link_subscription',{id,url:url+'-new'})).status,200);
 assert.equal((await row()).urlSubscriptions[id].stats,undefined);
 assert.equal((await admin('remove_link_subscription',{id})).status,200);
 assert.equal((await row()).urlSubscriptions[id],undefined);
});
