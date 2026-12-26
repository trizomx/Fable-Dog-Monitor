import { assembleTaskLatencySeed } from '../themes/nezha/src/features/network-monitor/task-latency-seed.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readMonitorFleet } from '../src/features/monitoring/snapshot.js';
import { generateToken } from '../src/middleware/auth.js';
import { ensureDirect, runDirectMaintenance, directDigest, storeDirectBlock } from '../src/features/monitoring/direct.js';
import { MonitorLatencyBusyError, readCachedLatency } from '../src/features/monitoring/latency-read-cache.js';
import { MonitorSnapshot } from '../src/durable/MonitorSnapshot.js';
import { MonitorBuffer } from '../src/durable/MonitorBuffer.js';
import { HOUR,BLOCK,ensurePacked,prunePacked,packedContext } from '../src/features/monitoring/packed.js';
import { handleMonitorAgent,handleMonitorLatency,persistInlineMonitorReport } from '../src/features/monitoring/handlers.js';
import { saveMonitorTask,storeMonitorResults,readNodeLatency,readMonitorHistory,serviceLinkEvidence,listMonitorTasks,pruneMonitorHistory,listMonitorPlan } from '../src/features/monitoring/store.js';

const from=Math.floor(Date.now()/HOUR)*HOUR-HOUR*3;
const a='00000000-0000-0000-0000-000000000001', b='00000000-0000-0000-0000-000000000002';
const report=(task,time,extra={})=>({id:task.id,revision:task.revision,checked_at:time,ok:true,latency_ms:10,code:'ok',...extra});
const fixture=()=>{
  const local=new DatabaseSync(':memory:');
  local.exec("PRAGMA temp_store=MEMORY; CREATE TABLE servers (id TEXT PRIMARY KEY,name TEXT,is_hidden TEXT,timestamp INTEGER,history_partition_id INTEGER); INSERT INTO servers VALUES ('"+a+"','public','0',0,1),('"+b+"','private','1',0,2)");
  const changes={ n:0, blockReads:0, sqlReads:0, pointQueries:0, pointRows:0 };
  const fault={match:null,count:0,dropInlineReceipt:false}; const rpc={inline:0,hot:0,shared:0,publishes:0,failPublish:false,failRead:false,lastRead:[]};
  const db={
    prepare(sql){
      function bound(...args) {
        const run=(mode)=>{
          if(sql.startsWith('SELECT payload FROM monitor_packed_blocks WHERE node_id=? AND at=?')) changes.blockReads++;
          if(fault.count>0 && sql.startsWith(fault.match)) { fault.count--; throw new Error('synthetic daily quota exhausted'); }
          const ps=local.prepare(sql);
          const indexes=[...new Set([...sql.matchAll(/\?(\d+)/g)].map(m=>Number(m[1])))];
          const m=Math.max(0,...indexes);
          const before=local.prepare('SELECT total_changes() n').get().n;
          const val=indexes.length?ps[mode](Object.fromEntries(indexes.map(i=>['?'+i,args[i-1]])),...args.slice(m)):ps[mode](...args);
          if(mode!=='run' && ((/^WITH eligible AS/.test(sql) && sql.includes('fine AS MATERIALIZED')) ||
              sql.startsWith('SELECT b.at,b.events\n'))) {
            changes.pointQueries++;
            changes.lastPointFrom=args[0];
            changes.pointRows+=val.length;
          }
          if(mode!=='run') changes.sqlReads++;
          const mut=local.prepare('SELECT total_changes() n').get().n-before;
          changes.n+=mut;
          return {val,mut};
        };
        return {
          bind:bound,
          async first(){return run('get').val??null;},
          async all(){return {results:run('all').val};},
          async run(){const v=run('run');return {meta:{changes:v.val.changes,rows_written:v.mut}};},
          async exec(){if (/RETURNING|^SELECT|^PRAGMA/i.test(sql)){const v=run('all');return {results:v.val,meta:{changes:v.mut}};} return this.run();}
        };
      }
      return bound();
    },
    async batch(q){return Promise.all(q.map(w=>w.exec()));}
  };
  const env={ DB:db, API_SECRET:'fixture-test-secret', MONITOR_PACKED_FROM:String(from) };
  const snapshots=new Map();
  const createHub=()=>new MonitorSnapshot({storage:{
    get:async k=>Array.isArray(k) ? new Map(k.filter(id=>snapshots.has(id)).map(id=>[id,structuredClone(snapshots.get(id))])) : structuredClone(snapshots.get(k)),
    put:async (k,value)=>snapshots.set(k,structuredClone(value))
  }});
  let hub=createHub();
  env.MONITOR_SNAPSHOT={idFromName:n=>n,get:()=>({fetch:async(url,o)=>{
    const path=new URL(url).pathname;
    if(path==='/read'){ rpc.shared++; rpc.lastRead=JSON.parse(o.body).nodes; if(rpc.failRead) return new Response(null,{status:503}); }
    if(path==='/write'){ rpc.publishes++; if(rpc.failPublish) return new Response(null,{status:503}); }
    return hub.fetch(new Request(url,o));
  }})};
  const states=new Map();
  function make(node) {
    let state=states.get(node);
    if (!state) {
      state={ data:new Map(),alarm:null };
      states.set(node,state);
    }
    const storage={
      get:async k=>structuredClone(state.data.get(k)),
      put:async (k,v)=>{
        if(fault.dropInlineReceipt && Object.keys(v.inlineReceipts??{}).length) { fault.dropInlineReceipt=false; throw new Error('injected DO storage failure'); }
        state.data.set(k,structuredClone(v));
      },
      getAlarm:async()=>state.alarm,
      setAlarm:async time=>{ state.alarm=time; }
    };
    return {do:new MonitorBuffer({storage},env),storage};
  }
  const live=new Map();
  env.MONITOR_BUFFER={idFromName:n=>n,get(n){ if(!live.has(n)) live.set(n,make(n)); return {fetch:(url,o)=>{if(new URL(url).pathname==='/latest')rpc.hot++;if(new URL(url).pathname==='/reports-inline')rpc.inline++;return live.get(n).do.fetch(new Request(url,o));}}; }};
  const task=async (kind='icmp',node_ids=[a])=>saveMonitorTask(db,{
    id:null,revision:null,name:kind,kind,target:'example.com',interval_seconds:60,
    timeout_seconds:2,enabled:true,node_mode:'selected',sort_order:null,node_ids
  },from-2*HOUR);
  const send=(events,now,node=a,replay=false,secret=env.API_SECRET)=>handleMonitorAgent(new Request('https://preview.invalid/update/monitors',{
    method:'POST',headers:{Authorization:'Bearer '+secret,'X-Server-ID':node,...(replay?{'X-Monitor-History':'1'}:{})},body:JSON.stringify({schema:1,results:events})
  }),env,now);
  const flush=async (node,now)=>{
    const {do:o,storage}=make(node);
    const state=await storage.get('monitor-packed-v1');
    await o.flush(state,now);
  };
  return {local,env,db,states,live,task,send,flush,changes,fault,rpc,snapshots,restartHub(){hub=createHub();},restart(node){live.set(node,make(node));}};
};

