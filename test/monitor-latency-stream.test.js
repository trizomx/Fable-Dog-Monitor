import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { MetricsBroadcaster } from '../src/durable/MetricsBroadcaster.js';
import { handleMonitorLatency,persistMonitoringFrame } from '../src/features/monitoring/handlers.js';
import { monitorSnapshotStub } from '../src/features/monitoring/snapshot.js';
import { MonitorSnapshot } from '../src/durable/MonitorSnapshot.js';
import { saveMonitorTask } from '../src/features/monitoring/store.js';
import { ensurePacked, BLOCK,HOUR } from '../src/features/monitoring/packed.js';
import { directDigest,ensureDirect,storeDirectBlock } from '../src/features/monitoring/direct.js';
import { taskLatencyStreamUntil } from '../src/features/monitoring/live.js';
import { addLatencyFrame,emptyLatencyLedger,parseTaskLatencyFrame,projectTaskLatency } from '../themes/nezha/src/lib/task-latency-stream.ts';

const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002';
const now=Math.floor(1798200000000/BLOCK)*BLOCK, first=now-24*HOUR, validFrom=first-2*HOUR;
const site={is_public:'true'};
const request=(hours=24,query='')=>new Request('https://synthetic.invalid/api/monitor/latency?id='+a+'&hours='+hours+query);
const fixedCase=(t,callback)=>{ const prev=Date.now;Date.now=()=>now;t.after(()=>{Date.now=prev;});return callback();};
globalThis.WebSocketRequestResponsePair=class {};

