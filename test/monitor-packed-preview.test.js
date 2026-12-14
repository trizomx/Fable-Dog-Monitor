import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readMonitorFleet } from '../src/features/monitoring/snapshot.js';
import { MonitorSnapshot } from '../src/durable/MonitorSnapshot.js';
import { MonitorBuffer } from '../src/durable/MonitorBuffer.js';
import { HOUR,BLOCK,ensurePacked,prunePacked } from '../src/features/monitoring/packed.js';
import { handleMonitorAgent,handleMonitorLatency,persistInlineMonitorReport } from '../src/features/monitoring/handlers.js';
import { saveMonitorTask,storeMonitorResults,readNodeLatency,readMonitorHistory,serviceLinkEvidence,listMonitorTasks,pruneMonitorHistory,listMonitorPlan } from '../src/features/monitoring/store.js';

const from=Math.floor(Date.now()/HOUR)*HOUR-HOUR*3;
const a='00000000-0000-0000-0000-000000000001', b='00000000-0000-0000-0000-000000000002';
const report=(task,time,extra={})=>({id:task.id,revision:task.revision,checked_at:time,ok:true,latency_ms:10,code:'ok',...extra});
const fixture=()=>{
  const local=new DatabaseSync(':memory:');
  local.exec("CREATE TABLE servers (id TEXT PRIMARY KEY,name TEXT,is_hidden TEXT,timestamp INTEGER,history_partition_id INTEGER); INSERT INTO servers VALUES ('"+a+"','public','0',0,1),('"+b+"','private','1',0,2)");
  const changes={ n:0, blockReads:0 };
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
