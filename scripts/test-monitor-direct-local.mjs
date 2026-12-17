import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname,resolve } from 'node:path';
import { Miniflare } from 'miniflare';
import { initDatabase } from '../src/database/schema.js';
import { assignDirectEpoch } from '../src/features/monitoring/direct.js';
import { readMonitorFleet } from '../src/features/monitoring/snapshot.js';
import { readMonitorHistory, readNodeLatency, listMonitorPlan, saveMonitorTask } from '../src/features/monitoring/store.js';

const entry=resolve(process.argv[2]),now=Date.now()-5000,from=Math.floor((now-3*3600000)/3600000)*3600000;
const node='00000000-0000-0000-0000-000000000009',secret='local-direct-secret';
const mf=new Miniflare({scriptPath:entry,modulesRoot:dirname(entry),modules:true,port:0,
  compatibilityDate:'2024-12-01',compatibilityFlags:['nodejs_compat'],
  d1Databases:['DB'],durableObjects:{MONITOR_BUFFER:{className:'MonitorBuffer',useSQLite:true},MONITOR_SNAPSHOT:{className:'MonitorSnapshot',useSQLite:true},METRICS_BROADCASTER:{className:'MetricsBroadcaster',useSQLite:true}},
  bindings:{API_SECRET:secret,MONITOR_PACKED_FROM:String(from),MONITOR_DIRECT_D1_NODES:node}});
try{
 const DB=await mf.getD1Database('DB');
 await initDatabase(DB);
 await DB.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id) VALUES (?,?,'0',1)").bind(node,'local synthetic').run();
 const task=await saveMonitorTask(DB,{id:null,revision:null,sort_order:null,name:'Local ICMP',kind:'icmp',target:'example.com',
  interval_seconds:60,timeout_seconds:2,enabled:true,node_mode:'selected',node_ids:[node]},now);
 await assignDirectEpoch(DB,node,await listMonitorPlan(DB,node,true,true,true),true,now-2*3600000);
 const endpoint=(await mf.ready).origin;
 const child=spawn('go',['test','./internal/cfprobe','-run','^TestMonitorDirectPublicWorker$','-count=1','-v'],
  {cwd:new URL('../agent/',import.meta.url),env:{...process.env,FABLE_TEST_MONITOR_DIRECT_ENDPOINT:endpoint,
   FABLE_TEST_MONITOR_NODE:node,FABLE_TEST_MONITOR_SECRET:secret},stdio:'inherit'});
 assert.equal((await once(child,'exit'))[0],0);
 const raw=(await DB.prepare('SELECT events FROM monitor_direct_blocks WHERE node_id=?').bind(node).all()).results;
 assert.equal(raw.length,1);
 assert.equal(Object.keys(JSON.parse(raw[0].events)).length,2);
 const MONITOR_BUFFER=await mf.getDurableObjectNamespace('MONITOR_BUFFER');
 const MONITOR_SNAPSHOT=await mf.getDurableObjectNamespace('MONITOR_SNAPSHOT');
 const env={DB,MONITOR_BUFFER,MONITOR_SNAPSHOT,MONITOR_DIRECT_D1_NODES:node};
 const latest=(await readMonitorFleet({env},[node])).get(node)[task.id];
 assert.equal(latest.latency_ms,12);
 assert.deepEqual(latest.link_observations.map(r=>r[4]),[11,12]);
 const prior=await MONITOR_BUFFER.get(MONITOR_BUFFER.idFromName(node)).fetch('https://monitor.internal/latest?since='+from);
 assert.deepEqual((await prior.json()).blocks,{});
 const detail=await readNodeLatency(DB,node,24,false,Date.now(),{env,from,until:null});
 assert.ok(detail.series[0].points.some(p=>p.avg_latency_ms===25),JSON.stringify(detail.series));
 assert.equal(detail.series[0].points.at(-1).avg_latency_ms,11.5);
 const near=await readNodeLatency(DB,node,1,false,Date.now(),{env,from,until:null});
 assert.equal(near.series[0].points.at(-1).avg_latency_ms,12);
 const history=await readMonitorHistory(DB,{id:task.id,days:1,node},Date.now(),{env,from,until:null});
 assert.equal(history.points.reduce((sum,p)=>sum+p.total_count,0),2);
 assert.equal(history.points.at(-1).avg_latency_ms,25);
 await DB.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").bind(node).run();
 await assert.rejects(()=>readNodeLatency(DB,node,1,false,Date.now(),{env,from,until:null}));
 console.log('Actual Go Agent plan, SQLite queue, /update WSS and HTTP worker, lost ACK retry, exact D1 points, shared snapshot and ACL PASS.');
}finally{await mf.dispose()}