test('authenticated Agent ingestion persists a hot point before ACK; legacy, hot and sealed reads match',async ()=>{
  const f=fixture(), task=await f.task(), previous=from-60_000, current=from+60_000;
  const loss={packets_sent:4,packets_lost:1};
  await storeMonitorResults(f.db,a,[report(task,previous,loss)],previous);
  assert.equal((await f.send([report(task,current)],current,a,false,'bad')).status,401);
  const receipt=await f.send([report(task,current,loss)],current);
  assert.equal(receipt.status,200);
  assert.equal((await receipt.json()).accepted.length,1);
  f.restart(a);
  const ctx={env:f.env,from};
  const hot=await readNodeLatency(f.db,a,24,false,current,ctx);
  assert.deepEqual(hot.series[0].points.map(p=>[p.bucket_start,p.packet_loss_pct]),[[previous,25],[current,25]]);
  const latest=await readNodeLatency(f.db,a,1,false,current,ctx);
  assert.equal(latest.series[0].points[0].bucket_start,current);
  const list=await listMonitorTasks(f.db,ctx);
  assert.equal(list[0].results[0].checked_at,current);
  const links=await serviceLinkEvidence(f.db,[{nodeId:a,taskId:task.id}],ctx);
  assert.equal(links[0].checked_at,current);
  assert.equal(f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_blocks').get().n,0);
  await f.flush(a,from+BLOCK);
  const sealed=await readNodeLatency(f.db,a,24,false,current,ctx);
  assert.deepEqual(sealed,hot);
  assert.equal(f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_blocks').get().n,1);
  await f.flush(a,from+HOUR);
  const history=await readMonitorHistory(f.db,{id:task.id,days:7,node:a},from+HOUR,ctx);
  assert.equal(history.points.reduce((sum,x)=>sum+x.total_count,0),2);
  const long=await readNodeLatency(f.db,a,720,true,from+HOUR,ctx);
  assert.equal(long.series[0].points.length,2);
});

test('late replay is authenticated, does not overwrite latest and cannot double-count after restart',async ()=>{
  const f=fixture(), task=await f.task(), delayed=from+30_000, current=from+2*HOUR+60_000;
  assert.equal((await (await f.send([report(task,current)],current)).json()).accepted.length,1);
  assert.equal((await (await f.send([report(task,delayed)],current)).json()).rejected[0].code,'stale_time');
  const retro=report(task,delayed,{ok:false,code:'timeout',latency_ms:null,packets_sent:2,packets_lost:2});
  assert.equal((await (await f.send([retro],current,a,true)).json()).accepted.length,1);
  await f.flush(a,current);
  f.restart(a);
  const before=f.changes.n;
  assert.equal((await (await f.send([retro],current,a,true)).json()).accepted.length,1);
  await f.flush(a,current);
  assert.equal(f.changes.n,before);
  const ctx={env:f.env,from};
  const latest=await readNodeLatency(f.db,a,1,false,current,ctx);
  assert.equal(latest.series[0].points[0].bucket_start,current);
  const node=await readNodeLatency(f.db,a,24,false,current,ctx);
  assert.equal(node.series[0].points.find(p=>p.bucket_start===delayed).packet_loss_pct,100);
  const admin=await readMonitorHistory(f.db,{id:task.id,days:7,node:a},current,ctx);
  assert.equal(admin.points.reduce((sum,x)=>sum+x.total_count,0),2);
  await f.task('tcp',[b]);
  let out=await handleMonitorLatency(new Request('https://preview.invalid/api/monitor/latency?id='+b),f.env,{is_public:'true'});
  assert.equal(out.status,404);
});

test('paced full 14 × 4 × 24h ingest projects under the D1 cap with expiry and reserves',async ()=>{
  const f=fixture();
  const ids=Array.from({length:14},(_,i)=>'00000000-0000-0000-0001-'+String(i+1).padStart(12,'0'));
  for(const id of ids) f.local.prepare("INSERT INTO servers VALUES (?,?,'0',0,1)").run(id,id);
  const tasks=[];
  for(const kind of ['icmp','tcp','nexttrace_tcp','nexttrace_udp']) tasks.push(await f.task(kind,ids));
  await ensurePacked(f.db);
  const checkpoints=()=>f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_blocks').get().n;
  // Mature-day deletes: preseed one expired day of monitor data before tracking.
  const insertFine=f.local.prepare("INSERT INTO monitor_packed_blocks VALUES (?,?,'[]')");
  const insertHour=f.local.prepare("INSERT INTO monitor_packed_hours VALUES (?,?,'[]')");
  for(const id of ids) {
    for(let i=0;i<288;i++) insertFine.run(id,from-60*HOUR+i*BLOCK);
    for(let i=0;i<24;i++) insertHour.run(id,from-31*24*HOUR+i*HOUR);
  }
  const base=f.changes.n;
  let accepted=0,rejected=0;
  for(let i=0;i<2880;i++) {
    const time=from+i*30_000;
    for(const id of ids) {
      const resp=await f.send(tasks.map((t,index)=>report(t,time,{ok:i%13!==0,latency_ms:i%13!==0?index+1:null,code:i%13!==0?'ok':'timeout'})),time,id);
      assert.equal(resp.status,200);
      const result=await resp.json();
      accepted+=result.accepted.length; rejected+=result.rejected.length;
      if(i%10===0 && i>0) await f.flush(id,time);
    }
  }
  for(const id of ids) await f.flush(id,from+24*HOUR);
  assert.equal(accepted,80640); // 30s probes retain legacy 45s acceptance gate.
  assert.equal(rejected,80640);
  assert.equal(checkpoints(),8064);
  for(let i=0;i<6;i++) await prunePacked(f.db,from+24*HOUR);
  assert.equal(checkpoints(),4032);
  assert.equal(f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_hours').get().n,336);
  const monitor=f.changes.n-base;
  const forecast=monitor*2+40320+20000; // reserve 1 index per monitor mutation and 20k operational headroom
  assert.equal(monitor,8736);
  assert.equal(forecast,77792);
  console.log(JSON.stringify({accepted,rejected,monitor,forecast,headroom:100000-forecast}));
});

test('review regressions: late correction after fine expiry preserves the already closed hour',async ()=>{
  const f=fixture(), t=await f.task('icmp');
  for(const at of [from+60_000,from+120_000]){
    assert.equal((await (await f.send([report(t,at)],at)).json()).accepted.length,1);
  }
  await f.flush(a,from+HOUR);
  const ctx={env:f.env,from};
  const result=()=>readMonitorHistory(f.db,{id:t.id,days:7,node:a},from+26*HOUR,ctx);
  const total=r=>r.points.reduce((sum,p)=>sum+p.total_count,0);
  assert.equal(total(await result()),2);
  const late=from+55*60_000, received=from+24*HOUR+50*60_000;
  assert.equal((await (await f.send([report(t,late)],received,a,true)).json()).accepted.length,1);
  await prunePacked(f.db,from+26*HOUR);
  assert.equal(f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_blocks').get().n,0);
  await f.flush(a,from+26*HOUR);
  assert.equal(total(await result()),3);
});

test('review regressions: replay has fewer slots than live; either arrival order keeps only live in a matching bin',async ()=>{
  const f=fixture(), t=await f.task('icmp'), now=from+4*HOUR+60_000;
  const replayFirst=now-1000;
  assert.equal((await (await f.send([report(t,replayFirst,{latency_ms:100})],now,a,true)).json()).accepted.length,1);
  assert.equal((await (await f.send([report(t,now,{latency_ms:11})],now)).json()).accepted.length,1);
  assert.equal((await (await f.send([report(t,now+1,{latency_ms:110})],now,a,true)).json()).rejected.length,1);
  // Fill the replay portion of the queue, then verify the next live block.
  let accepted=0, backpressure=0;
  for(let i=1;i<=24;i++){
    const response=await f.send([report(t,now-i*BLOCK)],now,a,true);
    if(response.ok) accepted+=(await response.json()).accepted.length;
    else if(response.status===503) backpressure++;
  }
  assert.equal(accepted,17);
  assert.equal(backpressure,7);
  const fresh=now+BLOCK;
  assert.equal((await (await f.send([report(t,fresh)],fresh)).json()).accepted.length,1);
  const ctx={env:f.env,from};
  const node=await readNodeLatency(f.db,a,24,false,fresh,ctx);
  assert.equal(node.series[0].points.find(p=>p.bucket_start===now).avg_latency_ms,11);
});

test('review regressions: all-node chart includes unsaved points; integer latency average retains fraction',async ()=>{
  const f=fixture(), t=await f.task('tcp',[a,b]), now=from+60_000;
  assert.equal((await (await f.send([report(t,now,{latency_ms:10})],now,a)).json()).accepted.length,1);
  assert.equal((await (await f.send([report(t,now,{latency_ms:11})],now,b)).json()).accepted.length,1);
  const admin=await readMonitorHistory(f.db,{id:t.id,days:1,node:null},now,{env:f.env,from});
  assert.equal(admin.points[0].total_count,2);
  assert.equal(admin.points[0].avg_latency_ms,10.5);
});

test('review regression: cutover uses sample time across either side of arrival',async ()=>{
  const f=fixture(), first=await f.task('icmp'), second=await f.task('tcp');
  const packedAt=from+1000, oldAt=from-1000;
  assert.equal((await (await f.send([report(first,packedAt)],from-1000)).json()).accepted.length,1);
  assert.equal((await (await f.send([report(second,oldAt)],from+1000)).json()).accepted.length,1);
  const graph=await readNodeLatency(f.db,a,24,false,from+60000,{env:f.env,from});
  assert.equal(graph.series.find(s=>s.task_id===first.id).points[0].bucket_start,from);
  assert.equal(graph.series.find(s=>s.task_id===second.id).points[0].bucket_start,from-30_000);
});

test('release check: steady old fleet backlog on migration day is real and paced cleanup caps it',async ()=>{
  const f=fixture();
  const tasks=[]; for(let i=0;i<28;i++) tasks.push(await f.task('tcp',[]));
  const day=24*HOUR, at=from+40*day;
  const pos=f.local.prepare('INSERT INTO monitor_subhour VALUES (?,?,?,?,?,?,?,?,?,?)');
  const hr=f.local.prepare('INSERT INTO monitor_hourly VALUES (?,?,?,?,?,?,?,?,?,?)');
  const seed=()=>{
    f.local.exec('BEGIN');
    for(let i=0;i<28;i++){
      for(let j=0;j<1440;j++) pos.run(a,tasks[i].id,1,30_000,from+j*60_000,1,20,1,0,0);
      for(let j=0;j<48;j++) pos.run(a,tasks[i].id,1,1_800_000,from+j*1_800_000,30,600,30,0,0);
      for(let j=0;j<24;j++) hr.run(tasks[i].id,1,from+j*HOUR,a,60,60,1200,60,0,0);
    }
    f.local.exec('COMMIT');
  };
  // Representative expiry backlog: 7 active nodes × 4 assignments, with
  // one accepted point per minute in the old fine tables.
  seed();
  let start=f.changes.n;
  for(let i=0;i<24;i++) await pruneMonitorHistory(f.db,at+i*HOUR);
  assert.equal(f.changes.n-start,42336);
  seed();
  start=f.changes.n;
  for(let i=0;i<24;i++) {
    const before=f.changes.n;
    await pruneMonitorHistory(f.db,at+i*HOUR,{paced:true});
    assert.ok(f.changes.n-before<=252);
    const after=f.changes.n;
    await pruneMonitorHistory(f.db,at+i*HOUR,{paced:true});
    assert.equal(f.changes.n,after);
  }
  assert.equal(f.changes.n-start,4440);
  console.log('cutover old-row deletes: 42336 without limit; '+(f.changes.n-start)+' D1 logical mutations with pacing (including slot markers)');
});

test('release check: 3 simultaneous public tabs each do one shared read and zero per-node reads',async ()=>{
  const f=fixture(), ids=[a,...Array.from({length:13},(_,i)=>'00000000-0000-0000-0001-'+String(i+1).padStart(12,'0'))];
  for(const id of ids.slice(1)) f.local.prepare("INSERT INTO servers VALUES (?,?,'0',0,1)").run(id,id);
  const t=await f.task('tcp',ids);
  const checks=ids.map(nodeId=>({nodeId,taskId:t.id}));
  const ctx={env:f.env,from};
  for(const tabs of [1,2,3]){
    f.rpc.hot=0;f.rpc.shared=0;
    const results=await Promise.all(Array.from({length:tabs},()=>serviceLinkEvidence(f.db,checks,ctx)));
    assert.equal(results.flat().length,14*tabs);
    assert.equal(f.rpc.hot,0);
    assert.equal(f.rpc.shared,tabs);
    console.log('active tabs:',tabs,'shared DO reads per refresh:',f.rpc.shared);
  }
});

test('release check: D1 refuses an hour write at quota; restart and retry preserve accepted queue and count',async ()=>{
  const f=fixture(), t=await f.task('tcp'), current=from+60_000, end=from+HOUR;
  for(const at of [current,current+60000]) assert.equal((await (await f.send([report(t,at)],at)).json()).accepted.length,1);
  const state=f.states.get(a);
  f.fault.match='INSERT INTO monitor_packed_hours';f.fault.count=1;
  await assert.rejects(f.flush(a,end),/synthetic daily quota/);
  assert.equal(f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_blocks').get().n,1);
  assert.equal(f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_hours').get().n,0);
  assert.equal(Object.keys(state.data.get('monitor-packed-v1').blocks).length,1);
  f.restart(a);
  await f.flush(a,end+BLOCK);
  await f.flush(a,end+BLOCK*2);
  const result=await readMonitorHistory(f.db,{id:t.id,days:1,node:a},end+BLOCK*3,{env:f.env,from});
  assert.equal(result.points.reduce((n,p)=>n+p.total_count,0),2);
});

test('release check: forward-only cutback preserves packed interval and resumes legacy writer',async ()=>{
  const f=fixture(), t=await f.task('tcp'), until=from+HOUR;
  f.env.MONITOR_PACKED_UNTIL=String(until);
  for(const at of [from-60_000,from+60_000,until+60_000])
    assert.equal((await (await f.send([report(t,at)],at)).json()).accepted.length,1);
  await f.flush(a,until);
  const now=until+120_000, ctx={env:f.env,from,until};
  const series=(await readNodeLatency(f.db,a,24,false,now,ctx)).series[0];
  assert.deepEqual(series.points.map(p=>p.bucket_start),[from-60_000,from+60_000,until+60_000]);
  const latest=(await readNodeLatency(f.db,a,1,false,now,ctx)).series[0].points[0];
  assert.equal(latest.bucket_start,until+60_000);
  const result=await readMonitorHistory(f.db,{id:t.id,days:1,node:a},now,ctx);
  assert.equal(result.points.reduce((n,p)=>n+p.total_count,0),3);
  const replay=await f.send([report(t,from+180_000)],now,a,true);
  assert.equal(replay.status,409);
  // Removing both read bindings/direct old-code downgrade hides packed points.
  const oldClient=(await readNodeLatency(f.db,a,24,false,now,null)).series[0];
  assert.equal(oldClient.points.length,2);
});

test('shared snapshot: a timed-out publish keeps the durable live record and is retried without per-node fallback',async ()=>{
  const f=fixture(), t=await f.task('tcp'), now=from+60_000, ctx={env:f.env,from};
  f.rpc.failPublish=true;
  const receipt=await (await f.send([report(t,now,{latency_ms:21})],now)).json();
  assert.equal(receipt.accepted.length,1);
  const before=await serviceLinkEvidence(f.db,[{nodeId:a,taskId:t.id}],ctx);
  assert.equal(before[0].checked_at,null);
  assert.equal(f.rpc.hot,0);
  f.restart(a); f.rpc.failPublish=false;
  // The same timestamp is a duplicate for history, but the published live
  // version is still owed after the source process restarts.
  const duplicate=await (await f.send([report(t,now,{latency_ms:21})],now)).json();
  assert.equal(duplicate.rejected.length,1);
  const recovered=await serviceLinkEvidence(f.db,[{nodeId:a,taskId:t.id}],ctx);
  assert.equal(recovered[0].latency_ms,21);
  assert.equal(f.snapshots.get('node:'+a).version,1);
  assert.equal(f.rpc.hot,0);
});

test('shared snapshot: versions do not roll back, replay does not publish, and hidden ids are not looked up',async ()=>{
  const f=fixture(), t=await f.task('tcp',[a,b]), now=from+HOUR+60_000, ctx={env:f.env,from};
  await f.send([report(t,now,{latency_ms:11})],now,a);
  await f.send([report(t,now,{latency_ms:50})],now,b);
  await f.send([report(t,now+60_000,{latency_ms:24})],now+60_000,a);
  assert.equal(f.rpc.publishes,3);
  await f.send([report(t,now-600_000,{latency_ms:80})],now+60_000,a,true);
  assert.equal(f.rpc.publishes,3);
  f.restartHub();
  const conflict=await f.env.MONITOR_SNAPSHOT.get('hub').fetch('https://monitor-snapshot.internal/write',{
    method:'POST',body:JSON.stringify({node:a,version:1,capturedAt:now,latest:{[t.id]:{checked_at:now,revision:t.revision,latency_ms:1}}})
  });
  assert.equal(conflict.status,409);
  const result=await serviceLinkEvidence(f.db,[{nodeId:a,taskId:t.id},{nodeId:b,taskId:t.id}],ctx);
  assert.deepEqual(f.rpc.lastRead,[a]);
  assert.equal(result.length,1);
  assert.equal(result[0].latency_ms,24);
  const saved=await saveMonitorTask(f.db,{...t,node_ids:[a],id:t.id,revision:t.revision},now+120_000);
  assert.equal(saved.revision,t.revision+1);
  assert.equal((await serviceLinkEvidence(f.db,[{nodeId:a,taskId:t.id}],ctx))[0].latency_ms,null);
});

test('shared snapshot: read outage remains one call, and an alarm can retry a failed publish without new Agent data',async ()=>{
  const f=fixture(), t=await f.task('tcp'), now=from+60_000, ctx={env:f.env,from};
  f.rpc.failPublish=true;
  assert.equal((await (await f.send([report(t,now,{latency_ms:33})],now)).json()).accepted.length,1);
  f.rpc.failRead=true;
  const degraded=await serviceLinkEvidence(f.db,[{nodeId:a,taskId:t.id}],ctx);
  assert.equal(degraded[0].latency_ms,null);
  assert.equal(f.rpc.shared,1);
  assert.equal(f.rpc.hot,0);
  f.rpc.failRead=false; f.rpc.failPublish=false; f.restart(a);
  await f.live.get(a).do.alarm();
  assert.equal((await serviceLinkEvidence(f.db,[{nodeId:a,taskId:t.id}],ctx))[0].latency_ms,33);
  assert.equal(f.rpc.hot,0);
});

test('review fix: source DO rebuilt empty publishes the first genuinely new live sample',async ()=>{
  const f=fixture(), t=await f.task('tcp'), now=from+HOUR+60_000, ctx={env:f.env,from};
  for(let i=0;i<4;i++) await f.send([report(t,now+i*60_000,{latency_ms:17+i})],now+i*60_000,a);
  assert.equal(f.snapshots.get('node:'+a).version,4);
  f.states.delete(a);
  f.restart(a);
  const later=now+4*60_000;
  const receipt=await (await f.send([report(t,later,{latency_ms:27})],later,a)).json();
  assert.equal(receipt.accepted.length,1);
  assert.equal(f.snapshots.get('node:'+a).version,1);
  assert.equal((await serviceLinkEvidence(f.db,[{nodeId:a,taskId:t.id}],ctx))[0].latency_ms,27);
  const obsolete=await f.env.MONITOR_SNAPSHOT.get('hub').fetch('https://monitor-snapshot.internal/write',{
    method:'POST',body:JSON.stringify({node:a,version:99,capturedAt:now,latest:{[t.id]:{checked_at:now,revision:t.revision,latency_ms:1}}})
  });
  assert.equal(obsolete.status,409);
  assert.equal((await serviceLinkEvidence(f.db,[{nodeId:a,taskId:t.id}],ctx))[0].latency_ms,27);
});

test('review fix: 60 exact retries of the same sealed block issue one D1 read and no writes',async ()=>{
  const f=fixture(), tasks=await Promise.all(Array.from({length:6},()=>f.task('tcp')));
  const base=from+BLOCK, now=base+HOUR;
  const batch=tasks.flatMap(t=>Array.from({length:10},(_,i)=>report(t,base+i*30_000)));
  assert.equal((await (await f.send(batch,now,a,true)).json()).accepted.length,60);
  assert.equal(f.changes.blockReads,1,'memoize a missing block');
  await f.flush(a,now);
  f.restart(a);
  const before=f.changes.n;
  f.changes.blockReads=0;
  const retry=await f.send(batch,now+60_000,a,true);
  assert.equal(retry.status,200);
  assert.equal((await retry.json()).accepted.length,60);
  assert.equal(f.changes.blockReads,1,'memoize a stored block');
  assert.equal(f.changes.n,before);
});

test('review fix: optimized per-node plan keeps selected/all/exclude and reports series only when requested',async ()=>{
  const f=fixture(), selected=await f.task('tcp',[a]), excluded=await f.task('icmp',[b]), all=await f.task('nexttrace_tcp',[]);
  f.local.prepare("UPDATE monitor_tasks SET node_mode='exclude' WHERE id=?").run(excluded.id);
  f.local.prepare("UPDATE monitor_tasks SET node_mode='all' WHERE id=?").run(all.id);
  const forA=await listMonitorPlan(f.db,a,true,true,true);
  assert.deepEqual(forA.map(t=>t.id),[selected.id,excluded.id,all.id].sort());
  assert.ok(forA.every(t=>t.series_id===1));
  const forB=await listMonitorPlan(f.db,b,true,false);
  assert.equal(forB.length,0);
  const b2=await listMonitorPlan(f.db,b,true,true);
  assert.deepEqual(b2.map(t=>t.id),[all.id]);
  assert.equal(b2[0].series_id,undefined);
});

test('review fix: restored source with a new task sample cannot rewind a sibling or a newer existing sample',async ()=>{
  const f=fixture(), t=await f.task('tcp'), s=await f.task('icmp'), now=from+HOUR+60_000, ctx={env:f.env,from};
  await f.send([report(t,now,{latency_ms:10}),report(s,now,{latency_ms:20})],now,a);
  const backup=structuredClone(f.states.get(a).data);
  await f.send([report(t,now+120_000,{latency_ms:30}),report(s,now+120_000,{latency_ms:40})],now+120_000,a);
  f.states.get(a).data=backup;
  f.restart(a);
  const current=now+180_000;
  assert.equal((await (await f.send([report(t,current,{latency_ms:50})],current,a)).json()).accepted.length,1);
  const checks=[{nodeId:a,taskId:t.id},{nodeId:a,taskId:s.id}];
  const updated=await serviceLinkEvidence(f.db,checks,ctx);
  assert.equal(updated.find(x=>x.taskId===t.id).latency_ms,50);
  assert.equal(updated.find(x=>x.taskId===s.id).latency_ms,40);
  f.states.delete(a); f.restart(a);
  assert.equal((await (await f.send([report(t,now+60_000,{latency_ms:15})],current+60_000,a)).json()).accepted.length,1);
  assert.equal((await serviceLinkEvidence(f.db,checks,ctx)).find(x=>x.taskId===t.id).latency_ms,50);
});

test('restore review: an old Buffer cannot rewind admin live, hot charts, sealed samples or hour totals',async ()=>{
  const f=fixture(), t=await f.task('tcp'), p=await f.task('icmp'), ctx={env:f.env,from};
  const first=from+60_000, second=from+120_000, end=from+HOUR;
  await f.send([report(t,first,{latency_ms:10}),report(p,first,{latency_ms:10})],first);
  const old=structuredClone(f.states.get(a).data);
  await f.send([report(t,second,{latency_ms:80}),report(p,second,{latency_ms:90})],second);
  await f.flush(a,end);
  const before=f.local.prepare('SELECT payload FROM monitor_packed_blocks WHERE node_id=?').get(a).payload;
  assert.equal(JSON.parse(before).length,4);
  const hoursBefore=f.local.prepare('SELECT payload FROM monitor_packed_hours WHERE node_id=?').get(a).payload;
  f.states.get(a).data=old;
  f.restart(a);
  const chart=await readNodeLatency(f.db,a,24,false,from+10*60_000,ctx);
  assert.equal(chart.series.find(x=>x.task_id===t.id).points.at(-1).avg_latency_ms,80);
  assert.equal(chart.series.find(x=>x.task_id===p.id).points.at(-1).avg_latency_ms,90);
  const list=await listMonitorTasks(f.db,ctx);
  assert.equal(list.find(x=>x.id===t.id).results[0].latency_ms,80);
  assert.equal(list.find(x=>x.id===p.id).results[0].latency_ms,90);
  const short=await readNodeLatency(f.db,a,1,false,from+10*60_000,ctx);
  assert.equal(short.series.find(x=>x.task_id===t.id).points[0].avg_latency_ms,80);
  assert.equal(short.series.find(x=>x.task_id===p.id).points[0].avg_latency_ms,90);
  const writes=f.changes.n;
  await f.flush(a,end);
  assert.equal(f.changes.n,writes);
  assert.equal(f.local.prepare('SELECT payload FROM monitor_packed_blocks WHERE node_id=?').get(a).payload,before);
  assert.equal(f.local.prepare('SELECT payload FROM monitor_packed_hours WHERE node_id=?').get(a).payload,hoursBefore);
});

test('restore review: stale dirty-only checkpoint cannot replace a newer hour contribution',async ()=>{
  const f=fixture(), t=await f.task('tcp');
  const first=from+60_000, boundary=from+BLOCK;
  await f.send([report(t,first,{latency_ms:10})],first);
  await f.flush(a,boundary);
  const dirtyOnly=structuredClone(f.states.get(a).data);
  assert.equal(Object.keys(dirtyOnly.get('monitor-packed-v1').blocks).length,0);
  assert.equal(Object.keys(dirtyOnly.get('monitor-packed-v1').dirty).length,1);
  assert.equal((await (await f.send([report(t,first+60_000,{latency_ms:80})],boundary+1000,a,true)).json()).accepted.length,1);
  await f.flush(a,from+HOUR);
  const retained=f.local.prepare('SELECT payload FROM monitor_packed_hours WHERE node_id=?').get(a).payload;
  assert.equal(JSON.parse(retained).s[0][3],2);
  f.states.get(a).data=dirtyOnly;
  f.restart(a);
  await f.flush(a,from+HOUR+BLOCK);
  assert.equal(f.local.prepare('SELECT payload FROM monitor_packed_hours WHERE node_id=?').get(a).payload,retained);
});

test('restore review: after fine prune a proven late correction still adds to history, but stale restore cannot overwrite it',async ()=>{
  const f=fixture(), t=await f.task('tcp');
  const first=from+55*60_000;
  await f.send([report(t,first,{latency_ms:10})],first);
  const old=structuredClone(f.states.get(a).data);
  await f.flush(a,from+HOUR);
  assert.equal((await (await f.send([report(t,first+60_000,{latency_ms:90})],from+24*HOUR+50*60_000,a,true)).json()).accepted.length,1);
  await prunePacked(f.db,from+26*HOUR);
  assert.equal(f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_blocks').get().n,0);
  await f.flush(a,from+26*HOUR);
  const retained=f.local.prepare('SELECT payload FROM monitor_packed_hours WHERE node_id=?').get(a).payload;
  assert.equal(JSON.parse(retained).s[0][3],2);
  assert.equal(f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_blocks').get().n,0);
  f.states.get(a).data=old;
  f.restart(a);
  await f.flush(a,from+26*HOUR+BLOCK);
  assert.equal(f.local.prepare('SELECT payload FROM monitor_packed_hours WHERE node_id=?').get(a).payload,retained);
  assert.equal(f.local.prepare('SELECT COUNT(*) n FROM monitor_packed_blocks').get().n,0);
});

test('restore review: shared outage never substitutes pre-cutover live values; history and explicit cutback still work',async ()=>{
  const f=fixture(), t=await f.task('tcp'), trace=await f.task('nexttrace_tcp'), ctx={env:f.env,from};
  const old=from-60_000, now=from+60_000;
  for(const task of [t,trace]) await storeMonitorResults(f.db,a,[report(task,old,{latency_ms:77})],old);
  await f.send([report(t,now,{latency_ms:32}),report(trace,now,{latency_ms:33})],now);
  const short=async(at=now)=>readNodeLatency(f.db,a,1,false,at,ctx);
  assert.equal((await short()).series.find(x=>x.task_id===t.id).points[0].avg_latency_ms,32);
  f.rpc.failRead=true;
  for(const task of (await short()).series) assert.deepEqual(task.points,[]);
  for(const task of await listMonitorTasks(f.db,ctx)) assert.deepEqual(task.results,[]);
  const chart=await readNodeLatency(f.db,a,24,false,now,ctx);
  assert.equal(chart.series.find(x=>x.task_id===t.id).points.at(-1).avg_latency_ms,32);
  const nt=chart.series.find(x=>x.task_id===trace.id);
  assert.equal(nt.latest_latency_ms,null);
  assert.equal(nt.points.at(-1).avg_latency_ms,33);
  f.rpc.failRead=false;
  assert.equal((await short()).series.find(x=>x.task_id===t.id).points[0].avg_latency_ms,32);
  const until=from+HOUR, at=until+60_000;
  ctx.until=until;
  f.env.MONITOR_PACKED_UNTIL=String(until);
  await f.send([report(t,at,{latency_ms:29})],at);
  f.rpc.failRead=true;
  assert.equal((await short(at)).series.find(x=>x.task_id===t.id).points[0].avg_latency_ms,29);
  assert.equal((await listMonitorTasks(f.db,ctx)).find(task=>task.id===t.id).results[0].latency_ms,29);
});

const inline = (id,results) => ({id:id.repeat(32),schema:1,results});
test('30 agents combine live and replay: no extra Buffer or snapshot requests; preserve packed history after retries',async ()=>{
  const f=fixture(), now=from+3*HOUR+10_000;
  const nodes=Array.from({length:30},(_,i)=>'00000000-0000-0000-0020-'+String(i+1).padStart(12,'0'));
  for (const id of nodes) f.local.prepare("INSERT INTO servers VALUES (?,?,'0',0,1)").run(id,'inline fixture');
  const tasks=[];
  for (const kind of ['icmp','tcp','nexttrace_tcp','nexttrace_udp']) tasks.push(await f.task(kind,nodes));
  for(const [i,node] of nodes.entries()){
    const old=Array.from({length:10},(_,slot)=>tasks.map(t=>report(t,from+HOUR+30_000*slot))).flat();
    const current=tasks.map(t=>report(t,now,{latency_ms:21}));
    const first=await persistInlineMonitorReport(f.env,node,inline('a',current),inline('b',old),null,now);
    assert.deepEqual(first,{liveId:'a'.repeat(32),accepted:true,historyId:null,historyAccepted:0,historyRejected:0});
    await f.live.get(node).do.running;
    await f.flush(node,now);
    f.restart(node);
    const writes=f.changes.n;
    const newLive=tasks.map(t=>report(t,now+180_000,{latency_ms:22}));
    const retry=await persistInlineMonitorReport(f.env,node,inline('c',newLive),inline('b',old),null,now+180_000);
    assert.equal(retry.historyId,'b'.repeat(32));
    assert.equal(retry.historyAccepted,40);
    assert.equal(retry.historyRejected,0);
    assert.equal(f.changes.n,writes,'lost ACK must not re-write a sealed block');
    assert.equal(f.rpc.inline,(i+1)*2,'one Buffer RPC per live report');
    assert.equal(f.rpc.publishes,(i+1)*2,'history does not publish a snapshot');
    assert.equal((await readMonitorFleet({env:f.env},[node])).get(node)[tasks[0].id].latency_ms,22);
    const packed=f.local.prepare('SELECT payload FROM monitor_packed_blocks WHERE node_id=? AND at=?').get(node,from+HOUR);
    assert.equal(JSON.parse(packed.payload).length,40);
  }
});

test('historical delay, D1 fault, restart and failed durable receipt cannot undo the live ACK',async ()=>{
  const f=fixture(), now=from+3*HOUR+1000, task=await f.task('tcp');
  const old=report(task,from+HOUR);
  const send=(live,backlog,check,t)=>persistInlineMonitorReport(f.env,a,inline(live,[report(task,t)]),backlog,check,t);
  const first=await send('a',null,null,now);
  assert.equal(first.accepted,true);
  const buffer=f.live.get(a).do;
  let unblock;
  const delayed=new Promise(resolve=>{ unblock=resolve; });
  const orig=buffer.ingest.bind(buffer);
  buffer.ingest=async (...args)=>{if(args[3]) await delayed; return orig(...args);};
  f.fault.match='SELECT payload FROM monitor_packed_blocks WHERE node_id=? AND at=?';
  f.fault.count=1;
  const during=await send('b',inline('d',[old]),null,now+60_000);
  assert.equal(during.liveId,'b'.repeat(32));
  assert.equal(during.historyId,null);
  unblock();
  await buffer.running;
  f.restart(a);
  const postFault=await send('c',null,'d'.repeat(32),now+120_000);
  assert.equal(postFault.historyId,null);
  f.fault.dropInlineReceipt=true;
  await send('e',inline('d',[old]),null,now+180_000);
  await f.live.get(a).do.running;
  f.restart(a);
  const postWriteFault=await send('f',null,'d'.repeat(32),now+240_000);
  assert.equal(postWriteFault.historyId,null,'no receipt without durable DO transaction');
  await send('a',inline('d',[old]),null,now+300_000);
  await f.live.get(a).do.running;
  const getAck=await send('b',null,'d'.repeat(32),now+360_000);
  assert.equal(getAck.historyId,'d'.repeat(32));
  assert.equal(getAck.historyAccepted,1);
  const malformed=await send('c',inline('e',[old,{...old,checked_at:old.checked_at+300_000}]),null,now+420_000);
  assert.equal(malformed.accepted,true);
  assert.equal(malformed.historyId,null);
  await send('d',inline('e',[{...old,revision:2}]),null,now+480_000);
  await f.live.get(a).do.running;
  const rejected=await send('f',null,'e'.repeat(32),now+540_000);
  assert.equal(rejected.historyAccepted,0);
  assert.equal(rejected.historyRejected,1);
  const invalid=await persistInlineMonitorReport(f.env,b.replace(/2$/,'9'),inline('a',[report(task,now)]),inline('b',[old]),null,now);
  assert.equal(invalid,null);
});

test('inline live samples honor both storage cutover boundaries by checked_at',async ()=>{
  const f=fixture(), task=await f.task('tcp');
  const before=from-15_000;
  const after=await persistInlineMonitorReport(f.env,a,inline('a',[report(task,before)]),null,null,from+5000);
  assert.equal(after.accepted,true);
  assert.equal(f.local.prepare('SELECT checked_at FROM monitor_results WHERE node_id=?').get(a).checked_at,before);
  const until=from+2*HOUR;
  f.env.MONITOR_PACKED_UNTIL=String(until);
  const future=until+5000;
  const back=await persistInlineMonitorReport(f.env,a,inline('b',[report(task,future)]),null,null,until-5000);
  assert.equal(back.accepted,true);
  assert.equal(f.local.prepare('SELECT checked_at FROM monitor_results WHERE node_id=?').get(a).checked_at,future);
  assert.equal(f.rpc.inline,0);
});


test('latency window and tail use same fine semantics in mixed legacy/direct hours and accept late events',async (t)=>{
  const f=fixture(), packet=await f.task('icmp'), tcp=await f.task('tcp');
  await ensureDirect(f.db);
  const ctx={env:f.env,from};
  const base=from+HOUR;
  const cut=base+BLOCK;
  const current=base+22*60_000;
  const roster=[packet,tcp].map(x=>({id:x.id,revision:x.revision,series_id:1}));
  f.local.prepare('INSERT INTO monitor_direct_epochs VALUES (?,?,1,?)').run(a,cut,JSON.stringify(roster));
  const old=base-30_000, before=base+2*60_000;
  await storeMonitorResults(f.db,a,[report(packet,old,{latency_ms:29,packets_sent:8,packets_lost:1})],old);
  await f.send([report(packet,before,{latency_ms:31,packets_sent:4,packets_lost:1})],before);
  const times=[cut+30_000,cut+60_000];
  const block={};
  const add=(task,at,ok,delay,sent,lost)=>{
    block[task.id+':'+task.revision+':'+at]=[task.id,1,task.revision,at,ok,delay,sent,lost,ok?'ok':'timeout',0];
  };
  add(packet,times[0],0,null,3,3);
  add(packet,times[1],1,0,4,1);
  add(tcp,times[0],0,null,null,null);
  f.local.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)').run(a,cut,cut,JSON.stringify(block));
  const full=await readNodeLatency(f.db,a,24,false,current,ctx,'window');
  const tail=await readNodeLatency(f.db,a,24,false,current,ctx,'tail');
  assert.deepEqual(tail.window,{mode:'tail',through:current,start:current-24*HOUR,replace_from:base});
  assert.equal(tail.bucket_seconds,30);
  const p=tail.series.find(x=>x.task_id===packet.id), tp=tail.series.find(x=>x.task_id===tcp.id);
  assert.equal(p.series_id,1);
  assert.deepEqual(p.points.map(x=>[x.bucket_start,x.avg_latency_ms,x.packet_loss_pct]),
    [[before,31,25],[times[0],null,100],[times[1],0,25]]);
  assert.deepEqual(tp.points.map(x=>[x.bucket_start,x.avg_latency_ms,x.packet_loss_pct]),[[times[0],null,null]]);
  assert.deepEqual(tail.series.map(x=>x.points),full.series.map(x=>x.points.filter(y=>y.bucket_start>=base)));
  add(tcp,cut+90_000,1,42,null,null);
  f.local.prepare('UPDATE monitor_direct_blocks SET events=? WHERE node_id=? AND at=?').run(JSON.stringify(block),a,cut);
  const late=await readNodeLatency(f.db,a,24,false,current+60_000,ctx,'tail');
  assert.equal(late.series.find(x=>x.task_id===tcp.id).points.at(-1).avg_latency_ms,42);
  const raw=await readNodeLatency(f.db,a,1,false,current+60_000,ctx);
  assert.equal(raw.bucket_seconds,0);
});

test('latency response cache shares matching reads but never access, database, mode or visibility',async (t)=>{
  const f=fixture(), other=fixture();
  await f.task(); await other.task('tcp');
  let now=from+HOUR;
  t.mock.method(Date,'now',()=>now);
  const sys={is_public:'true',app_password:'app-pass-0123456789'};
  const path=(id,view,hours=24)=>'https://fixture.invalid/api/monitor/latency?id='+id+'&hours='+hours+'&view='+view;
  const req=(id=a,view='window',headers={},env=f.env,settings=sys)=>handleMonitorLatency(new Request(path(id,view),{headers}),env,settings);
  const admin={Authorization:'Bearer '+await generateToken(f.env,sys)};
  const app={'X-App-Password':sys.app_password};
  let initial=f.changes.pointQueries;
  const two=await Promise.all([req(),req()]);
  assert.equal(f.changes.pointQueries-initial,1);
  assert.deepEqual(await two[0].json(),await two[1].json());
  assert.equal(two[0].headers.get('cache-control'),'private, no-store');
  assert.equal((await req()).status,200);
  assert.equal(f.changes.pointQueries-initial,1);
  assert.equal((await req(a,'tail')).status,200);
  assert.equal(f.changes.pointQueries-initial,2);
  assert.equal((await req(b,'window',admin)).status,200);
  assert.equal((await req(b,'window',app)).status,200);
  assert.equal(f.changes.pointQueries-initial,4);
  assert.equal((await req(b,'window')).status,404);
  assert.equal((await req(a,'window',{},f.env,{is_public:'false'})).status,401);
  assert.equal((await req(b,'window',app,f.env,{...sys,app_password:'became-invalid-app-password'})).status,404);
  const foreign=await req(a,'window',{},other.env);
  assert.equal((await foreign.json()).series[0].kind,'tcp');
  assert.equal(other.changes.pointQueries,1);
  f.local.prepare('UPDATE servers SET is_hidden=1 WHERE id=?').run(a);
  assert.equal((await req()).status,404);
  f.local.prepare('UPDATE servers SET is_hidden=0 WHERE id=?').run(a);
  now+=26_000;
  assert.equal((await req()).status,200);
  assert.equal(f.changes.pointQueries-initial,5);
  for(const [period,view] of [[1,'tail'],[24,'bogus']])
    assert.equal((await handleMonitorLatency(new Request(path(a,view,period)),f.env,sys)).status,400);
});

test('failed latency single-flight is not a successful cache entry and does not start a follower query',async()=>{
  const key={}; let reads=0;
  const action=()=>readCachedLatency(key,'public:a:tail',async()=>{
    reads++;
    await new Promise(resolve=>setTimeout(resolve,25));
    throw new Error('unavailable');
  });
  const pair=await Promise.allSettled([action(),action()]);
  assert.equal(pair[0].reason.message,'unavailable');
  assert.ok(pair[1].reason instanceof MonitorLatencyBusyError);
  assert.equal(reads,1);
  const body=await readCachedLatency(key,'public:a:tail',async()=>({recovered:++reads}));
  assert.equal(JSON.parse(body).recovered,2);
});


test('old direct replay revision remains detectable after compaction; pure archive read adds no writes',async ()=>{
  const f=fixture(), probe=await f.task('tcp');
  await ensureDirect(f.db);
  const earlier=from+BLOCK, now=from+2*HOUR+60_000;
  f.local.prepare('INSERT INTO monitor_direct_epochs VALUES (?,?,1,?)').run(a,from,'[]');
  const records={};
  const insert=(tick,ms)=>records[probe.id+':1:'+tick]=[probe.id,1,1,tick,1,ms,null,null,'ok',0];
  insert(earlier+30_000,12);
  f.local.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)').run(a,earlier,from,JSON.stringify(records));
  await runDirectMaintenance(f.env,now);
  const ctx={env:f.env,from};
  const baseline=await readNodeLatency(f.db,a,24,false,now,ctx,'window');
  assert.deepEqual(baseline.direct_revisions,[[from,1,null]]);
  insert(earlier+60_000,34);
  f.local.prepare('UPDATE monitor_direct_blocks SET events=? WHERE node_id=? AND at=?').run(JSON.stringify(records),a,earlier);
  const before=f.changes.n;
  const tail=await readNodeLatency(f.db,a,24,false,now,ctx,'tail');
  assert.ok(tail.window.replace_from>earlier);
  assert.deepEqual(tail.series[0].points,[]);
  assert.deepEqual(tail.direct_revisions,[[from,1,1]]);
  assert.equal(f.changes.n,before);
  await runDirectMaintenance(f.env,now+HOUR);
  const after=await readNodeLatency(f.db,a,24,false,now+HOUR,ctx,'window');
  assert.deepEqual(after.direct_revisions,[[from,2,null]]);
  assert.deepEqual(after.series[0].points.map(p=>p.avg_latency_ms),[12,34]);
});


test('resuming gap uses same 30s records in bounded canonical hours, not a new 24h read',async(t)=>{
  const f=fixture(), one=await f.task('tcp');
  delete f.env.MONITOR_PACKED_FROM; // use the original SQLite history family for this gap fixture
  let now=from+3*HOUR+30_000;
  t.mock.method(Date,'now',()=>now);
  const events=[from+30_000,from+HOUR+30_000,from+2*HOUR+30_000,now];
  for(const time of events) await storeMonitorResults(f.db,a,[report(one,time,{latency_ms:23})],time);
  const req=(cursor,id=a)=>handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+id+'&hours=24&view=tail&after='+cursor),f.env,{is_public:'true'});
  const starting=from+15_000;
  const oneHour=await req(starting);
  assert.equal(oneHour.status,200);
  const first=await oneHour.json();
  assert.deepEqual(first.window,{mode:'tail',through:from+HOUR,start:from-23*HOUR,replace_from:from,has_more:true});
  assert.deepEqual(first.series[0].points.map(x=>x.bucket_start),[events[0]]);
  const sameHour=await req(starting+1);
  assert.deepEqual(await sameHour.json(),first);
  const second=await (await req(first.window.through)).json();
  const third=await (await req(second.window.through)).json();
  const last=await (await req(third.window.through)).json();
  assert.equal(last.window.has_more,false);
  assert.equal(last.window.through,now);
  assert.deepEqual([...second.series[0].points,...third.series[0].points,...last.series[0].points].map(p=>p.bucket_start),events.slice(1));
  assert.equal((await req('oops')).status,400);
  assert.equal((await req(now+1)).status,400);
  assert.equal((await req(now-24*HOUR)).status,409);
  assert.equal((await req(now-24*HOUR,b)).status,404);
});

test('closed-hour repair bounds and current auth on a shared cached result; plain 24h retains its legacy response',async(t)=>{
  const f=fixture(), one=await f.task('tcp');
  await ensureDirect(f.db);
  const now=from+3*HOUR+30_000;
  t.mock.method(Date,'now',()=>now);
  f.local.prepare('INSERT INTO monitor_direct_epochs VALUES (?,?,1,?)').run(a,from,'[]');
  for(const at of [from,from+HOUR,from+2*HOUR]) {
    const stamp=at+30_000;
    const rows={[one.id+':1:'+stamp]:[one.id,1,1,stamp,1,24,null,null,'ok',0]};
    f.local.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)').run(a,at,from,JSON.stringify(rows));
  }
  const req=async(id,what,site={is_public:'true'})=>handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+id+'&hours=24'+what),f.env,site);
  const key='&view=repair&after='+(from+HOUR);
  const first=f.changes.pointQueries, shares=f.rpc.shared;
  const [x,y]=await Promise.all([req(a,key),req(a,key)]);
  assert.equal(x.status,200);
  assert.equal(f.changes.pointQueries-first,1);
  const repair=await x.json();
  assert.deepEqual(repair,await y.json());
  assert.deepEqual(repair.series[0].points.map(p=>p.bucket_start),[from+HOUR+30_000]);
  assert.equal(repair.window.through,from+2*HOUR);
  assert.equal(repair.window.repair_hour,from+HOUR);
  assert.equal(f.rpc.shared,shares);
  for(const search of ['&view=repair','&view=repair&after='+(from+1),'&view=repair&after='+(from+3*HOUR)])
    assert.equal((await req(a,search)).status,400);
  assert.equal((await req(a,'&view=repair&after='+(from-24*HOUR))).status,409);
  assert.equal((await req(b,key)).status,404);
  assert.equal((await req(a,key,{is_public:'false'})).status,401);
  const recent=f.changes.pointQueries;
  const [old1,old2]=await Promise.all([req(a,''),req(a,'')]);
  const plain=await old1.json();
  assert.deepEqual(plain,await old2.json());
  assert.equal(f.changes.pointQueries-recent,1);
  for(const k of ['live_ws','window','direct_revisions','repair_supported']) assert.equal(Object.hasOwn(plain,k),false);
  for(const k of ['series_id','revision']) assert.equal(Object.hasOwn(plain.series[0],k),false);
  f.local.prepare('UPDATE servers SET is_hidden=1 WHERE id=?').run(a);
  assert.equal((await req(a,key)).status,404);
  assert.equal((await req(a,'')).status,404);
  f.local.close();
});


test('legacy open tab retains old graph and merges new points without a recurrent full-day read',async(t)=>{
  const f=fixture(), one=await f.task('tcp');
  await ensureDirect(f.db);
  let now=from+3*HOUR+20*60_000;
  t.mock.method(Date,'now',()=>now);
  const open=()=>handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+a+'&hours=24'),f.env,{is_public:'true'});
  f.local.prepare('INSERT INTO monitor_direct_epochs VALUES (?,?,1,?)').run(a,from,'[]');
  const insert=(tick,delay)=>{
    const ev={[one.id+':1:'+tick]:[one.id,1,1,tick,1,delay,null,null,'ok',0]};
    f.local.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)').run(a,Math.floor(tick/BLOCK)*BLOCK,from,JSON.stringify(ev));
  };
  const older=from+30_000, newer=now+30_000;
  insert(older,14);
  const view=async()=>{const res=await open();assert.equal(res.status,200);return res.json();};
  let p=await view();
  assert.deepEqual(p.series[0].points.map(x=>x.bucket_start),[older]);
  assert.equal(f.changes.lastPointFrom,now-24*HOUR);
  const queries=f.changes.pointQueries;
  insert(newer,0);
  now+=2*60_000;
  assert.deepEqual(await view(),p);
  assert.equal(f.changes.pointQueries,queries);
  now+=3*60_000;
  p=await view();
  assert.ok(!('window' in p) && !('series_id' in p.series[0]));
  assert.deepEqual(p.series[0].points.map(x=>[x.bucket_start,x.avg_latency_ms]),[[older,14],[newer,0]]);
  assert.equal(f.changes.lastPointFrom,Math.floor((now-15*60_000)/HOUR)*HOUR);
  assert.equal(f.changes.pointQueries,queries+1);
  now+=16*60_000;
  await view();
  assert.equal(f.changes.lastPointFrom,now-24*HOUR); // actually cold again
  f.local.close();
});


