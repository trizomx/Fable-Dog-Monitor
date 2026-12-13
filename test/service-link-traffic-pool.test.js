import assert from 'node:assert/strict';
import test from 'node:test';
import {Miniflare} from 'miniflare';
import worker from '../src/index.js';
import {initDatabase,pruneHistory} from '../src/database/schema.js';
import {buildHistoryId} from '../src/database/indexOptimization.js';
import {generateToken} from '../src/middleware/auth.js';
import {clearSiteSettingsCache} from '../src/utils/settings.js';
import {SERVICE_LINKS_PACKAGE} from '../src/plugins/serviceLinks/package.js';
import {KOMARI_COMPAT_PACKAGE} from '../src/plugins/komariCompat/package.js';
import {calendarMonth,poolSummary,normalizeTrafficPools,windowUsage,calculateTrafficPool,refreshDueTrafficPools,trafficPoolAdminActions,publicTrafficPools} from '../src/plugins/serviceLinks/trafficPool.js';
import {loadUsage,parseUserinfo} from '../src/plugins/serviceLinks/subscriptions.js';
const ids=['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'];
const pool={id:'00000000-0000-4000-8000-000000000003',name:'本地示例池',members:ids,cards:[ids[0]]};
const MIN=60000,G=1024**3,bill=Date.UTC(2026,10,15),next=Date.UTC(2026,11,15);
const now=Date.UTC(2026,11,1)-8*60*MIN+25*MIN,month=calendarMonth(now).start;
const monthEnd=calendarMonth(now).next;
const singleMonthly=30*G;
const otherMonthly=78*G;
const combinedMonthly=singleMonthly+otherMonthly;
const window=(quota,used,nextResetAt)=>({quota,used,remaining:quota-used,...(nextResetAt?{nextResetAt}:{})});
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
 const diagnostic={};
 assert.equal(windowUsage([row(5,110,210),row(26,120,260)],month+5*MIN,diagnostic),null);
 assert.deepEqual(diagnostic,{code:'sampleGap',from:month+5*MIN,to:month+26*MIN});
 const missing=[];
 assert.deepEqual(windowUsage([row(0,100,200),row(5,110,210),row(45,230,650),row(50,235,658)],month,null,missing),
  {rx:15,tx:18});
 assert.deepEqual(missing,[{from:month+5*MIN,to:month+45*MIN}]);
 assert.equal(windowUsage([row(-1,100,200),row(5,110,210),row(15,2,260)],month),null);
 assert.deepEqual(windowUsage([row(-1,100,200),row(5,110,210),row(15,2,3)],month),{rx:12,tx:13});
 assert.deepEqual(windowUsage([row(0,100,200),row(5,130,230)],month),{rx:30,tx:30});
 assert.deepEqual(windowUsage([row(0,100,200)],month),{rx:0,tx:0});
 assert.equal(windowUsage([row(-2,100,200),row(2,2,3)],month),null);
 assert.deepEqual(windowUsage([row(-2,100,200),row(2,120,240)],month),{rx:20,tx:40});
 const reboot={...row(10,2,250),boot_time:month+7*MIN};
 assert.deepEqual(windowUsage([row(0,10,100),row(5,20,110),reboot],month),{rx:12,tx:260});
 assert.equal(windowUsage([row(0,10,100),row(5,20,110),row(10,2,250)],month),null);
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
test('real plugin API: independent billing 350, cutoff-based natural month, quota 750 GiB',async t=>{
 const realNow=Date.now;Date.now=()=>now;t.after(()=>{Date.now=realNow});
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());const DB=await mf.getD1Database('DB'),env={DB,API_SECRET:'test-only'};
 await initDatabase(DB);const cfg={is_public:'true',turnstile_enabled:'false',jwt_secret:'s'.repeat(32),show_tf:'true'};
 await DB.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('site_options',?)").bind(JSON.stringify(cfg)).run();
 let token=await generateToken(env,cfg);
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
 assert.deepEqual((await contents())[0].pool,{available:true,remaining:150*G,nextResetAt:next,approximate:true,billingRatio:0.6,monthlyRatio:(250*G-singleMonthly)/(250*G)});
 assert.equal((await admin('refresh_link_traffic_pool',{id:single.id})).status,200);
 assert.equal((await admin('refresh_link_traffic_pool',{id:single.id},false)).status,401);
 await DB.prepare("UPDATE servers SET traffic_reset_time=NULL,traffic_reset_timezone=NULL WHERE id=?").bind(ids[0]).run();
 let refreshedSingle=await (await admin('refresh_link_traffic_pool',{id:single.id})).json();
 assert.equal(refreshedSingle.results[single.id].available,false);
 assert.deepEqual((await contents())[0].pool,{available:false,reason:'schedule',
  billingWindow:window(250*G,100*G),monthlyWindow:window(250*G,singleMonthly,monthEnd)});
 await DB.prepare("UPDATE servers SET traffic_reset_time='00:00:00',traffic_reset_timezone='UTC' WHERE id=?").bind(ids[0]).run();
 // Agent confirmed the next reset but the newest rule has not crossed it yet.
 const recur=`r1|months|${next/1000}|UTC|1`;
 await DB.prepare('UPDATE servers SET traffic_reset_recurrence=? WHERE id=?').bind(recur,ids[0]).run();
 await DB.prepare('UPDATE metrics_history SET traffic_reset_key=?,traffic_period_started_at_ms=0 WHERE server_id=?')
  .bind(recur,ids[0]).run();
 await admin('refresh_link_traffic_pool',{id:single.id});
 assert.equal((await contents())[0].pool.remaining,150*G);
 await DB.prepare('UPDATE servers SET traffic_reset_recurrence=NULL WHERE id=?').bind(ids[0]).run();
 await DB.prepare("UPDATE metrics_history SET traffic_reset_key='15|00:00:00|UTC',traffic_period_started_at_ms=? WHERE server_id=?")
  .bind(bill,ids[0]).run();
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
 assert.deepEqual(hiddenPool,{available:true,remaining:400*G,nextResetAt:next,approximate:true,billingRatio:400/750,monthlyRatio:(750*G-combinedMonthly)/(750*G)});
 assert.equal((await admin('set_link_traffic_pool_visibility',{showPoolDetails:true},false)).status,401);
 assert.equal((await admin('set_link_traffic_pool_visibility',{showPoolDetails:'true'})).status,400);
 assert.equal((await admin('set_link_traffic_pool_visibility',{showPoolDetails:true})).status,200);
 const cards=await contents(),s=cards[0].pool,d=s.details;
 assert.deepEqual([d.quota/G,d.billingUsed/G,d.monthlyUsed/G,s.remaining/G,d.used/G,d.locked/G,d.limiting,s.nextResetAt,s.approximate],[750,350,combinedMonthly/G,400,combinedMonthly/G,350-combinedMonthly/G,'billing',next,true],JSON.stringify(s));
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
 const knownPartial={available:false,reason:'history',billingWindow:window(750*G,350*G,next),
  lastKnownMonthlyWindow:{...window(750*G,combinedMonthly,monthEnd),asOf:month+24*MIN}};
 assert.deepEqual((await contents())[0].pool,knownPartial);
 assert.equal((await admin('set_link_traffic_pool_visibility',{showPoolDetails:true})).status,200);
 assert.deepEqual((await contents())[0].pool,{...knownPartial,showDetails:true});
 assert.equal((await admin('set_link_traffic_pool_visibility',{showPoolDetails:false})).status,200);
 const fix=(usageByNode,authorized=true)=>admin('set_link_traffic_pool_monthly_usage',{id:pool.id,usageByNode},authorized);
 const directions=[{id:ids[0],rx:80*G,tx:0},{id:ids[1],rx:0,tx:0}];
 const patch=(amount,authorized=true)=>fix(amount===null?null:[{...directions[0],rx:amount},directions[1]],authorized);
 assert.equal((await patch(80*G,false)).status,401);
 assert.equal((await patch(-1)).status,400);
 assert.equal((await fix([directions[0]])).status,400);
 assert.equal((await fix([directions[0],directions[0]])).status,400);
 assert.equal((await admin('set_link_traffic_pool_monthly_usage',{id:pool.id,usedBytes:80*G})).status,400);
 const corrected=(await (await patch(80*G)).json());
 assert.deepEqual(corrected.monthlyCorrections[pool.id],{directional:true});
 assert.equal(corrected.results[pool.id].monthlyUsed,80*G);
 assert.equal(corrected.results[pool.id].billingUsed,350*G);
 const later=month+26*MIN;
 await DB.prepare(`INSERT INTO metrics_history(id,server_id,timestamp,net_rx,net_tx,net_rx_monthly,net_tx_monthly,
  agent_version,traffic_reset_key,traffic_period_started_at_ms,traffic_next_reset_at_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
  .bind(buildHistoryId(1,later),ids[0],later,133*G,318*G,103*G,30*G,'1.1.5p','15|00:00:00|UTC',bill,next).run();
 Date.now=()=>later+1000;
 const correctedLater=(await (await admin('refresh_link_traffic_pool',{id:pool.id})).json()).results[pool.id];
 assert.equal(correctedLater.monthlyUsed,83*G);
 assert.equal(correctedLater.billingUsed,353*G);
 assert.deepEqual(correctedLater.monthlyByNode,[{id:ids[0],rx:83*G,tx:0},directions[1]]);
 assert.ok(!JSON.stringify((await contents())[0].pool).includes('monthlyByNode'));
 Date.now=()=>monthEnd+1000;
 token=await generateToken(env,cfg);
 assert.deepEqual((await (await admin('list_link_traffic_pools')).json()).monthlyCorrections,{});
 assert.equal((await contents())[0].pool.monthlyWindow,undefined);
 Date.now=()=>later+1000;
 token=await generateToken(env,cfg);
 assert.equal((await patch(null)).status,200);
 assert.deepEqual((await (await admin('list_link_traffic_pools')).json()).monthlyCorrections,{});
 await DB.prepare("UPDATE servers SET traffic_calc_type='max' WHERE id=?").bind(ids[0]).run();
 assert.equal((await admin('set_link_traffic_pools',{pools:[single]})).status,200);
 const maxCorrection=(await (await fix([{id:ids[0],rx:100*G,tx:80*G}])).json()).results[pool.id];
 assert.equal(maxCorrection.monthlyUsed,100*G);
 const moreTx=later+MIN;
 await DB.prepare(`INSERT INTO metrics_history(id,server_id,timestamp,net_rx,net_tx,net_rx_monthly,net_tx_monthly,
   agent_version,traffic_reset_key,traffic_period_started_at_ms,traffic_next_reset_at_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
   .bind(buildHistoryId(1,moreTx),ids[0],moreTx,133*G,328*G,103*G,40*G,'1.1.5p','15|00:00:00|UTC',bill,next).run();
 Date.now=()=>moreTx+1000;
 const afterTx=(await (await admin('refresh_link_traffic_pool',{id:pool.id})).json()).results[pool.id];
 assert.equal(afterTx.monthlyUsed,100*G); // Upload caught up to 90, max is still 100.
 assert.deepEqual(afterTx.monthlyByNode,[{id:ids[0],rx:100*G,tx:90*G}]);
 const key='$.trafficPools.monthlyCorrections.'+JSON.stringify(pool.id);
 const legacyPolicyRow=await DB.prepare("SELECT value FROM settings WHERE key='plugin:service-links:policy'").first();
 const legacy=JSON.parse(legacyPolicyRow.value).trafficPools.monthlyCorrections[pool.id];
 delete legacy.version;
 legacy.used=100*G;
 await DB.prepare("UPDATE settings SET value=json_set(value,?,json(?)) WHERE key='plugin:service-links:policy'")
   .bind(key,JSON.stringify(legacy)).run();
 const masked=(await contents())[0].pool;
 assert.equal(masked.available,false);
 assert.equal(masked.billingWindow.used,103*G);
 assert.equal(masked.monthlyWindow,undefined);
 assert.equal((await (await admin('refresh_link_traffic_pool',{id:pool.id})).json()).results[pool.id].correctionIssue,'directionRequired');
 await DB.prepare("UPDATE settings SET value=json_set(value,'$.show_tf','false') WHERE key='site_options'").run();clearSiteSettingsCache();
 assert.ok(!('pool' in (await contents())[0]));
});

test('a node registered mid-month starts at its first observed counters, not its lifetime bytes',async t=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());const db=await mf.getD1Database('DB');
 await (await import("../src/database/schema.js?first-pool-sample")).initDatabase(db);
 const n={id:ids[0],timestamp:month+12*MIN,history_partition_id:7,traffic_limit:250,traffic_calc_type:'dl',reset_day:15};
 await db.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id,timestamp) VALUES (?,'New','0',?,?)").bind(n.id,n.history_partition_id,n.timestamp).run();
 for(const [at,raw,bill] of [[month+14*MIN,900*G,0],[month+16*MIN,910*G,10*G]]){
  await db.prepare('INSERT INTO metrics_history(id,server_id,timestamp,net_rx,net_tx,net_rx_monthly,net_tx_monthly) VALUES (?,?,?,?,?,?,?)')
   .bind(buildHistoryId(7,at),n.id,at,raw,300*G,bill,0).run();
  const v=await calculateTrafficPool(db,{members:[n.id]},new Map([[n.id,n]]),at+1000);
  assert.deepEqual(v.billingWindow,window(250*G,bill));
  assert.deepEqual(v.monthlyWindow,window(250*G,bill,monthEnd));
 }
});

