import assert from 'node:assert/strict';
import test from 'node:test';
import {Miniflare} from 'miniflare';
import worker from '../src/index.js';
import {initDatabase} from '../src/database/schema.js';
import {buildHistoryId} from '../src/database/indexOptimization.js';
import {generateToken} from '../src/middleware/auth.js';
import {clearSiteSettingsCache} from '../src/utils/settings.js';
import {SERVICE_LINKS_PACKAGE} from '../src/plugins/serviceLinks/package.js';
import {KOMARI_COMPAT_PACKAGE} from '../src/plugins/komariCompat/package.js';
import {calendarMonth,poolSummary,normalizeTrafficPools,windowUsage} from '../src/plugins/serviceLinks/trafficPool.js';
import {loadUsage,parseUserinfo} from '../src/plugins/serviceLinks/subscriptions.js';
const ids=['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'];
const pool={id:'00000000-0000-4000-8000-000000000003',name:'本地示例池',members:ids,cards:[ids[0]]};
const MIN=60000,G=1024**3,bill=Date.UTC(2026,10,15),next=Date.UTC(2026,11,15);
const now=Date.UTC(2026,11,1)-8*60*MIN+25*MIN,month=calendarMonth(now).start;
async function seed(DB){
 for(const [i,n] of ids.entries()){
  await DB.prepare(`INSERT INTO servers(id,name,is_hidden,history_partition_id,timestamp,traffic_limit,traffic_calc_type,
    reset_day,traffic_reset_time,traffic_reset_timezone) VALUES (?,?, '0',?,?,?,?,15,'00:00:00','UTC')`)
   .bind(n,i===0?'上海 → 东京':'新加坡备用',i+1,bill-MIN,i===0?250:500,i===0?'dl':'max').run();
  for(const [j,m] of [-1,5,14,24].entries()){
   const at=month+m*MIN;
   await DB.prepare(`INSERT INTO metrics_history(id,server_id,timestamp,net_rx,net_tx,net_rx_monthly,net_tx_monthly,
     agent_version,traffic_reset_key,traffic_period_started_at_ms,traffic_next_reset_at_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(buildHistoryId(i+1,at),n,at,G*(100+j*(i===0?10:20)),G*(300+j*(i===0?6:26)),G*(i===0?100:240),G*(i===0?30:250),
    '1.1.5p','15|00:00:00|UTC',bill,next).run();
  }
 }
}
test('limits, gaps, resets, and distinct two-period balances',()=>{
 assert.equal(normalizeTrafficPools([{...pool,members:[ids[0],ids[0]]}]),null);
 const row=(m,r,t)=>({timestamp:month+m*MIN,net_rx:r,net_tx:t});
 assert.equal(windowUsage([row(-1,100,200),row(5,110,210),row(45,120,260)],month),null);
 assert.equal(windowUsage([row(-1,100,200),row(5,110,210),row(15,2,260)],month),null);
 assert.deepEqual(windowUsage([row(-1,100,200),row(5,110,210),row(15,2,3)],month),{rx:12,tx:13});
 const s=poolSummary(100,80,30,3,2,false,1);
 assert.deepEqual([s.used,s.locked,s.remaining,s.limiting,s.nextResetAt],[30,50,20,'billing',3]);
});
test('quota transport reads headers only and never follows a redirect or makes a private request',async()=>{
 assert.equal(parseUserinfo('upload=-1; download=0'),null);
 assert.equal(parseUserinfo('upload=0; download=1; download=1'),null);
 const endpoint=new URL('https://quota.fixture.example.com/usage?token=synthetic');
 let calls=0;
 const net=(address,provider)=>async (s,o)=>{
  const u=new URL(s);
  if(u.hostname==='cloudflare-dns.com')return Response.json({Status:0, Answer:u.searchParams.get('type')==='A'?[{type:1,data:address}]:[]});
  assert.equal(o.redirect,'manual');calls++;return provider(o);
 };
 await assert.rejects(loadUsage(endpoint,net('169.254.169.254',()=>Response.json({}))));assert.equal(calls,0);
 await assert.rejects(loadUsage(endpoint,net('93.184.216.34',()=>new Response(null,{status:302,headers:{Location:endpoint.href}}))));assert.equal(calls,1);
 const stats=await loadUsage(endpoint,net('93.184.216.34',()=>new Response(null,{headers:{'subscription-userinfo':'upload=12;download=18;total=100;expire=1900000000'}})));
 assert.equal(stats.used,30);
});
test('real plugin API: independent billing 350, natural month 108, quota 750 GiB',async t=>{
 const realNow=Date.now;Date.now=()=>now;t.after(()=>{Date.now=realNow});
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());const DB=await mf.getD1Database('DB'),env={DB,API_SECRET:'test-only'};
 await initDatabase(DB);const cfg={is_public:'true',turnstile_enabled:'false',jwt_secret:'s'.repeat(32),show_tf:'true'};
 await DB.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('site_options',?)").bind(JSON.stringify(cfg)).run();
 const token=await generateToken(env,cfg);
 const req=(p,o)=>worker.fetch(new Request('https://dashboard.fixture.example'+p,o),env,{waitUntil(){}});
 const admin=(action,extra={},authenticated=true)=>req('/admin/api',{method:'POST',body:JSON.stringify({action,...extra}),
   headers:{'Content-Type':'application/json',...(authenticated?{Authorization:'Bearer '+token}:{})}});
 const path='/compat/komari/api/nodes?view=service-links';
 const contents=async p=>(await (await req(p??path+'&pools=1')).json()).data;
 await seed(DB);
 for(const pkg of [KOMARI_COMPAT_PACKAGE,SERVICE_LINKS_PACKAGE])assert.equal((await admin('install_plugin',{manifest:JSON.stringify(pkg)})).status,200);
 assert.equal((await admin('set_komari_compat',{enabled:true,allowAnyIp:true})).status,200);
 const task=(await (await admin('monitorSave',{task:{name:'出口 TCP',kind:'tcp',target:'example.com:443',interval_seconds:60,timeout_seconds:5,enabled:true,node_ids:[ids[0]]}})).json()).task;
 assert.ok(task?.id);
 assert.equal((await admin('set_service_links',{enabled:true,showChecks:true,cards:[
   {nodeId:ids[0],checks:[{nodeId:ids[0],taskId:task.id}]},{nodeId:ids[1]},
 ]})).status,200);
 const reported=await req('/update/monitors',{method:'POST',body:JSON.stringify({schema:1,results:[
  {id:task.id,revision:1,checked_at:now,ok:true,latency_ms:43,code:'ok'},
 ]}),headers:{Authorization:'Bearer '+env.API_SECRET,'X-Server-ID':ids[0],'Content-Type':'application/json'}});
 assert.equal((await reported.json()).accepted.length,1);
 assert.equal((await admin('list_link_traffic_pools',{},false)).status,401);
 const single={...pool,members:[ids[0]]};
 assert.equal((await admin('set_link_traffic_pools',{pools:[single]})).status,200);
 assert.deepEqual((await contents())[0].pool,{available:false,reason:'refresh'});
 assert.equal((await admin('refresh_link_traffic_pool',{id:single.id})).status,200);
 assert.deepEqual((await contents())[0].pool,{available:true,remaining:150*G,nextResetAt:next,approximate:true,billingRatio:0.6,monthlyRatio:0.88});
 assert.equal((await admin('refresh_link_traffic_pool',{id:single.id})).status,200);
 assert.equal((await admin('refresh_link_traffic_pool',{id:single.id},false)).status,401);
 await DB.prepare("UPDATE servers SET traffic_reset_time=NULL,traffic_reset_timezone=NULL WHERE id=?").bind(ids[0]).run();
 let refreshedSingle=await (await admin('refresh_link_traffic_pool',{id:single.id})).json();
 assert.deepEqual(refreshedSingle.results[single.id],{available:false,reason:'schedule',scheduleIssue:'notConfigured'});
 assert.deepEqual((await contents())[0].pool,{available:false,reason:'schedule'});
 await DB.prepare("UPDATE servers SET traffic_reset_time='01:00:00',traffic_reset_timezone='UTC' WHERE id=?").bind(ids[0]).run();
 refreshedSingle=await (await admin('refresh_link_traffic_pool',{id:single.id})).json();
 assert.deepEqual(refreshedSingle.results[single.id],{available:false,reason:'schedule',scheduleIssue:'notConfirmed'});
 await DB.prepare("UPDATE servers SET traffic_reset_time='00:00:00' WHERE id=?").bind(ids[0]).run();
 const other={...single,id:'00000000-0000-4000-8000-000000000004',cards:[]};
 assert.equal((await admin('set_link_traffic_pools',{pools:[single,other]})).status,400);
 const separate={...other,members:[ids[1]]};
 assert.equal((await admin('set_link_traffic_pools',{pools:[single,separate]})).status,200);
 const parallel=await Promise.all([single,separate].map(item=>admin('refresh_link_traffic_pool',{id:item.id})));
 assert.deepEqual(parallel.map(r=>r.status),[200,200]);
 const refreshedPools=await (await admin('list_link_traffic_pools')).json();
 assert.ok(refreshedPools.results[single.id]?.available);
 assert.ok(refreshedPools.results[separate.id]?.available);
 assert.equal((await admin('set_link_traffic_pools',{pools:[{...single,members:[]}]})).status,400);
 // The same pool can be expanded later. The old one-member balance must not
 // be reused after adding another member; the two-member case below refreshes it.
 assert.equal((await admin('set_link_traffic_pools',{pools:[pool]})).status,200);
 assert.deepEqual((await contents())[0].pool,{available:false,reason:'refresh'});
 const refreshed=await admin('refresh_link_traffic_pool',{id:pool.id});assert.equal(refreshed.status,200);
 const hidden=await contents(), hiddenPool=hidden[0].pool;
 assert.deepEqual(hiddenPool,{available:true,remaining:400*G,nextResetAt:next,approximate:true,billingRatio:400/750,monthlyRatio:642/750});
 assert.equal((await admin('set_link_traffic_pool_visibility',{showPoolDetails:true},false)).status,401);
 assert.equal((await admin('set_link_traffic_pool_visibility',{showPoolDetails:'true'})).status,400);
 assert.equal((await admin('set_link_traffic_pool_visibility',{showPoolDetails:true})).status,200);
 const cards=await contents(),s=cards[0].pool,d=s.details;
 assert.deepEqual([d.quota/G,d.billingUsed/G,d.monthlyUsed/G,s.remaining/G,d.used/G,d.locked/G,d.limiting,s.nextResetAt,s.approximate],[750,350,108,400,108,242,'billing',next,true],JSON.stringify(s));
 const combined=(await contents(path+'&checks=2&pools=1'))[0];
 assert.deepEqual(combined.pool,s);
 assert.deepEqual(combined.presentation,{warning:null,sourceOffline:false,checks:[{nodeName:'上海 → 东京',taskName:'出口 TCP',latencyMs:43}]});
 assert.ok(!('health' in combined));
 assert.equal((await admin('set_link_traffic_pool_visibility',{showPoolDetails:false})).status,200);
 assert.deepEqual((await contents())[0].pool,hiddenPool);
 assert.ok(!('pool' in cards[1]));assert.ok(!JSON.stringify(s).includes(ids[1]));assert.ok(!('pool' in (await contents(path))[0]));
 assert.ok((await contents('/compat/komari/api/nodes')).every(x=>!('pool'in x)));
 assert.equal((await admin('refresh_link_traffic_pool',{id:pool.id})).status,200);
 await DB.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").bind(ids[1]).run();
 assert.deepEqual((await contents())[0].pool,{available:false,reason:'members'});
 await DB.prepare("UPDATE servers SET is_hidden='0' WHERE id=?").bind(ids[1]).run();
 await DB.prepare("DELETE FROM metrics_history WHERE server_id=? AND timestamp<?").bind(ids[1],month).run();
 await admin('refresh_link_traffic_pool',{id:pool.id});
 assert.deepEqual((await contents())[0].pool,{available:false,reason:'history'});
 await DB.prepare("UPDATE settings SET value=json_set(value,'$.show_tf','false') WHERE key='site_options'").run();clearSiteSettingsCache();
 assert.ok(!('pool' in (await contents())[0]));
});