test('old mixed packed chart refreshes NextTrace endpoint fields without reading again its ICMP archive',async(t)=>{
  const f=fixture(), trace=await f.task('nexttrace_tcp'), icmp=await f.task('icmp');
  let now=from+3*HOUR+20*60_000;
  t.mock.method(Date,'now',()=>now);
  await ensureDirect(f.db);
  f.local.prepare('INSERT INTO monitor_direct_epochs VALUES (?,?,1,?)').run(a,from,'[]');
  const tick=from+30_000;
  const before={[icmp.id+':1:'+tick]:[icmp.id,1,1,tick,1,12,4,1,'ok',0]};
  f.local.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)').run(a,from,from,JSON.stringify(before));
  const send=async(lost)=>{await storeMonitorResults(f.db,a,[report(trace,now,{packets_sent:2,packets_lost:lost})],now);};
  const open=async()=>{
    const res=await handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+a+'&hours=24'),f.env,{is_public:'true'});
    assert.equal(res.status,200);
    const {series}=await res.json();
    assert.deepEqual(series.find(x=>x.task_id===icmp.id).points.map(p=>p.avg_latency_ms),[12]);
    return series.find(x=>x.task_id===trace.id);
  };
  await send(0);
  assert.equal((await open()).latest_packet_loss_pct,0);
  const heavy=f.changes.pointQueries;
  now+=60_000;
  await send(1);
  assert.equal((await open()).latest_packet_loss_pct,50);
  now+=181_000;
  assert.equal((await open()).latest_packet_loss_pct,null);
  assert.equal(f.changes.pointQueries,heavy);
  f.local.close();
});