test('raw neighboring samples prevent false gaps from ten-minute downsampling',async t=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());const db=await mf.getD1Database('DB');
 await (await import("../src/database/schema.js?pool-neighbor-gap")).initDatabase(db);
 const n={id:ids[0],timestamp:month-60*MIN,history_partition_id:7,traffic_limit:250,traffic_calc_type:'dl',reset_day:15};
 await db.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id,timestamp) VALUES (?,'Existing','0',?,?)").bind(n.id,n.history_partition_id,n.timestamp).run();
 for(const [m,raw] of [[-1,100],[5,110],[20,120],[29,129]]){
  const at=month+m*MIN;
  await db.prepare('INSERT INTO metrics_history(id,server_id,timestamp,net_rx,net_tx,net_rx_monthly,net_tx_monthly) VALUES (?,?,?,?,?,?,?)')
   .bind(buildHistoryId(7,at),n.id,at,raw*G,300*G,0,0).run();
 }
 const v=await calculateTrafficPool(db,{members:[n.id]},new Map([[n.id,n]]),month+30*MIN);
 assert.deepEqual(v.monthlyWindow,window(250*G,29*G,monthEnd));
 assert.equal(v.monthlyGaps,undefined);
});

test('pruning keeps 31-day month boundary only for public pool members',async t=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());const db=await mf.getD1Database('DB');
 await (await import("../src/database/schema.js?pool-retention")).initDatabase(db);
 const endpoint=month+31*24*60*MIN-60*MIN;
 const prior=month-MIN,tooOld=endpoint-33*24*60*MIN;
 for(const [idx,id] of ids.entries()){
  await db.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id,timestamp) VALUES (?,'Node','0',?,?)").bind(id,idx+1,tooOld-MIN).run();
  for(const at of [tooOld,prior])await db.prepare('INSERT INTO metrics_history(id,server_id,timestamp) VALUES (?,?,?)').bind(buildHistoryId(idx+1,at),id,at).run();
 }
 await db.prepare("INSERT INTO settings(key,value) VALUES ('plugin:service-links:policy',?)")
  .bind(JSON.stringify({enabled:true,trafficPools:{pools:[{members:[ids[0]]}]}})).run();
 await pruneHistory(db,endpoint);
 assert.deepEqual((await db.prepare('SELECT server_id,timestamp FROM metrics_history').all()).results,[{server_id:ids[0],timestamp:prior}]);
});

