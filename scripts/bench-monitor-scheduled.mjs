// Standalone, ephemeral and local. Requires the project's Miniflare devDependency.
// BASELINE_ROOT is a checkout of b94bbb89538d9c028ab5661e31e20e8689c1ceac.
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { ensurePacked, BLOCK, HOUR } from '../src/features/monitoring/packed.js';
import { ensureDirect, runDirectMaintenance } from '../src/features/monitoring/direct.js';
import { saveMonitorTask } from '../src/features/monitoring/store.js';
import { handleMonitorLatency } from '../src/features/monitoring/handlers.js';
import { MetricsBroadcaster } from '../src/durable/MetricsBroadcaster.js';
import { taskLatencyStreamUntil } from '../src/features/monitoring/live.js';
import { mergeTaskLatencyWindow,mergeTaskLatencyRepair } from '../src/shared/taskLatencyWindow.js';
const mode=process.env.SCHEDULE||'mixed',hours=Number(process.env.BENCH_HOURS||24);
if (!['on','off','mixed'].includes(mode) || !Number.isInteger(hours) || hours<1 || hours>24) throw Error('SCHEDULE=on|off|mixed BENCH_HOURS=1..24');
const start=Date.UTC(2026,11,25,18), node='00000000-0000-4000-8000-000000000001';
const all=Array.from({length:24},(_,i)=>i);
const site={is_public:'true',wss_report_enabled:mode==='off'?'false':'true',
  wss_report_hours:mode==='mixed'?all.filter(h=>h<19||h>22):all};