test('five-minute overview materializes authoritative replay merges, handles old writes, and keeps raw detail',async(t)=>{
  const f=fixture(), tcp=await f.task('tcp'), icmp=await f.task('icmp');
  await ensureDirect(f.db);
  let now=from+2*HOUR+30*60_000;
  t.mock.method(Date,'now',()=>now);
  const at=from+HOUR+BLOCK;
  f.local.prepare('INSERT INTO monitor_direct_epochs VALUES (?,?,1,?)').run(a,from,JSON.stringify([tcp,icmp].map(t=>({...t,series_id:1}))));
  const bad=(task,time,packets={})=>report(task,time,{...packets,ok:false,latency_ms:null,code:'timeout'});
  const upload=async results=>{
    const input={schema:1,epoch:from,results};
    input.sha256=await directDigest(input);
    return storeDirectBlock(f.db,a,input,now);
  };
  const badIcmp=bad(icmp,at+30_000,{packets_sent:2,packets_lost:2});
  const okIcmp=report(icmp,at+60_000,{latency_ms:0,packets_sent:6,packets_lost:1});
  const badTCP=bad(tcp,at+30_000),okTCP=report(tcp,at+60_000,{latency_ms:20});
  await upload([badIcmp,badTCP]);
  await upload([badIcmp,okIcmp,okTCP]); // accepted first sample overlap is not counted twice
  const count=f.changes.n;
  await upload([badTCP,okIcmp,okTCP]);
  assert.equal(f.changes.n,count);
  const get=async(grain,view='window',after='')=>{
    const res=await handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+a+'&hours=24&view='+view+grain+after),f.env,{is_public:'true'});
    assert.equal(res.status,200);
    return res.json();
  };
  const seed=await get('&grain=300');
  assert.equal(seed.bucket_seconds,300);
  const packet=seed.series.find(t=>t.task_id===icmp.id).points[0];
  const delay=seed.series.find(t=>t.task_id===tcp.id).points[0];
  assert.deepEqual(packet,{bucket_start:at,avg_latency_ms:0,packet_loss_pct:37.5,probe_count:2,success_count:1});
  assert.deepEqual(delay,{bucket_start:at,avg_latency_ms:20,packet_loss_pct:null,probe_count:2,success_count:1});
  const raw=await get('');
  assert.equal(raw.bucket_seconds,30);
  assert.deepEqual(raw.series.find(t=>t.task_id===icmp.id).points.map(p=>[p.avg_latency_ms,p.packet_loss_pct]),[[null,100],[0,16.67]]);
  const read=f.local.prepare('SELECT summary_5m,events FROM monitor_direct_blocks WHERE node_id=? AND at=?');
  assert.ok(read.get(a,at).summary_5m);
  // Simulate a different older binary overwriting with an equal-byte length
  // (normal old binaries actually append). A byte length guard alone misses it.
  const old=read.get(a,at).events,changed=old.replace(',1,20,null,null,"ok"',',1,25,null,null,"ok"');
  assert.equal(old.length,changed.length);
  assert.notEqual(old,changed);
  f.local.prepare('UPDATE monitor_direct_blocks SET events=? WHERE node_id=? AND at=?').run(changed,a,at);
  assert.equal(read.get(a,at).summary_5m,null);
  now+=26_000;
  const repaired=await get('&grain=300','repair','&after='+(from+HOUR));
  assert.equal(repaired.series.find(t=>t.task_id===tcp.id).points[0].avg_latency_ms,25);
  await upload([bad(tcp,at+90_000)]);
  assert.ok(read.get(a,at).summary_5m);
  f.local.close();
});

