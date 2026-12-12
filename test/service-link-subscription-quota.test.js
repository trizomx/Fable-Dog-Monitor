import assert from 'node:assert/strict';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { initDatabase } from '../src/database/schema.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';
import { generateToken } from '../src/middleware/auth.js';
import { clearSiteSettingsCache } from '../src/utils/settings.js';
import { SERVICE_LINKS_PACKAGE } from '../src/plugins/serviceLinks/package.js';
import { KOMARI_COMPAT_PACKAGE } from '../src/plugins/komariCompat/package.js';
import { advanceSubscriptionQuotas,parseSubscriptionCard,subscriptionOptions } from '../src/plugins/serviceLinks/subscriptionQuota.js';

test('subscription binding rejects duplicate nodes, non-subscription IDs and invalid multipliers',()=>{
 const id='p_'+'a'.repeat(32),node='10000000-0000-4000-8000-000000000001';
 assert.deepEqual(parseSubscriptionCard({subscriptionId:''}),{});
 assert.equal(parseSubscriptionCard({subscriptionId:'unknown'}),null);
 assert.equal(parseSubscriptionCard({subscriptionId:id,estimateNodes:[node,node]}),null);
 assert.equal(parseSubscriptionCard({subscriptionId:id,estimateMultiplier:0}),null);
 assert.equal(parseSubscriptionCard({subscriptionId:id,estimateMultiplier:Infinity}),null);
 assert.equal(parseSubscriptionCard({subscriptionId:id,estimateDirection:'none'}),null);
 const source={urlSubscriptions:{[id]:{name:'private-source-name'}}};
 assert.equal(subscriptionOptions(source,id),null);
 const old={nodeId:node,subscriptionId:id,estimateNodes:[node]};
 assert.deepEqual(subscriptionOptions({...source,cards:[old]},id),{
  subscriptionId:id,name:'订阅',published:true,estimateNodes:[node],estimateEnabled:true,estimateDirection:'both',
  estimateMultiplier:1,allowPartialOnline:false,showSubscriptionDetails:false,legacyNodeId:node
 });
 assert.equal(subscriptionOptions({...source,cards:[old,{...old,nodeId:'10000000-0000-4000-8000-000000000002'}]},id),null);

});