test('scheduled pool snapshots: no manual initialization, globally leased, incremental, stale-safe and read-only',async t=>{
 const realNow=Date.now;
 t.after(()=>{Date.now=realNow});
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());
 const DB=await mf.getD1Database('DB'),env={DB};
 const key='plugin:service-links:policy';
 await (await import("../src/database/schema.js?pool-auto")).initDatabase(DB);
 await seed(DB);
 const one={...pool,members:[ids[0]]};
 const unbound={...pool,id:'00000000-0000-4000-8000-000000000004',members:[ids[1]],cards:[]};
 const config={enabled:false,cards:[{nodeId:ids[0]}],trafficPools:{revision:'initial',pools:[one,unbound],results:{}}};
 const row=async()=>((await DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first()).value);
 const saved=async()=>JSON.parse(await row()).trafficPools;
 await DB.prepare('INSERT INTO settings(key,value) VALUES (?,?)').bind(key,JSON.stringify(config)).run();
 const initial=await row();
 assert.equal(await refreshDueTrafficPools(env,now),false);
 assert.equal(await row(),initial);
 await DB.prepare("UPDATE settings SET value=json_set(value,'$.enabled',json('true')) WHERE key=?").bind(key).run();
 const before=await row();
 assert.deepEqual((await publicTrafficPools(DB,config.cards,now)).get(ids[0]),{available:false,reason:'refresh'});
 assert.equal(await row(),before);
 const attempts=await Promise.all([refreshDueTrafficPools(env,now),refreshDueTrafficPools(env,now)]);
 assert.deepEqual(attempts.sort(),[false,true]);
 let snapshots=(await saved()).results;
 assert.ok(!snapshots[unbound.id]);
 assert.equal(snapshots[one.id].result.remaining,150*G);
 assert.ok(snapshots[one.id].checkpoints[ids[0]]);
 const newPoint=month+34*MIN;
 const write=async (id,part,at,rx,used)=>DB.prepare(`INSERT INTO metrics_history(id,server_id,timestamp,net_rx,net_tx,net_rx_monthly,net_tx_monthly,
   agent_version,traffic_reset_key,traffic_period_started_at_ms,traffic_next_reset_at_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
   .bind(buildHistoryId(part,at),id,at,rx*G,(part===1?318:378)*G,used*G,30*G,'1.1.5p','15|00:00:00|UTC',bill,next).run();
 await write(ids[0],1,newPoint,140,110);
 await write(ids[1],2,newPoint,170,250);
 assert.equal(await refreshDueTrafficPools(env,now+10*MIN),true);
 snapshots=(await saved()).results;
 assert.equal(snapshots[one.id].result.monthlyUsed,40*G);
 assert.equal(snapshots[one.id].result.billingUsed,110*G);
 assert.equal(snapshots[one.id].result.remaining,140*G);
 // Stale member doesn't erase an otherwise compatible still-valid balance.
 assert.equal(await refreshDueTrafficPools(env,now+20*MIN),true);
 const stale=(await saved()).results[one.id];
 assert.equal(stale.result.available,false);
 assert.equal(stale.result.reason,'freshness');
 assert.deepEqual(stale.lastGoodMonthly,{...window(250*G,40*G,monthEnd),asOf:newPoint});
 const pausedView=(await publicTrafficPools(DB,config.cards,now+20*MIN)).get(ids[0]);
 assert.equal(pausedView.remaining,undefined);
 assert.equal(pausedView.lastKnownMonthlyWindow.used,40*G);
 assert.equal(await refreshDueTrafficPools(env,now+21*MIN),false);
 assert.equal((await publicTrafficPools(DB,config.cards,next+1)).get(ids[0]).available,false);
 // Configuration flips while a refresh is in progress. Stopped operation
 // cannot write to the new revision. Production settings/correction clears
 // the operation in the same atomic D1 update.
 Date.now=()=>now+22*MIN;
 let resume, reached;
 const locked=new Promise(r=>{reached=r}), proceed=new Promise(r=>{resume=r});
 const heldDB={prepare(query){
   if(!query.includes('SELECT id,traffic_limit'))return DB.prepare(query);
   return {bind:(...args)=>({all:async()=>{reached();await proceed;return DB.prepare(query).bind(...args).all();}})};
 }};
 const pending=refreshDueTrafficPools({DB:heldDB},Date.now());
 await locked;
 const replacement={...pool,members:ids};
 const response=await trafficPoolAdminActions.set_link_traffic_pools({env,data:{action:'set_link_traffic_pools',pools:[replacement]}});
 assert.equal(response.status,200);
 resume();
 assert.equal(await pending,false);
 assert.deepEqual((await saved()).results,{});
 // No old provider/monthly values are re-used after member set changes.
 assert.equal(await refreshDueTrafficPools(env,now+23*MIN),true);
 assert.equal((await saved()).results[pool.id].result.reason,'freshness');
 // Seed two members for a healthy cold multi-node computation.
 const restart=month+44*MIN;
 await write(ids[0],1,restart,147,117);
 await write(ids[1],2,restart,179,259);
 assert.equal(await refreshDueTrafficPools(env,now+25*MIN),true);
 assert.equal((await saved()).results[pool.id].result.available,true);
 assert.equal((await saved()).results[pool.id].result.billingUsed,376*G);
 // A real administrator correction supersedes a refresh holding the old
 // correction. Even the already-started calculation cannot overwrite it.
 await write(ids[0],1,month+54*MIN,150,120);
 await write(ids[1],2,month+54*MIN,182,262);
 Date.now=()=>now+35*MIN;
 let unblockCorrection, startedCorrection;
 const correctionStarted=new Promise(r=>{startedCorrection=r});
 const correctionUnblocked=new Promise(r=>{unblockCorrection=r});
 const correctionDB={prepare(query){
   if(!query.includes('SELECT id,traffic_limit'))return DB.prepare(query);
   return {bind:(...args)=>({all:async()=>{startedCorrection();await correctionUnblocked;return DB.prepare(query).bind(...args).all();}})};
 }};
 const correcting=refreshDueTrafficPools({DB:correctionDB},Date.now());
 await correctionStarted;
 const correction=await trafficPoolAdminActions.set_link_traffic_pool_monthly_usage({env,data:{action:'set_link_traffic_pool_monthly_usage',
  id:pool.id,usageByNode:[{id:ids[0],rx:20*G,tx:0},{id:ids[1],rx:10*G,tx:0}]}});
 assert.equal(correction.status,200);
 unblockCorrection();
 assert.equal(await correcting,false);
 assert.equal((await saved()).results[pool.id].result.monthlyUsed,30*G);
 await DB.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('site_options',?)")
  .bind(JSON.stringify({show_tf:'true',public_notice_enabled:'true'})).run();
 // Post-correction gap: omit just the unknown increment, keep correction and resume from first report.
 const afterGap=month+76*MIN;
 await write(ids[0],1,afterGap,153,123);
 await write(ids[1],2,afterGap,185,265);
 assert.equal(await refreshDueTrafficPools(env,afterGap+MIN),true);
 const mixed=(await publicTrafficPools(DB,config.cards,afterGap+MIN)).get(ids[0]);
 assert.equal(mixed.available,true);
 assert.equal(mixed.monthlyHasGaps,true);
 assert.equal(mixed.monthlyRatio,720/750);
 assert.equal(mixed.billingRatio,362/750);
 const incomplete=(await saved()).results[pool.id];
 const gap={from:month+54*MIN,to:afterGap};
 assert.deepEqual(incomplete.result.monthlyGaps,[gap]);
 const notices=async()=>(await DB.prepare("SELECT detail FROM fable_notice_events WHERE kind='traffic_pool_gap'").all()).results
  .map(row=>JSON.parse(row.detail));
 assert.deepEqual(await notices(),[{gap_from:gap.from,gap_to:gap.to}]);
 assert.deepEqual(incomplete.lastGoodMonthly,{...window(750*G,30*G,monthEnd),asOf:month+54*MIN});
 const later=afterGap+11*MIN;
 await write(ids[0],1,later,155,125);
 await write(ids[1],2,later,187,267);
 assert.equal(await refreshDueTrafficPools(env,later+MIN),true);
 const resumed=(await saved()).results[pool.id].result;
 assert.equal(resumed.monthlyUsed,34*G);
 assert.equal(resumed.billingUsed,392*G);
 assert.deepEqual(resumed.monthlyGaps,[gap]);
 assert.deepEqual(await notices(),[{gap_from:gap.from,gap_to:gap.to}]);
 assert.equal(resumed.approximate,true);
 const pastPublicAge=afterGap+25*60*MIN;
 assert.equal(await refreshDueTrafficPools(env,pastPublicAge),true);
 assert.equal((await publicTrafficPools(DB,config.cards,pastPublicAge)).get(ids[0]).lastKnownMonthlyWindow,undefined);
 Date.now=()=>pastPublicAge;
 let adminView=await (await trafficPoolAdminActions.list_link_traffic_pools({env,data:{action:'list_link_traffic_pools'}})).json();
 assert.deepEqual(adminView.results[pool.id].lastKnownMonthlyWindow,incomplete.lastGoodMonthly);
 await DB.prepare('UPDATE servers SET "interface"=? WHERE id=?').bind('changed',ids[0]).run();
 assert.equal((await publicTrafficPools(DB,config.cards,afterGap+MIN)).get(ids[0]).lastKnownMonthlyWindow,undefined);
 adminView=await (await trafficPoolAdminActions.list_link_traffic_pools({env,data:{action:'list_link_traffic_pools'}})).json();
 assert.equal(adminView.results[pool.id].lastKnownMonthlyWindow,undefined);
 await DB.prepare('UPDATE servers SET "interface"=NULL WHERE id=?').bind(ids[0]).run();
 const rolled=monthEnd+MIN;
 const rolledPublic=(await publicTrafficPools(DB,config.cards,rolled)).get(ids[0]);
 assert.equal(rolledPublic.available,false);
 assert.equal(rolledPublic.lastKnownMonthlyWindow,undefined);
 assert.equal(await refreshDueTrafficPools(env,rolled),true);
 assert.equal((await saved()).results[pool.id].monthStart,monthEnd);
});