test('mixed and ancient lanes aggregate the same five-minute packet counts and preserve TCP failures',async(t)=>{
  const f=fixture(), tcp=await f.task('tcp'),icmp=await f.task('icmp');
  await ensureDirect(f.db);
  const at=from+HOUR;
  const now=at+30*60_000;
  t.mock.method(Date,'now',()=>now);
  const before=at-BLOCK+30_000;
  await storeMonitorResults(f.db,a,[report(tcp,before,{ok:false,latency_ms:null,code:'timeout'})],before);
  await f.send([report(icmp,before,{latency_ms:15,packets_sent:4,packets_lost:1})],before);
  f.local.prepare('INSERT INTO monitor_direct_epochs VALUES (?,?,1,?)').run(a,at,'[]');
  const e={[tcp.id+':1:'+(at+30_000)]:[tcp.id,1,1,at+30_000,0,null,null,null,'timeout',0]};
  f.local.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)').run(a,at,at,JSON.stringify(e));
  const response=await handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+a+'&hours=24&view=window&grain=300'),f.env,{is_public:'true'});
  assert.equal(response.status,200);
  const data=await response.json();
  const p=data.series.find(x=>x.task_id===tcp.id).points.at(-1);
  assert.equal(p.bucket_start,at);assert.equal(p.probe_count,1);assert.equal(p.success_count,0);assert.equal(p.avg_latency_ms,null);
  const q=data.series.find(x=>x.task_id===icmp.id).points[0];
  assert.equal(q.bucket_start,at-BLOCK);assert.equal(q.packet_loss_pct,25);
});


