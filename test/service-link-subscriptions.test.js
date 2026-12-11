import assert from 'node:assert/strict';
import test from 'node:test';
import {Miniflare} from 'miniflare';
import worker from '../src/index.js';
import {initDatabase} from '../src/database/schema.js';
import {generateToken} from '../src/middleware/auth.js';
import {clearSiteSettingsCache} from '../src/utils/settings.js';
import {SERVICE_LINKS_PACKAGE} from '../src/plugins/serviceLinks/package.js';

test('managed subscription links stay private and proxy refresh never falls back to direct',async t=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());
 const DB=await mf.getD1Database('DB');
 const env={DB,API_SECRET:'test-only',
  FABLE_LINK_SUBSCRIPTION_KEY:Buffer.alloc(32,42).toString('base64'),FABLE_LINK_SUBSCRIPTION_HOSTS:'quota.fixture.example.com',
  FABLE_LINK_SUBSCRIPTIONS:JSON.stringify({old:'https://quota.fixture.example.com/legacy'}),
  FABLE_LINK_SUBSCRIPTION_RELAY_URL:'https://relay.fixture.example.com/subscription',
  FABLE_LINK_SUBSCRIPTION_RELAY_TOKEN:'test-relay-secret-not-a-real-key-0001-0001'};
 const cfg={is_public:'true',turnstile_enabled:'false',jwt_secret:'u'.repeat(32)};
 await initDatabase(DB);
 await DB.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('site_options',?)").bind(JSON.stringify(cfg)).run();
 clearSiteSettingsCache();
 const token=await generateToken(env,cfg);
 const admin=(action,extra={},auth=true)=>worker.fetch(new Request('https://fixture.example.com/admin/api',{method:'POST',
  headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+token}:{})},
  body:JSON.stringify({action,...extra})}),env,{waitUntil(){}});
 const url='https://quota.fixture.example.com/usage?token=synthetic-private-token-only';
 const row=async()=>JSON.parse((await DB.prepare("SELECT value FROM settings WHERE key='plugin:service-links:policy'").first()).value);
 assert.equal((await admin('install_plugin',{manifest:JSON.stringify(SERVICE_LINKS_PACKAGE)})).status,200);
 assert.equal((await admin('set_service_links',{enabled:true})).status,200);
 assert.equal((await admin('set_link_subscription',{name:'new',url,useProxy:true},false)).status,401);
 assert.equal((await admin('set_link_subscription',{name:'new',url:'https://other.example.com/usage',useProxy:true})).status,400);
 const alias=await admin('set_link_subscription',{id:'old',name:'legacy'});
 assert.equal(alias.status,200);
 assert.equal((await alias.json()).items[0].managed,false);
 env.FABLE_LINK_SUBSCRIPTION_RELAY_URL=undefined;
 assert.equal((await admin('set_link_subscription',{name:'new',url,useProxy:true})).status,409);
 env.FABLE_LINK_SUBSCRIPTION_RELAY_URL='https://relay.fixture.example.com/subscription';
 const saved=await admin('set_link_subscription',{name:'new',url,useProxy:true,autoHours:2});
 assert.equal(saved.status,200);
 const savedBody=await saved.json();
 assert.equal(savedBody.canAddUrl,true);
 assert.equal(savedBody.canProxy,true);
 const created=savedBody.items.find(i=>i.managed);
 assert.equal(created.useProxy,true);
 assert.equal(created.autoHours,2);
 const id=created.id;
 const {openSubscription}=await import('../src/plugins/serviceLinks/subscriptionSecrets.js');
 const stored=(await row()).subscriptions[id];
 assert.equal(await openSubscription(env,id,stored.secret),url);
 await assert.rejects(openSubscription(env,id+'0',stored.secret));
 assert.doesNotMatch(JSON.stringify(await row()),/synthetic-private-token-only|quota\.fixture/);
 for(const action of ['list_link_subscriptions','get_plugins','export_servers']){
  const res=await admin(action);
  assert.doesNotMatch(await res.text(),/synthetic-private-token-only|test-relay-secret|quota\.fixture|"secret"/);
 }
 const originalFetch=globalThis.fetch;
 t.after(()=>{globalThis.fetch=originalFetch});
 let calls=0;
 globalThis.fetch=(input,options)=>{
  if(String(input).startsWith('https://relay.fixture.example.com/')){
   assert.equal(input,env.FABLE_LINK_SUBSCRIPTION_RELAY_URL);
   assert.equal(options.redirect,'manual');
   assert.equal(options.headers.Authorization,'Bearer '+env.FABLE_LINK_SUBSCRIPTION_RELAY_TOKEN);
   assert.deepEqual(JSON.parse(options.body),{url});
   calls++;
   return Promise.resolve(calls===1?new Response(null,{headers:{'subscription-userinfo':'upload=3;download=7;total=100'}}):
    new Response(null,{status:302,headers:{Location:url}}));
  }
  assert.doesNotMatch(String(input),/quota\.fixture|cloudflare-dns/);
  return originalFetch(input,options);
 };
 const refresh=()=>admin('refresh_link_subscription',{id});
 assert.equal((await refresh()).status,200);
 assert.equal((await row()).subscriptions[id].stats.used,10);
 const reset=async()=>DB.prepare("UPDATE settings SET value=json_set(value,?,0) WHERE key='plugin:service-links:policy'").bind('$.subscriptions.'+id+'.attempt').run();
 await reset();
 assert.equal((await refresh()).status,502);
 assert.equal((await row()).subscriptions[id].stats.used,10);
 assert.equal(calls,2);
 const {refreshDueLinkSubscriptions}=await import('../src/plugins/serviceLinks/subscriptions.js');
 const attempted=(await row()).subscriptions[id].attempt;
 await refreshDueLinkSubscriptions(env,attempted+2*3600000-1);
 assert.equal(calls,2);
 await Promise.all([refreshDueLinkSubscriptions(env,attempted+2*3600000),refreshDueLinkSubscriptions(env,attempted+2*3600000)]);
 assert.equal(calls,3,'the due job reserves a single proxied attempt');
 assert.equal((await row()).subscriptions[id].stats.used,10);
 env.FABLE_LINK_SUBSCRIPTION_RELAY_URL=undefined;
 await reset();
 assert.equal((await refresh()).status,409);
 await refreshDueLinkSubscriptions(env,attempted+4*3600000);
 assert.equal(calls,3);
 const replacement=await admin('set_link_subscription',{id,name:'replaced',url:url+'-new',useProxy:false});
 assert.equal(replacement.status,200);
 const changed=(await row()).subscriptions[id];
 assert.equal(changed.stats,undefined);
 assert.equal(await openSubscription(env,id,changed.secret),url+'-new');
 assert.equal((await admin('remove_link_subscription',{id})).status,200);
 assert.equal((await row()).subscriptions[id],undefined);
});