const unix=Date.now;let time=start;
const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local")}}',compatibilityDate:'2025-10-01',d1Databases:['DB'],host:'127.0.0.1',port:0});
try {
  const raw=await mf.getD1Database('DB');
  // For SELECTs changed from .first() into .all(), all .first callsites below
  // use a unique primary key / LIMIT 1. Meta is emitted by workerd, not guessed.
  const measured=()=>({statements:0,d1RowsRead:0,d1RowsWritten:0,snapshotReads:0,http:0,full:0,short:0,bytes:0,wsMessages:0,wsBytes:0,wsPolicyRows:0});
  let counters=measured();
  const record=res=>{
    assert.equal(typeof res.meta?.rows_read,'number','local D1 did not provide rows_read');
    counters.statements++;counters.d1RowsRead+=res.meta.rows_read;counters.d1RowsWritten+=res.meta.rows_written;
    return res;
  };
  const stmt=ps=>({ps,bind(...v){return stmt(ps.bind(...v));},async all(){return record(await ps.all());},
    async run(){return record(await ps.run());},async first(col){const r=(await this.all()).results[0];return col?r?.[col]??null:r??null;}});
  const wrap=()=>{const db={prepare:s=>stmt(raw.prepare(s)),withSession:()=>db,async batch(rows){return (await raw.batch(rows.map(row=>row.ps))).map(record);}};return db;};
  const base=wrap();
  await raw.batch([
    'CREATE TABLE servers(id TEXT PRIMARY KEY,name TEXT,is_hidden TEXT,timestamp INTEGER,history_partition_id INTEGER)',
    'CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)',
  ].map(s=>raw.prepare(s)));
  await raw.prepare('INSERT INTO servers VALUES(?,?,?,0,1)').bind(node,'test','0').run();
  await raw.prepare('INSERT INTO settings VALUES(?,?)').bind('site_options',JSON.stringify(site)).run();
  for(let i=0;i<4;i++) await saveMonitorTask(base,{id:null,revision:null,name:'test '+i,kind:i%2?'tcp':'icmp',target:'fixture.invalid',interval_seconds:30,timeout_seconds:2,enabled:true,node_mode:'selected',sort_order:null,node_ids:[node]},start-26*HOUR);
  await ensurePacked(base);await ensureDirect(base);
  const tasks=(await raw.prepare('SELECT id,kind,revision,series_id FROM monitor_tasks ORDER BY id').all()).results;
  await raw.prepare('INSERT INTO monitor_direct_epochs VALUES(?,?,1,?)').bind(node,start-26*HOUR,JSON.stringify(tasks)).run();
  const upsert=at=>{
    const rows={};for(const t of tasks) for(let stamp=at;stamp<at+BLOCK;stamp+=30000){
      const ok=stamp%510000===0?0:1;
      rows[t.id+':1:'+stamp]=[t.id,1,1,stamp,ok,ok?20:null,t.kind==='icmp'?4:null,t.kind==='icmp'?(ok?0:4):null,ok?'ok':'timeout',0];
    }
    return raw.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES(?,?,?,?)').bind(node,at,start-26*HOUR,JSON.stringify(rows));
  };
  let stmts=[];
  for(let at=start-24*HOUR;at<start-BLOCK;at+=BLOCK){
    stmts.push(upsert(at));
    if (stmts.length===32){await raw.batch(stmts);stmts=[];}
  }
  if(stmts.length)await raw.batch(stmts);
  Date.now=()=>time;
  const db=wrap(),env={DB:db,API_SECRET:'fixture',MONITOR_PACKED_FROM:String(start-26*HOUR),
    METRICS_BROADCASTER:{},MONITOR_BUFFER:{idFromName(){throw Error('unexpected legacy read');}},
    MONITOR_SNAPSHOT:{idFromName:x=>x,get:()=>({fetch:async()=>{counters.snapshotReads++;return Response.json({nodes:{}});}})}};
  await ensurePacked(db);await ensureDirect(db);
  globalThis.WebSocketRequestResponsePair=class {};
  const open=[];
  const stats=Object.keys(counters),total=measured();
  let lastFresh=0,seenUntil=null,attachment={scope:node,latencyScope:node,serverIds:[node]};
  const socket={deserializeAttachment:()=>attachment,serializeAttachment:x=>{attachment=x;},
    send(body){if(JSON.parse(body).type!=='taskLatency')return;
      counters.wsMessages++;counters.wsBytes+=Buffer.byteLength(body);lastFresh=time;}};
  const publisher=new MetricsBroadcaster({setWebSocketAutoResponse(){},getWebSockets:()=>open},env);
  const req=async(view,at)=>{
    const res=await handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+node+
      '&hours=24&view='+view+(at===undefined?'':'&after='+at)),env,site);
    const body=await res.text();
    assert.equal(res.status,200,body.slice(0,80));
    counters.bytes+=Buffer.byteLength(body);
    counters.http++;counters[view==='window'?'full':'short']++;
    return JSON.parse(body);
  };
  await runDirectMaintenance({DB:raw},start);
  let prior=await req('window'),lastHttp=start,cold=counters,repairs=0;
  counters=measured();
  const lateHour=start-3*HOUR;
  for(let i=1;i<=hours*60;i++){
    time=start+i*60_000;
    if(i%60===0) await runDirectMaintenance({DB:raw},time);
    if(i%5===2) await upsert(time-7*60_000).run();
    if(i===72) {
      const tick=lateHour+1_000,t=tasks[0],key=t.id+':1:'+tick;
      const {events}=await raw.prepare('SELECT events FROM monitor_direct_blocks WHERE node_id=? AND at=?').bind(node,lateHour).first();
      const block=JSON.parse(events);block[key]=[t.id,1,1,tick,1,80,t.kind==='icmp'?4:null,t.kind==='icmp'?4:null,'ok',0];
      await raw.prepare('UPDATE monitor_direct_blocks SET events=? WHERE node_id=? AND at=?').bind(JSON.stringify(block),node,lateHour).run();
    }
    const shouldConnect=!!prior.live_ws_until&&time<prior.live_ws_until;
    if(shouldConnect&&!open.length){
      open.push(socket);
      await publisher.webSocketMessage(socket,JSON.stringify({type:'taskLatencySubscribe',node}));
    } else if(!shouldConnect && open.length){
      await publisher.webSocketMessage(socket,JSON.stringify({type:'taskLatencyUnsubscribe',node}));
      open.pop();lastFresh=0;
    }
    // Existing Agent/DO streaming sends its one permitted direct preview per
    // minute. Meter actual chart publisher + SQL; no new Agent transport.
    if (taskLatencyStreamUntil(site,time)!==null && open.length) {
      const before=counters.d1RowsRead;
      const samples=tasks.map(t=>({id:t.id,revision:t.revision,checked_at:time-1000,
        ok:true,latency_ms:20,packets_sent:t.kind==='icmp'?4:null,packets_lost:t.kind==='icmp'?0:null}));
      await publisher._broadcastTaskLatency(node,{samples,roster:tasks});
      counters.wsPolicyRows+=counters.d1RowsRead-before;
    }
    const healthy=shouldConnect&&lastFresh>0&&time-lastFresh<150_000;
    if(time-lastHttp>=(healthy?600_000:300_000)){
      const tail=await req('tail');lastHttp=time;
      seenUntil=tail.live_ws_until;
      prior=mergeTaskLatencyWindow(prior,tail);
      assert.ok(prior,'maintenance must not reseed the 24h chart');
      const hour=prior.repair_hours?.[0];
      if(hour!==undefined){
        const patch=await req('repair',hour);
        prior=mergeTaskLatencyRepair(prior,patch,hour);
        assert.ok(prior);
        repairs++;
        if(hour===lateHour) {
          const changed=prior.series.find(x=>x.task_id===tasks[0].id).points.find(x=>x.bucket_start===lateHour);
          assert.equal(changed.avg_latency_ms,50);
        }
      }
    }
    if(i%60===0){
      console.log(JSON.stringify({mode,hour:i/60,repairs,seenUntil,...counters}));
      assert.equal(counters.full,0);assert.equal(counters.d1RowsWritten,0);
      if(mode==='off'){assert.equal(counters.wsMessages,0);assert.equal(counters.wsPolicyRows,0);}
      stats.forEach(k=>total[k]+=counters[k]);
      counters=measured();repairs=0;
    }
  }
  console.log(JSON.stringify({mode,hours,cold,steady:total}));
} finally {Date.now=unix;await mf.dispose();}
