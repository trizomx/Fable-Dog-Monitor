import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { initDatabase } from '../src/database/schema.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';
import { KOMARI_COMPAT_PACKAGE,KOMARI_NODES_PATH } from '../src/plugins/komariCompat/package.js';
import { SERVICE_LINKS_PACKAGE } from '../src/plugins/serviceLinks/package.js';
import { listMonitorPlan, pruneMonitorHistory, saveMonitorTask } from '../src/features/monitoring/store.js';

const scriptPath=process.env.FABLE_RELEASE_WORKER_BUNDLE;
test('release fixture: actual chain-card API with three active clients on local workerd/D1/DO', {skip:!scriptPath},async t=>{
  const now=Date.now(), from=Math.floor(now/3600000)*3600000-3600000;
  const mode={API_SECRET:'local-test-only',MONITOR_PACKED_FROM:String(from)};
  const mf=new Miniflare({scriptPath,modulesRoot:dirname(scriptPath),modules:true,
    compatibilityDate:'2024-12-01',compatibilityFlags:['nodejs_compat'],bindings:mode,
    d1Databases:['DB'],durableObjects:{MONITOR_BUFFER:{className:'MonitorBuffer',useSQLite:true},MONITOR_SNAPSHOT:{className:'MonitorSnapshot',useSQLite:true}}});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database('DB'), binding=await mf.getDurableObjectNamespace('MONITOR_BUFFER');
  const shared=await mf.getDurableObjectNamespace('MONITOR_SNAPSHOT');
  let hot=0, sharedReads=0, failHub=false, midRead=null;
  const env={DB,...mode,MONITOR_BUFFER:{idFromName:n=>binding.idFromName(n),get(n){
    const stub=binding.get(n);
    return {fetch:(url,opts)=>{if(new URL(url).pathname==='/latest') hot++; return stub.fetch(url,opts);}};
  }},MONITOR_SNAPSHOT:{idFromName:n=>shared.idFromName(n),get(n){
    const stub=shared.get(n);
    return {fetch:async(url,opts)=>{
      if(new URL(url).pathname==='/read'){
        sharedReads++;
        if(midRead) {const change=midRead;midRead=null;await change();}
        if(failHub)return new Response(null,{status:503});
      }
      return stub.fetch(url,opts);
    }};
  }}};
  await initDatabase(DB);
  const config={is_public:'true',jwt_secret:'p'.repeat(32),turnstile_enabled:'false'};
  await DB.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)').bind('site_options',JSON.stringify(config)).run();
  const nodes=Array.from({length:14},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
  const auth={Authorization:'Bearer '+await generateToken(env,config)};
  const req=(path,o)=>worker.fetch(new Request('https://fixture.invalid'+path,o),env,{waitUntil(){}});
  const post=(path,data,headers)=>req(path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  const admin=(action,p={})=>post('/admin/api',{action,...p},auth);
  for(const [i,n] of nodes.entries()) {
    await DB.prepare("INSERT INTO servers(id,name,is_hidden,timestamp,history_partition_id) VALUES (?,?,'0',?,?)").bind(n,'source '+i,now-1000,i+1).run();
    await DB.prepare('INSERT INTO metrics_history(id,server_id,timestamp) VALUES (?,?,?)').bind(buildHistoryId(i+1,now),n,now).run();
  }
  for(const manifest of [KOMARI_COMPAT_PACKAGE,SERVICE_LINKS_PACKAGE])
    assert.equal((await admin('install_plugin',{manifest:JSON.stringify(manifest)})).status,200);
  assert.equal((await admin('set_komari_compat',{enabled:true,allowAnyIp:true})).status,200);
  const definition={name:'TCP egress',kind:'tcp',target:'example.com:443',interval_seconds:60,timeout_seconds:5,enabled:true,node_ids:nodes};
  const taskResponse=await admin('monitorSave',{task:definition});
  assert.equal(taskResponse.status,200,await taskResponse.clone().text());
  const {task}=await taskResponse.json();
  const cards=nodes.map(nodeId=>({nodeId,checks:[{nodeId,taskId:task.id,latencyThresholdMs:500,lossThresholdPercent:10}]}));
  assert.equal((await admin('set_service_links',{enabled:true,cards,showChecks:true})).status,200);
  for(const node of nodes) {
    const response=await post('/update/monitors',{schema:1,results:[{id:task.id,revision:task.revision,checked_at:now-65_000,
      ok:true,code:'ok',latency_ms:19}]},{Authorization:'Bearer '+mode.API_SECRET,'X-Server-ID':node});
    assert.equal(response.status,200,await response.clone().text());
    assert.equal((await response.json()).accepted.length,1);
  }
  const path=KOMARI_NODES_PATH+'?view=service-links&checks=2';
  const results=await Promise.all(Array.from({length:3},()=>req(path)));
  for(const response of results){
    assert.equal(response.status,200,await response.clone().text());
    const {data}=await response.json();
    assert.equal(data.length,14);
    for(const card of data) assert.equal(card.presentation.checks[0].latencyMs,19);
  }
  assert.equal(hot,0);
  assert.equal(sharedReads,3);
  console.log('actual HTTP API: 3 concurrent pages, 14 fresh 19ms cards/page, '+sharedReads+' snapshot reads and zero per-node reads');
  const timedOut=await post('/update/monitors',{schema:1,results:[{id:task.id,revision:task.revision,
    checked_at:now,ok:false,code:'timeout',latency_ms:null}]},{Authorization:'Bearer '+mode.API_SECRET,'X-Server-ID':nodes[0]});
  assert.equal((await timedOut.json()).accepted.length,1);
  const afterTimeout=(await (await req(path)).json()).data;
  assert.equal(afterTimeout.find(card=>card.node.uuid===nodes[0]).presentation.warning,'bad');
  assert.ok(afterTimeout.filter(card=>card.node.uuid!==nodes[0]).every(card=>card.presentation.warning===null));
  assert.equal(sharedReads,4,'the new ratio reuses the existing shared snapshot');
  const sub=await admin('set_link_subscription',{url:'https://quota.fixture.example.com/synthetic',name:'offline fixture',card:{
    published:true,estimateEnabled:true,estimateNodes:[nodes[0]],allowPartialOnline:false,name:'Standalone subscription'
  }});
  assert.equal(sub.status,200,await sub.clone().text());
  const withSub=path+'&subscriptions=1';
  failHub=true;
  const outage=await req(withSub);
  assert.equal(outage.status,200,await outage.clone().text());
  const degraded=(await outage.json()).data;
  assert.equal(degraded.length,15);
  assert.ok(degraded.some(card=>card.kind==='subscription'));
  assert.ok(degraded.filter(card=>card.kind!=='subscription').every(card=>card.presentation.checks.every(check=>check.latencyMs===null)));
  assert.equal(hot,0);
  const beforeHide=(await (await req(withSub)).json()).data.find(card=>card.kind==='subscription');
  assert.deepEqual(beforeHide.serviceNodeIds,[nodes[0]]);
  failHub=false;
  midRead=()=>DB.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").bind(nodes[0]).run();
  const hidden=await (await req(withSub)).json();
  assert.equal(hidden.data.length,14);
  assert.ok(hidden.data.filter(card=>card.kind!=='subscription').every(card=>card.node.uuid!==nodes[0]));
  assert.deepEqual(hidden.data.find(card=>card.kind==='subscription').serviceNodeIds,[]);

  // Actual D1 transactions: the marker makes competing hourly sweep calls share one allowance.
  const old=from-40*24*3600000, table='monitor_subhour';
  await DB.prepare(`WITH RECURSIVE nums(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM nums WHERE i<299)
     INSERT INTO ${table} (node_id,task_id,series_id,grain_ms,bucket_start,total_count,latency_sum,latency_count,packets_sent,packets_lost)
     SELECT ?,?,1,30000,?+i*30000,1,1,1,0,0 FROM nums`).bind(nodes[0],task.id,old).run();
  await Promise.all(Array.from({length:3},()=>pruneMonitorHistory(DB,now,{paced:true})));
  const remaining=(await DB.prepare(`SELECT COUNT(*) n FROM ${table} WHERE bucket_start<?`).bind(from).first()).n;
  assert.equal(remaining,200);
  console.log('actual D1 concurrent hourly cleanup: 300 expired fine rows, 100 deleted once, 200 remain');
});

test('review fix: real D1 telemetry for 56 separate selected task definitions',async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(()=>mf.dispose());
  const local=await mf.getD1Database('DB');
  await local.prepare("CREATE TABLE servers(id TEXT PRIMARY KEY,is_hidden TEXT)").run();
  const nodes=Array.from({length:14},(_,i)=>'00000000-0000-4000-9000-'+String(i+1).padStart(12,'0'));
  for(const [i,n] of nodes.entries()){
    await local.prepare("INSERT INTO servers VALUES (?,'0')").bind(n).run();
    for(let j=0;j<4;j++) await saveMonitorTask(local,{id:null,revision:null,sort_order:null,name:'task-'+i+'-'+j,
      kind:'tcp',target:'example.com:443',interval_seconds:60,timeout_seconds:2,enabled:true,node_mode:'selected',node_ids:[n]},Date.now());
  }
  const reads=[];
  const wrap=(sql,stmt)=>new Proxy(stmt,{get(target,property){
    const method=target[property];
    if(property==='bind') return (...args)=>wrap(sql,method.apply(target,args));
    if(property==='all') return async (...args)=>{
      const r=await method.apply(target,args);
      if(sql.includes('SELECT')&&sql.includes('monitor_tasks_dynamic_by_id')) reads.push(r.meta.rows_read);
      return r;
    };
    return typeof method==='function'?method.bind(target):method;
  }});
  const db={prepare:sql=>wrap(sql,local.prepare(sql)),batch:b=>local.batch(b)};
  for(const id of nodes) assert.equal((await listMonitorPlan(db,id,true,true,true)).length,4);
  assert.equal(reads.length,14);
  assert.ok(Math.max(...reads)<60);
  console.log('actual D1 rows_read on independent-task plans:',reads.join(','));
});
