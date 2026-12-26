// Standalone, ephemeral and local. Requires the project's Miniflare devDependency.
// BASELINE_ROOT is a checkout of b94bbb89538d9c028ab5661e31e20e8689c1ceac.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Miniflare } from 'miniflare';
import { ensurePacked, BLOCK, HOUR } from '../src/features/monitoring/packed.js';
import { ensureDirect, runDirectMaintenance } from '../src/features/monitoring/direct.js';
import { saveMonitorTask } from '../src/features/monitoring/store.js';
import { handleMonitorLatency } from '../src/features/monitoring/handlers.js';
const rollover=process.env.ROLLOVER==='1';
const hours = Number(process.env.BENCH_HOURS||3);
const prevRoot=process.env.BASELINE_ROOT;
if (!prevRoot) throw Error('Provide BASELINE_ROOT pointing at the exact old checkout.');
const old=(await import(pathToFileURL(resolve(prevRoot,'src/features/monitoring/handlers.js')))).handleMonitorLatency;
const start=Math.floor(1798200000000/HOUR)*HOUR, node='00000000-0000-4000-8000-000000000001';
const site={is_public:'true'}, unix=Date.now;
let time=start;
const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local")}}',compatibilityDate:'2025-10-01',d1Databases:['DB'],host:'127.0.0.1',port:0});
try {
  const raw=await mf.getD1Database('DB');
  // For SELECTs changed from .first() into .all(), all .first callsites below
  // use a unique primary key / LIMIT 1. Meta is emitted by workerd, not guessed.
  const measured=()=>({statements:0,d1RowsRead:0,d1RowsWritten:0,snapshotReads:0,http:0,full:0,short:0,bytes:0});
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
  const tasks=(await raw.prepare('SELECT id,kind FROM monitor_tasks ORDER BY id').all()).results;
  await raw.prepare('INSERT INTO monitor_direct_epochs VALUES(?,?,1,?)').bind(node,start-26*HOUR,JSON.stringify(tasks)).run();
  const upsert=at=>{
    const rows={};for(const t of tasks) for(let stamp=at;stamp<at+BLOCK;stamp+=30000){
      const ok=stamp%510000===0?0:1;
      rows[t.id+':1:'+stamp]=[t.id,1,1,stamp,ok,ok?20:null,t.kind==='icmp'?4:null,t.kind==='icmp'?(ok?0:4):null,ok?'ok':'timeout',0];
    }
    return raw.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES(?,?,?,?)').bind(node,at,start-26*HOUR,JSON.stringify(rows));
  };
  let stmts=[];
  for(let at=start-24*HOUR;at<(rollover?start-BLOCK:start+2*HOUR);at+=BLOCK){
    stmts.push(upsert(at));
    if (stmts.length===32){await raw.batch(stmts);stmts=[];}
  }
  if(stmts.length)await raw.batch(stmts);
  Date.now=()=>time;
  if (rollover) {
    const {mergeTaskLatencyWindow,mergeTaskLatencyRepair}=await import('../themes/nezha/src/features/network-monitor/task-latency-window.ts');
    const db=wrap(), env={DB:db,API_SECRET:'fixture',MONITOR_PACKED_FROM:String(start-26*HOUR),
      MONITOR_BUFFER:{idFromName(){throw Error('unexpected legacy read');}},
      MONITOR_SNAPSHOT:{idFromName:x=>x,get:()=>({fetch:async()=>{counters.snapshotReads++;return Response.json({nodes:{}});}})}};
    await ensurePacked(db); await ensureDirect(db);
    const req=async(view,at)=>{
      const res=await handleMonitorLatency(new Request('https://fixture.invalid/api/monitor/latency?id='+node+'&hours=24&view='+view+(at===undefined?'':'&after='+at)),env,site);
      assert.equal(res.status,200,await res.clone().text().then(x=>x.slice(0,100)));
      const bytes=(await res.clone().arrayBuffer()).byteLength;
      counters.bytes+=bytes;counters.http++;counters[view==='window'?'full':'short']++;
      return res.json();
    };
    let prior, repairPerHour=0;
    const checkHour=start-3*HOUR, checkedAt=checkHour+1000;
    const probe=tasks[0];
    for(let i=0;i<=hours*60;i++){
      time=start+i*60000;
      if(i%60===0) await runDirectMaintenance({DB:raw},time);
      // The last aligned block only seals at +2 minutes in the next hour.
      if(i%5===2) await upsert(time-7*60000).run();
      if(i===0){prior=await req('window');counters=measured();continue;}
      if(i===72) {
        // A demonstrably late additional observation in an already sealed
        // bucket, not just an ordinary change to the maintenance marker.
        const key=probe.id+':1:'+checkedAt;
        const block=await raw.prepare('SELECT events FROM monitor_direct_blocks WHERE node_id=? AND at=?').bind(node,checkHour).first();
        const events=JSON.parse(block.events);
        events[key]=[probe.id,1,1,checkedAt,1,80,probe.kind==='icmp'?4:null,probe.kind==='icmp'?4:null,'ok',0];
        await raw.prepare('UPDATE monitor_direct_blocks SET events=? WHERE node_id=? AND at=?').bind(JSON.stringify(events),node,checkHour).run();
      }

      if(i%5===0) {
        const tail=await req('tail');
        prior=mergeTaskLatencyWindow(prior,tail);
        assert.ok(prior,'hourly maintenance must not request a 24h reseed');
        const hour=prior.repair_hours?.[0];
        if(hour!==undefined) {
          const patch=await req('repair',hour);
          prior=mergeTaskLatencyRepair(prior,patch,hour);
          assert.ok(prior);
          assert.ok(!prior.repair_hours.includes(hour));
          repairPerHour++;
          if(hour===checkHour) {
            const point=prior.series.find(t=>t.task_id===probe.id).points.find(p=>p.bucket_start===checkHour);
            assert.equal(point.avg_latency_ms,50);
            if(probe.kind==='icmp') assert.equal(point.packet_loss_pct,50);
          }
        }
      }
      if(i%60===0) {
        console.log(JSON.stringify({mode:'http-rollover',hour:i/60,repairPerHour,...counters}));
        assert.equal(counters.full,0);
        assert.ok(counters.d1RowsRead<100_000);
        counters=measured();repairPerHour=0;
      }
    }
    assert.ok(!prior.repair_hours.length);
  }
  if(!rollover) for(const mode of ['original','http','old-tab']){
    if(process.env.MODE && process.env.MODE!==mode)continue;
    for(const n of (process.env.VIEWERS||'1,20').split(',').map(Number)){
      time=start;
      const db=wrap(),env={DB:db,API_SECRET:'fixture',MONITOR_PACKED_FROM:String(start-26*HOUR),
        MONITOR_BUFFER:{idFromName(){throw Error('unexpected legacy read');}},
        MONITOR_SNAPSHOT:{idFromName:x=>x,get:()=>({fetch:async()=>{counters.snapshotReads++;return Response.json({nodes:{}});}})}};
      // Initialize schema checks outside measurements (warm production schemas).
      await ensurePacked(db); await ensureDirect(db);
      const result={}; const wave=async(view,after)=>{
        const h=mode==='original'?old:handleMonitorLatency;
        await Promise.all(Array.from({length:n},async()=>{
          const suffix=view?'&view='+view+(after?'&after='+after:''):'';
          const res=await h(new Request('https://fixture.invalid/api/monitor/latency?id='+node+'&hours=24'+suffix),env,site);
          assert.equal(res.status,200,await res.clone().text().then(x=>x.slice(0,100)));
          const bytes=(await res.arrayBuffer()).byteLength;counters.bytes+=bytes;counters.http++;
          if(view==='tail')counters.short++;else counters.full++;
        }));
      };
      counters=measured();await wave(mode==='http'?'window':'');
      result.cold=counters;counters=measured();
      for(let i=1;i<=60;i++){
        time=start+i*60000;
        if(mode!=='http'||i%5===0) await wave(mode==='http'?'tail':'');
      }
      result.hour=counters;counters=measured();
      // Warm 20-minute return, one hour-aligned gap chunk.
      time+=20*60000;await wave(mode==='http'?'tail':'',mode==='http'?start+HOUR:undefined);
      result.reconnect=counters;
      console.log(JSON.stringify({mode,viewers:n,scope:'same binding/wave; 4 tasks, 30s; history endpoint only; no Agent or site-config costs',...result}));
    }
  }
} finally {Date.now=unix;await mf.dispose();}
