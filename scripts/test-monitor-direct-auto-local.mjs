import assert from 'node:assert/strict';
import {resolve,dirname} from 'node:path';
import {Miniflare} from 'miniflare';
import {initDatabase} from '../src/database/schema.js';
import {saveMonitorTask,listMonitorPlan} from '../src/features/monitoring/store.js';
import {assignDirectEpoch,directDigest,storeDirectBlock} from '../src/features/monitoring/direct.js';
const entry=resolve(process.argv[2]),now=Date.now(),H=3600000,B=300000;
const secret='fixture-secret-never-online';
const uuid=i=>'aabbccdd-0000-4000-8000-'+String(i).padStart(12,'0');
const mf=new Miniflare({scriptPath:entry,modulesRoot:dirname(entry),modules:true,port:0,
 compatibilityDate:'2024-12-01',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],
 durableObjects:{MONITOR_BUFFER:{className:'MonitorBuffer',useSQLite:true},MONITOR_SNAPSHOT:{className:'MonitorSnapshot',useSQLite:true},METRICS_BROADCASTER:{className:'MetricsBroadcaster',useSQLite:true}},
 bindings:{API_SECRET:secret,API_USER_NAME:'monitor-fixture',MONITOR_PACKED_FROM:String(Math.floor((now-3*H)/H)*H)}});
try{
 const db=await mf.getD1Database('DB'),endpoint=(await mf.ready).origin;
 await initDatabase(db);
 const all=Array.from({length:24},(_,i)=>uuid(i+1));
 await db.batch(all.map((id,i)=>db.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id) VALUES (?,?,'0',?)").bind(id,'local fixture',i+1)));
 const mkTask=(id,kind,interval)=>saveMonitorTask(db,{id:null,revision:null,sort_order:null,name:'local fixture',kind,target:kind==='nexttrace_tcp'?'example.net:443':'example.net',
  interval_seconds:interval,timeout_seconds:10,enabled:true,node_mode:'selected',node_ids:[id]},now);
 const active=all[0];
 await mkTask(active,'icmp',60);
 const prior=await assignDirectEpoch(db,active,await listMonitorPlan(db,active,true,true,true),true,now-2*H);
 await mkTask(all[1],'icmp',5);await mkTask(all[2],'nexttrace_tcp',60);
 for(const id of all.slice(4))await mkTask(id,'icmp',60);
 const plan=async(id,mode,token=secret)=>{
  const res=await fetch(endpoint+'/update/monitors',{headers:{Authorization:'Bearer '+token,'X-Server-ID':id,'X-Monitor-Blocks':mode,'X-Monitor-Interval-Schema':'2','X-Monitor-NextTrace':'1'}});
  assert.equal(res.status,200);
  return res.json();
 };
 const old=await plan(all[4],'');
 assert.equal(old.direct_monitor,undefined);
 assert.equal((await plan(all[4],'1')).direct_monitor,undefined);
 for(const id of all.slice(1,4))assert.equal((await plan(id,'2')).direct_monitor,undefined);
 assert.equal((await plan(active,'1')).direct_monitor.epochs[0].starts,prior.starts);
 const common=Date.now();
 const responses=await Promise.all(all.slice(4,22).map(id=>plan(id,'2')));
 const accepted=responses.filter(r=>r.direct_monitor),legacy=responses.filter(r=>!r.direct_monitor);
 assert.equal(accepted.length,16);
 assert.equal(legacy.length,2);
 assert.ok(legacy.every(x=>x.lease_seconds===300&&x.tasks.length===1));
 assert.ok(accepted.every(x=>x.direct_monitor.epochs[0].starts>common&&x.direct_monitor.epochs[0].starts%B===0));
 const policy=async (action,enabled,token)=>fetch(endpoint+'/admin/api',{method:'POST',
  headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify({action,enabled})});
 assert.equal((await policy('monitorDirectSet',false,secret)).status,401);
 assert.equal((await policy('monitorDirectSettings')).status,401);
 const login=await fetch(endpoint+'/admin/api',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({action:'login',username:'monitor-fixture',password:secret})});
 assert.equal(login.status,200);
 const token=(await login.json()).token;
 assert.equal(typeof token,'string');
 assert.equal((await (await policy('monitorDirectSettings',undefined,token)).json()).enabled,true);
 const forbidden=await policy('monitorDirectSet','false',token);
 assert.equal(forbidden.status,400);
 const stopped=await policy('monitorDirectSet',false,token);
 assert.equal(stopped.status,200);
 const state=await stopped.json();
 assert.equal(state.enabled,false);
 assert.ok(state.cutbackAt>=common && state.cutbackAt%B===0);
 // Every cutback exists before any Agent refreshes, including future owners.
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM monitor_direct_epochs e WHERE e.owned=1 AND e.starts=(SELECT MAX(x.starts) FROM monitor_direct_epochs x WHERE x.node_id=e.node_id)').first()).n,0);
 const oldPlan=await plan(active,'1');
 assert.equal(oldPlan.direct_monitor.epochs[0].starts,prior.starts);
 assert.equal(oldPlan.direct_monitor.epochs.at(-1).d1,false);
 assert.equal((await plan(all[23],'2')).direct_monitor,undefined);
 const task=(await listMonitorPlan(db,active,true,true,true))[0];
 const raw={schema:1,epoch:prior.starts,results:[{id:task.id,revision:task.revision,checked_at:Math.floor(now/B)*B-10*B,ok:true,latency_ms:9,code:'ok'}]};
 const receipt=await storeDirectBlock(db,active,{...raw,sha256:await directDigest(raw)},state.cutbackAt+10*B);
 assert.equal(receipt.accepted.length,1);
 assert.equal((await policy('monitorDirectSet',true,token)).status,200);
 assert.equal((await plan(all[23],'1')).direct_monitor,undefined);
 const gained=await plan(all[23],'2');
 assert.equal(gained.direct_monitor.epochs[0].d1,true);
 console.log('Real local /update/monitors + /admin/api: qualified default auto, old/ineligible fallback, atomic 17-node cap, authorization, bulk future cutback and drain PASS.');
}finally{await mf.dispose();}