test('deploying materialization does not backfill pre-existing direct rows; next legacy/new writer remains safe',async()=>{
  const f=fixture();
  f.local.exec(`CREATE TABLE monitor_direct_blocks(node_id TEXT NOT NULL,at INTEGER NOT NULL,epoch INTEGER NOT NULL,
    events TEXT NOT NULL CHECK(length(CAST(events AS BLOB))<=131072),PRIMARY KEY(node_id,at)) WITHOUT ROWID`);
  f.local.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)').run(a,from,from,'{}');
  const before=f.local.prepare('SELECT total_changes() n').get().n;
  await ensureDirect(f.db);
  assert.deepEqual(f.local.prepare('SELECT events,summary_5m FROM monitor_direct_blocks').all().map(r=>({...r})),[
    {events:'{}',summary_5m:null}
  ]);
  assert.equal(f.local.prepare('SELECT total_changes() n').get().n,before);
  f.local.close();
});


test('restored worker-side direct 30s chart clips edges and matches original raw SQL semantics',async(t)=>{
  const f=fixture(),icmp=await f.task('icmp'),tcp=await f.task('tcp');
  await ensureDirect(f.db);
  const lower=from+17*60_000+15_000;
  const now=lower+24*HOUR;
  const seedAnchor=Math.floor(now/10_000)*10_000;
  t.mock.method(Date,'now',()=>now);
  f.local.prepare('INSERT INTO monitor_direct_epochs VALUES (?,?,1,?)').run(a,from-3*HOUR,'[]');
  const stamp=from+17*60_000+30_000, latest=Math.floor(now/30_000)*30_000;
  const entries=[
    [icmp,lower-1000,1,99,4,0,1], // before the start: physical block fetched, sample excluded
    [icmp,stamp+3000,1,1.005,6,1,1],
    [icmp,stamp+8000,0,null,2,2,1], // same bucket weighted by actual packets
    [icmp,stamp+12000,1,99,3,0,99],  // no other series mixed in
    [tcp,stamp+1000,0,null,null,null,1],
    [tcp,stamp+31_000,1,0,null,null,1],
    [icmp,latest+1000,1,22,5,0,1],
    [icmp,Math.floor(seedAnchor/HOUR)*HOUR-2*HOUR-30_000,1,33,6,0,1],
    [icmp,Math.floor(seedAnchor/HOUR)*HOUR-2*HOUR,1,38,5,0,1],
    [icmp,now+1000,1,0,4,0,1], // same newest bucket but beyond the current time
  ];
  const blocks=new Map();
  for (const [task,at,ok,ms,sent,lost,series] of entries) {
    const start=Math.floor(at/BLOCK)*BLOCK, events=blocks.get(start)??{};
    events[task.id+':'+task.revision+':'+at]=[task.id,series,task.revision,at,ok,ms,sent,lost,ok?'ok':'timeout',0];
    blocks.set(start,events);
  }
  for (const [at,events] of blocks) f.local.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)')
    .run(a,at,from-3*HOUR,JSON.stringify(events));
  const req=mode=>handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+a+'&hours=24&view=window'+mode),f.env,{is_public:'true'});
  const fresh=await req('');
  assert.equal(fresh.status,200);
  const actual=await fresh.json();
  assert.equal(actual.bucket_seconds,30);
  const ic=actual.series.find(task=>task.task_id===icmp.id).points;
  assert.deepEqual(ic,[
    {bucket_start:stamp,avg_latency_ms:1,packet_loss_pct:37.5},
    {bucket_start:Math.floor(seedAnchor/HOUR)*HOUR-2*HOUR-30_000,avg_latency_ms:33,packet_loss_pct:0},
    {bucket_start:Math.floor(seedAnchor/HOUR)*HOUR-2*HOUR,avg_latency_ms:38,packet_loss_pct:0},
    {bucket_start:latest,avg_latency_ms:22,packet_loss_pct:0},
  ]);
  assert.deepEqual(actual.series.find(task=>task.task_id===tcp.id).points,[
    {bucket_start:stamp,avg_latency_ms:null,packet_loss_pct:null},
    {bucket_start:stamp+30_000,avg_latency_ms:0,packet_loss_pct:null},
  ]);
  assert.equal((await (await req('&grain=300')).json()).bucket_seconds,300); // installed theme compatibility
  const segment=async (part,anchor=seedAnchor,id=a)=>{
    const qs=part===0?'view=window&part=0':'view=seed&part='+part+'&anchor='+anchor;
    return handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+id+'&hours=24&'+qs),f.env,{is_public:'true'});
  };
  const parts=[];
  for (let i=0;i<9;i++) {
    const p=await segment(i);
    assert.equal(p.status,200);parts.push(await p.json());
  }
  const packed=assembleTaskLatencySeed(parts);
  assert.ok(packed);
  assert.deepEqual(packed.series,actual.series);
  assert.equal(assembleTaskLatencySeed(parts.slice(0,-1)),null);
  const overlap=structuredClone(parts);
  overlap[2].window.seed_end+=30_000;
  assert.equal(assembleTaskLatencySeed(overlap),null);
  assert.equal((await segment(7,seedAnchor-120_001)).status,400);
  f.local.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").run(a);
  assert.equal((await segment(1)).status,404);
  f.local.close();
});