test('card quota calibrates with provider headers, tracks linked deltas and never publishes private counters',async t=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());
 const DB=await mf.getD1Database('DB'), env={DB,API_SECRET:'quota-fixture-only'};
 await initDatabase(DB);clearSiteSettingsCache();
 let now=Math.floor(Date.now()/1000)*1000;
 t.mock.method(Date,'now',()=>now);
 const cfg={is_public:'true',jwt_secret:'j'.repeat(40),show_tf:'true',show_expire:'true'};
 await DB.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('site_options',?)").bind(JSON.stringify(cfg)).run();
 const auth=await generateToken(env,cfg);
 const call=(url,args)=>worker.fetch(new Request('https://local.example'+url,args),env,{waitUntil(){}});
 const admin=(action,extra={},token=auth)=>call('/admin/api',{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify({action,...extra})});
 const [one,two]=[1,2].map(i=>'10000000-0000-4000-8000-00000000000'+i);
 for(const [id,i] of [[one,1],[two,2]])await DB.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id,report_interval) VALUES(?,?,'0',?,60)").bind(id,'Node '+i,i).run();
 const samples=(id,rx,tx,at=now)=>DB.prepare('INSERT INTO metrics_history(id,server_id,timestamp,net_rx,net_tx) VALUES(?,?,?,?,?)')
  .bind(buildHistoryId(id===one?1:2,at),id,at,rx,tx).run();
 for(const manifest of [SERVICE_LINKS_PACKAGE,KOMARI_COMPAT_PACKAGE])assert.equal((await admin('install_plugin',{manifest:JSON.stringify(manifest)})).status,200);
 assert.equal((await admin('set_komari_compat',{enabled:true,allowAnyIp:true})).status,200);
 const saved=await admin('set_link_subscription',{name:'Admin source',url:'https://quota.example.net/clash?token=fixture-private-token'});
 assert.equal(saved.status,200);
 const id=(await saved.json()).items[0].id;
 const binding={published:true,name:'Standalone fixture',estimateNodes:[one,two],estimateDirection:'up',estimateMultiplier:2,
  showSubscriptionDetails:true,estimateEnabled:true,allowPartialOnline:false};
 assert.equal((await admin('set_service_links',{enabled:true,cards:[{nodeId:one}]})).status,200);
 const configure=card=>admin('set_link_subscription',{id,card});
 let peek;
 const entries=async(query='&pools=1&subscriptions=1')=>{
  const r=await call('/compat/komari/api/nodes?view=service-links'+query);
  assert.equal(r.status,200);
  peek=await r.text();
  return JSON.parse(peek).data;
 };
 const publicCard=async()=> (await entries()).find(e=>e.kind==='subscription');
 assert.equal(await publicCard(),undefined,'private saved subscription stays private');
 assert.equal((await configure({...binding,estimateNodes:[],estimateEnabled:false})).status,200);
 assert.deepEqual((await publicCard()).serviceNodeIds,[]);
 assert.deepEqual((await publicCard()).subscription,{available:false});
 assert.equal((await entries('&pools=1')).length,1,'old theme receives only usual service entries');
 assert.equal((await entries())[0].subscription,undefined,'ordinary service quota is independent');
 assert.equal((await admin('set_service_links',{cards:[]})).status,200);
 const cfgView=await (await call('/api/config')).json();
 assert.equal(cfgView.features?.service_links?.enabled??cfgView.plugins?.service_links?.enabled,true,'subscription-only sites advertise the Services entry');
 assert.equal((await entries()).length,1);
 assert.equal((await configure(binding)).status,200);
 const fetchNative=globalThis.fetch;
 let head='upload=20; download=30; total=1000; expire='+Math.floor((now+864e5)/1000);
 t.mock.method(globalThis,'fetch',(input,options)=>{
  const u=new URL(typeof input==='string'?input:input.url||input);
  if(u.hostname==='cloudflare-dns.com')return Promise.resolve(Response.json({Status:0,Answer:u.searchParams.get('type')==='A'?[{type:1,data:'93.184.215.14'}]:[]}));
  if(u.hostname==='quota.example.net'){
   assert.equal(options.headers['User-Agent'],'Clash Verge');
   return Promise.resolve(new Response(null,head?{headers:{'Subscription-Userinfo':head}}:{}));
  }
  return fetchNative(input,options);
 });
 await samples(one,100,200);await samples(two,400,500);
 const refresh=()=>admin('refresh_link_subscription',{id});
 assert.equal((await refresh()).status,200);
 assert.equal((await publicCard()).subscription.remaining,950);
 now+=60000;await samples(one,120,210);await samples(two,410,520);
 await advanceSubscriptionQuotas(env,now);
 const projected=(await publicCard()).subscription;
 assert.equal(projected.remaining,890);
 assert.equal(projected.approximate,true);
 assert.equal(projected.incomplete,false);
 assert.deepEqual(projected.details,{officialUsed:50,estimatedIncrement:60,observedAt:now-60000});
 assert.doesNotMatch(peek,/fixture-private-token|Admin source|estimateState|subscriptionId|Node 2/);
 await advanceSubscriptionQuotas(env,now);
 assert.equal((await publicCard()).subscription.remaining,890);
 now+=60000;await samples(one,5,7);await samples(two,411,520);
 await advanceSubscriptionQuotas(env,now);
 assert.equal((await publicCard()).subscription.remaining,890);
 assert.equal((await publicCard()).subscription.incomplete,true);
 await DB.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").bind(two).run();
 assert.equal((await publicCard()).subscription.remaining,950);
 assert.equal((await configure(binding)).status,400);
 await advanceSubscriptionQuotas(env,now);
 await DB.prepare("UPDATE servers SET is_hidden='0' WHERE id=?").bind(two).run();
 now+=60000;await samples(one,8,9);await samples(two,415,525);
 await advanceSubscriptionQuotas(env,now);
 assert.equal((await publicCard()).subscription.remaining,886,'newly available node needs a new baseline');
 head=null;
 assert.equal((await refresh()).status,502);
 assert.equal((await publicCard()).subscription.remaining,886,'provider failure preserves both baselines');
 now+=60000;await samples(one,9,10);await samples(two,420,530);
 head='total=1000';
 const incomplete=await refresh();
 assert.equal(incomplete.status,502);
 assert.equal((await incomplete.json()).code,'subscription_incomplete_header');
 assert.equal((await publicCard()).subscription.remaining,886);
 now+=60000;await samples(one,11,12);await samples(two,430,540);
 head='upload=60; download=100; total=1000';
 assert.equal((await refresh()).status,200);
 assert.equal((await publicCard()).subscription.remaining,840,'successful refresh recalibrates, no double counting');
 const hideDetail={...binding,showSubscriptionDetails:false};
 assert.equal((await configure(hideDetail)).status,200);
 assert.equal((await publicCard()).subscription.details,undefined);
 now+=60000;await samples(one,21,22);await samples(two,433,543);
 await advanceSubscriptionQuotas(env,now);
 assert.equal((await publicCard()).subscription.remaining,814);
 assert.equal((await configure({...hideDetail,estimateDirection:'down',estimateMultiplier:1})).status,200);
 assert.equal((await publicCard()).subscription.remaining,814,'config edit leaves acknowledged usage and accrued estimate intact');
 now+=60000;await samples(one,23,32);await samples(two,438,553);
 await advanceSubscriptionQuotas(env,now);
 assert.equal((await publicCard()).subscription.remaining,807,'new direction starts only at new baseline');
 assert.equal((await configure({...hideDetail,estimateNodes:[],estimateEnabled:false})).status,200);
 assert.deepEqual((await publicCard()).serviceNodeIds,[]);
 assert.equal((await publicCard()).subscription.remaining,840,'no-linked-service card still displays the provider quota');

 await t.test('D1 picks the latest valid counters at the cutoff, even with a newer same-second report',async()=>{
  now+=60000;
  assert.equal((await configure({...binding,estimateNodes:[one],estimateDirection:'both',estimateMultiplier:1})).status,200);
  const expectEstimate=async(increment,incomplete)=>{
   const q=(await publicCard()).subscription;
   assert.equal(q.incomplete,incomplete);
   assert.equal(q.details.estimatedIncrement,increment);
   assert.equal(q.remaining,840-increment);
  };
  await samples(one,100,200,now-2000);
  await samples(one,101,202,now+500);
  assert.equal((await refresh()).status,200);
  await expectEstimate(0,false);

  now+=60000;
  await samples(one,110,230,now-6000);
  await samples(one,0,0,now-5000);
  await samples(one,null,240,now-4000);
  await samples(one,-1,240,now-3000);
  await samples(one,111,240.5,now-2000);
  await samples(one,112,Number.MAX_SAFE_INTEGER+1,now-1000);
  await samples(one,120,250,now+500);
  await advanceSubscriptionQuotas(env,now);
  await expectEstimate(40,false);
  now+=500;
  await advanceSubscriptionQuotas(env,now);
  await advanceSubscriptionQuotas(env,now);
  await expectEstimate(70,false);

  now+=150001; // A 60 s reporting interval allows a 150 s gap, not an unlimited fallback.
  await advanceSubscriptionQuotas(env,now);
  await expectEstimate(70,true);
  now+=60000;await samples(one,200,300);
  await advanceSubscriptionQuotas(env,now);
  await expectEstimate(70,true);
 });

 await DB.prepare("UPDATE settings SET value=json_set(value,'$.show_tf','false') WHERE key='site_options'").run();clearSiteSettingsCache();
 assert.deepEqual((await publicCard()).subscription,{available:false});
});