function fixture() {
  const db0=new DatabaseSync(':memory:');
  db0.exec(`PRAGMA temp_store=MEMORY;
    CREATE TABLE servers(id TEXT PRIMARY KEY,name TEXT,is_hidden TEXT,timestamp INTEGER,history_partition_id INTEGER);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  db0.prepare('INSERT INTO servers VALUES(?,?,?,?,?)').run(a,'A','0',0,1);
  db0.prepare('INSERT INTO servers VALUES(?,?,?,?,?)').run(b,'B','0',0,2);
  const setPolicy=(active)=>db0.prepare("INSERT INTO settings VALUES ('site_options',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(active));
  setPolicy(site);
  const tracker={policyReads:0,policyRows:0,historyReads:0,historyRows:0,snapshotReads:0,snapshotWrites:0,postBytes:0,posts:0};
  const db={
    withSession(){return db;},
    prepare(sql){function bound(...args){
      const run=mode=>{
        const ps=db0.prepare(sql), idx=[...new Set([...sql.matchAll(/\?(\d+)/g)].map(m=>Number(m[1])))];
        const actual=idx.length?ps[mode](Object.fromEntries(idx.map(i=>['?'+i,args[i-1]])),...args.slice(Math.max(...idx))):ps[mode](...args);
        if(sql.startsWith('WITH public_nodes AS')){tracker.policyReads++;tracker.policyRows+=actual.length;}
        if(sql.includes('fine AS MATERIALIZED')){tracker.historyReads++;tracker.historyRows+=actual.length;}
        return actual;
      };
      return {bind:bound, async first(){return run('get')??null;},async all(){const before=db0.prepare('SELECT total_changes() AS n').get().n;const results=run('all');return {results,meta:{changes:db0.prepare('SELECT total_changes() AS n').get().n-before}};},
        async run(){return {meta:{changes:run('run').changes}};}, async exec(){return /RETURNING|^SELECT|^PRAGMA/i.test(sql)?this.all():this.run();}};
    }return bound();},
    async batch(rows){return Promise.all(rows.map(row=>row.exec()));},
  };
  const cache=new Map(), sockets=[];
  const snapshot=new MonitorSnapshot({storage:{
    get:async k=>Array.isArray(k)?new Map(k.filter(id=>cache.has(id)).map(id=>[id,structuredClone(cache.get(id))])):structuredClone(cache.get(k)),
    put:async(k,v)=>cache.set(k,structuredClone(v)),
  }});
  const env={DB:db,API_SECRET:'synthetic-agent-secret',MONITOR_PACKED_FROM:String(validFrom),
    METRICS_BROADCASTER:{},MONITOR_BUFFER:{idFromName:id=>id,get:id=>({fetch:async()=>{
      if(id!==b)throw Error('unexpected legacy read');return Response.json({blocks:{},latest:{}});
    }})},MONITOR_SNAPSHOT:{idFromName:x=>x,get:()=>({fetch:async(url,opts)=>{
      if(String(url).endsWith('/read'))tracker.snapshotReads++;
      if(String(url).endsWith('/write'))tracker.snapshotWrites++;
      return snapshot.fetch(new Request(url,opts));
    }})}};
  const broadcaster=new MetricsBroadcaster({setWebSocketAutoResponse(){},getWebSockets:()=>sockets},env);
  const interests=(node,initial=node)=>{
    let attachment={scope:node,latencyScope:initial,serverIds:[node]};
    const ws={out:[],send(s){this.out.push(s);},serializeAttachment(x){attachment=x;},deserializeAttachment(){return attachment;}};
    sockets.push(ws);return ws;
  };
  const subscribe=(ws,node)=>broadcaster.webSocketMessage(ws,JSON.stringify({type:'taskLatencySubscribe',node}));
  const points=async()=>{
    for(let i=0;i<4;i++) await saveMonitorTask(db,{
      id:null,revision:null,name:'probe-'+i,kind:'icmp',target:'synthetic.invalid',interval_seconds:30,
      timeout_seconds:3,enabled:true,node_mode:'selected',sort_order:null,node_ids:[a],
    },first-1000);
    const tasks=db0.prepare('SELECT id,series_id,revision,kind,interval_seconds,timeout_seconds FROM monitor_tasks ORDER BY id').all();
    await ensurePacked(db);await ensureDirect(db);
    db0.prepare('INSERT INTO monitor_direct_epochs VALUES(?,?,1,?)').run(a,first-BLOCK,JSON.stringify(tasks));
    const block=db0.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES(?,?,?,?)');
    db0.exec('BEGIN');
    for(let at=first;at<now;at+=BLOCK){
      const raw={};for(const task of tasks) for(let at0=at;at0<at+BLOCK;at0+=30_000)
        raw[task.id+':1:'+at0]=[task.id,task.series_id,1,at0,1,10,4,0,'ok',0];
      block.run(a,at,first-BLOCK,JSON.stringify(raw));
    }
    db0.exec('COMMIT');
    return tasks;
  };
  const emit=(samples,roster)=>broadcaster._broadcastTaskLatency(a,{samples,roster});
  return {db0,env,tracker,broadcaster,sockets,interests,subscribe,points,emit,setPolicy};
}
const events=(tasks,at)=>tasks.map((task,i)=>({id:task.id,revision:1,checked_at:at,ok:i!==0,latency_ms:i===0?null:0,code:i===0?'timeout':'ok',packets_sent:4,packets_lost:i===0?4:0}));
const written=(ws)=>ws.out.map(m=>JSON.parse(m)).filter(x=>x.type==='taskLatency');

test('actual broadcaster entry point checks public/Turnstile, node and task scope on every projected batch',t=>fixedCase(t,async()=>{
  const f=fixture(),tasks=await f.points();
  const ws=f.interests(a),uninterested=f.interests(a),cross=f.interests(b),home=f.interests('all');
  for(const sock of [cross,home]) await f.subscribe(sock,a);
  await f.subscribe(ws,a);
  const feed=events(tasks,now);
  await f.emit(feed,tasks);
  assert.equal(written(ws).length,1);
  assert.equal(written(ws)[0].live[0][4],null);
  assert.equal(written(ws)[0].live[1][4],0);
  assert.deepEqual([uninterested,cross,home].map(x=>written(x).length),[0,0,0]);
  f.db0.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").run(a);
  await f.emit(feed,tasks);assert.equal(written(ws).length,1);
  f.db0.prepare("UPDATE servers SET is_hidden='0' WHERE id=?").run(a);
  f.setPolicy({is_public:'false'});await f.emit(feed,tasks);assert.equal(written(ws).length,1);
  f.setPolicy({is_public:'true',turnstile_enabled:'true'});await f.emit(feed,tasks);assert.equal(written(ws).length,1);
  f.setPolicy(site);await f.emit([{...feed[0],revision:999}],tasks);
  assert.equal(written(ws).length,1);
  f.db0.prepare('DELETE FROM monitor_task_nodes WHERE task_id=?').run(tasks[0].id);
  await f.emit(feed,tasks);assert.equal(written(ws).at(-1).live.length,3);
  await f.broadcaster.webSocketMessage(ws,JSON.stringify({type:'subscribe',scope:b,ids:[b]}));
  await f.subscribe(ws,b);await f.emit(feed,tasks);assert.equal(written(ws).length,2);
  const noAudience=f.tracker.policyReads;await f.emit(feed,tasks);assert.equal(f.tracker.policyReads,noAudience);
}));

test('validated preview and actually committed archive before fan-out; retries preserve storage ACK',t=>fixedCase(t,async()=>{
  const f=fixture(),tasks=await f.points(),epoch=first-BLOCK;
  assert.ok(monitorSnapshotStub(f.env));
  const time=now-BLOCK-120000+1;
  const historic=events(tasks,time);
  const block={schema:1,epoch,results:historic};
  block.sha256=await directDigest(block);
  const preview={schema:1,epoch,id:'0'.repeat(32),results:events(tasks,now)};
  let feed;
  const result=await persistMonitoringFrame(f.env,a,null,null,null,{live:preview,block},now,null,x=>{feed=x;});
  assert.ok(result?.directArchive);assert.equal(result.directPreview,preview.id);
  assert.equal(feed.samples.length,4);assert.equal(feed.roster.length,4);
  assert.ok(!JSON.stringify(result).includes('latencyArchive'));
  const again=await storeDirectBlock(f.env.DB,a,block,now);
  assert.equal(again.accepted.length,4);assert.ok(!('latencyArchive' in again));
  const bad={...block,sha256:'f'.repeat(64)};
  const rejected=await persistMonitoringFrame(f.env,a,null,null,null,{block:bad},now);
  assert.equal(rejected,null);
}));


test('existing UTC schedule turns chart stream off and on even if ordinary metric socket stays open',async(t)=>{
  let tick=now;
  const hour=new Date(now).getUTCHours();
  const policy={is_public:'true',wss_report_enabled:'true',wss_report_hours:[hour,(hour+2)%24]};
  const end=(Math.floor(now/HOUR)+1)*HOUR;
  t.mock.method(Date,'now',()=>tick);
  const f=fixture(),tasks=await f.points(),ws=f.interests(a);
  f.setPolicy(policy);
  const read=async(sys=policy,path='&view=window')=>{
    const r=await handleMonitorLatency(request(24,path),f.env,sys);
    assert.equal(r.status,200);return r.json();
  };
  assert.equal(taskLatencyStreamUntil(policy,tick),end);
  const initial=await read();
  assert.equal(initial.live_ws_until,end);
  assert.ok(!('_stream_current_direct' in initial));
  const gap=await read(policy,'&view=tail&after='+(tick-60_000));
  assert.equal(gap.live_ws_until,end);
  await saveMonitorTask(f.env.DB,{id:null,revision:null,name:'older Agent',kind:'tcp',
    target:'synthetic.invalid',interval_seconds:30,timeout_seconds:3,enabled:true,
    node_mode:'selected',sort_order:null,node_ids:[b]},first-1000);
  const spare=await handleMonitorLatency(new Request(request(24,'&view=window').url.replace(a,b)),f.env,policy);
  assert.equal(spare.status,200);
  const legacy=await spare.json();
  assert.equal(legacy.series.length,1);
  assert.equal(legacy.live_ws_until,null);
  assert.ok(!('live_ws_until' in await read(policy,'')));
  await f.subscribe(ws,a);
  await f.emit(events(tasks,tick),tasks);
  assert.equal(written(ws).length,1);
  tick=end;
  assert.equal((await read(policy,'&view=tail')).live_ws_until,null);
  await f.emit(events(tasks,tick),tasks);
  assert.equal(written(ws).length,1);
  tick=end+HOUR;
  assert.equal((await read(policy,'&view=tail')).live_ws_until,end+2*HOUR);
  await f.emit(events(tasks,tick),tasks);
  assert.equal(written(ws).length,2);
  f.setPolicy({...policy,wss_report_enabled:false});
  await f.emit(events(tasks,tick),tasks);
  assert.equal(written(ws).length,2);
  assert.equal((await read({...policy,wss_report_enabled:false})).live_ws_until,null);
  assert.equal((await read({...policy,turnstile_enabled:'true'})).live_ws_until,null);
  f.db0.close();
});

test('browser overlay keeps true zero and failures, accepts no revoked task or revision',()=>{
  const task={task_id:'sample',series_id:1,revision:1,name:'A',kind:'icmp',points:[]};
  const base={id:a,bucket_seconds:30,hours:24,window:{through:now},series:[task]};
  const led=emptyLatencyLedger();
  const f=parseTaskLatencyFrame({node:a,live:[[task.task_id,1,1,now+30_000,0,4,0],[task.task_id,1,1,now+60_000,null,4,4],[task.task_id,1,2,now,99,4,4]],archive:[]});
  assert.ok(addLatencyFrame(led,f,now+60_000));
  assert.equal(addLatencyFrame(led,f,now+60_000),false);
  assert.deepEqual(projectTaskLatency(base,led,now+60_000).series[0].points.map(x=>[x.avg_latency_ms,x.packet_loss_pct]),[[0,0],[null,100]]);
  assert.equal(projectTaskLatency(base,led,now+25*HOUR).series[0].points.length,0);
});


test('5m live overlay merges unique preview points, shows timeout counts, and leaves sealed D1 values untouched',()=>{
  const task={task_id:'sample',series_id:1,revision:1,name:'public probe',kind:'icmp',
    points:[{bucket_start:now-BLOCK,avg_latency_ms:35,packet_loss_pct:10}],
    preview_samples:[[now+1000,1,6,1,20]]};
  const base={id:a,bucket_seconds:300,hours:24,window:{through:now+10_000},series:[task]};
  const led=emptyLatencyLedger();
  const frame=parseTaskLatencyFrame({node:a,live:[
    [task.task_id,1,1,now-BLOCK+1000,0,4,0], // prior closed bucket cannot be altered
    [task.task_id,1,1,now+1000,20,6,1],     // same shared Snapshot identity, not an extra sample
    [task.task_id,1,1,now+30000,null,2,2],   // failed probe, counts as all packets lost
    [task.task_id,1,1,now+60000,0,2,0]      // true success with zero latency
  ],archive:[]});
  addLatencyFrame(led,frame,now+120000);
  const result=projectTaskLatency(base,led,now+120000).series[0].points;
  assert.deepEqual(result,[
    task.points[0],
    {bucket_start:now,avg_latency_ms:10,packet_loss_pct:30,probe_count:3,success_count:2,provisional:true}
  ]);
});