test('primed latency slices accept one current server slot, never do historical reads for a stale hint',async(t)=>{
  const f=fixture(), task=await f.task('tcp');
  let now=from+2*HOUR+23_456;
  t.mock.method(Date,'now',()=>now);
  const anchor=Math.floor(now/10_000)*10_000;
  const request=async(part,pinned=true,at=anchor,id=a)=>{
    const mode=part===0?'window':'seed';
    return handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+id+'&hours=24&view='+mode+
      '&part='+part+(pinned?'&prime=1&anchor='+at:'')),f.env,{is_public:'true'});
  };
  await storeMonitorResults(f.db,a,[report(task,anchor-20_000)],anchor-20_000);
  const start=f.changes.pointQueries;
  const stale=await request(0,true,anchor-10_000);
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).error,'monitorLatencySeedAnchorStale');
  assert.equal(f.changes.pointQueries,start);
  assert.equal((await request(3)).status,400);
  assert.equal((await request(0,true,anchor+10_000)).status,400);
  const first=await Promise.all([0,1,2].map(part=>request(part)));
  assert.deepEqual(first.map(r=>r.status),[200,200,200]);
  const payload=await Promise.all(first.map(r=>r.json()));
  assert.deepEqual(payload.map(p=>p.window.through),[anchor,anchor,anchor]);
  assert.deepEqual(payload.map(p=>p.window.seed_part),[0,1,2]);
  assert.deepEqual(payload.map(p=>p.window.seed_prime_version),[1,1,1]);
  f.local.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").run(a);
  assert.equal((await request(1)).status,404);
  f.local.prepare("UPDATE servers SET is_hidden='0' WHERE id=?").run(a);
  now+=10_000;
  assert.equal((await request(1)).status,409);
  const fallback=await request(0,false);
  assert.equal((await fallback.json()).window.through,anchor+10_000);
  f.local.close();
});
