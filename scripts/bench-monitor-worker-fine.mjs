// Workerd D1 billing instrumentation. Local fixture only.
// BASELINE_ROOT points to the exact previous e663eb4 checkout.
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { directDigest, ensureDirect, storeDirectBlock, summarizeDirectBlock } from '../src/features/monitoring/direct.js';
import { BLOCK,HOUR,ensurePacked } from '../src/features/monitoring/packed.js';
import { saveMonitorTask } from '../src/features/monitoring/store.js';
import { assembleTaskLatencySeed } from '../themes/nezha/src/features/network-monitor/task-latency-seed.ts';
import { appendDirectFinePoints } from '../src/features/monitoring/direct-fine.js';
import { handleMonitorLatency } from '../src/features/monitoring/handlers.js';
const previous=process.env.BASELINE_ROOT;
if (!previous) throw Error('Use BASELINE_ROOT for the previous production tree');
const {handleMonitorLatency: baseline}=await import(pathToFileURL(resolve(previous,'src/features/monitoring/handlers.js')));

const now=Date.UTC(2026,11,26,0,40), epoch=Math.floor((now-26*HOUR)/HOUR)*HOUR;
const fixtureNode=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const site={is_public:'true',wss_report_enabled:'false'},nativeNow=Date.now;
const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local")}}',compatibilityDate:'2025-10-01',d1Databases:['DB'],host:'127.0.0.1',port:0});
try {
  const raw=await mf.getD1Database('DB');
  const empty=()=>({queries:0,reads:0,writes:0,snapshot:0});
  let meter=empty();
  const record=res=>{
    assert.equal(typeof res.meta?.rows_read,'number');
    meter.queries++;meter.reads+=res.meta.rows_read;meter.writes+=res.meta.rows_written;return res;
  };
  const stmt=ps=>({ps,bind(...v){return stmt(ps.bind(...v));},async all(){return record(await ps.all());},
    async run(){return record(await ps.run());},async first(col){const r=(await this.all()).results[0];return col?r?.[col]??null:r??null;}});
  const db={prepare:s=>stmt(raw.prepare(s)),withSession:()=>db,async batch(rows){
     return (await raw.batch(rows.map(row=>row.ps))).map(record);
  }};
  await raw.batch([
    'CREATE TABLE servers(id TEXT PRIMARY KEY,name TEXT,is_hidden TEXT,timestamp INTEGER,history_partition_id INTEGER)',
    'CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)'
  ].map(s=>raw.prepare(s)));
  const nodes=Array.from({length:2},(_,i)=>fixtureNode(i+1));
  for(const [i,node] of nodes.entries()) await raw.prepare('INSERT INTO servers VALUES (?,?,"0",0,?)'.replace('"0"',"'0'")).bind(node,'fixture',i+1).run();
  const lanes=Number(process.env.LANES||4);assert.ok(lanes===4||lanes===7);
  for(let i=0;i<lanes;i++)await saveMonitorTask(db,{id:null,revision:null,name:'probe '+i,kind:i%2?'icmp':'tcp',target:'archive.fixture.invalid',
    interval_seconds:30,timeout_seconds:2,enabled:true,node_mode:'all',sort_order:null,node_ids:[]},epoch);
  const tasks=(await raw.prepare('SELECT id,revision,series_id,kind FROM monitor_tasks ORDER BY id').all()).results;
  await ensurePacked(db);await ensureDirect(db);
  for(const node of nodes) await raw.prepare('INSERT INTO monitor_direct_epochs VALUES(?,?,1,?)').bind(node,epoch,JSON.stringify(tasks)).run();
  Date.now=()=>now;
  const events=(at,late=false)=>tasks.flatMap(t=>Array.from({length:late?1:10},(_,i)=>{
    const n=i+1,ok=(n+i+Math.floor(at/BLOCK))%5!==0;
    return {id:t.id,revision:t.revision,checked_at:at+30_000*i+(late?7:0),ok,latency_ms:ok?(i%3===0?1.005:i%3===1?2.675:18+i):null,code:ok?'ok':'timeout',
      packets_sent:t.kind==='icmp'?4:null,packets_lost:t.kind==='icmp'?(ok?i%3:4):null};
  }));
  const payload=async results=>{const input={schema:1,epoch,results};input.sha256=await directDigest(input);return input;};
  const env={DB:db,MONITOR_PACKED_FROM:String(epoch),API_SECRET:'fixture',
    MONITOR_BUFFER:{idFromName(){throw Error('unexpected legacy read');}},
    MONITOR_SNAPSHOT:{idFromName:x=>x,get:()=>({fetch:async()=>{meter.snapshot++;return Response.json({nodes:{}});}})}};
  const node=nodes.at(-1);
  const writeSeed=raw.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events,summary_5m) VALUES(?,?,?,?,?)');
  const batch=[];
  for(let at=now-24*HOUR;at<now-BLOCK;at+=BLOCK){
    const entries=Object.fromEntries(events(at).map(e=>{
      const t=tasks.find(t=>t.id===e.id);
      return [e.id+':'+e.revision+':'+e.checked_at,[e.id,t.series_id,e.revision,e.checked_at,+e.ok,e.latency_ms,e.packets_sent,e.packets_lost,e.code,0]];
    }));
    const text=JSON.stringify(entries);
    batch.push(writeSeed.bind(node,at,epoch,text,JSON.stringify({n:Buffer.byteLength(text),s:summarizeDirectBlock(entries)})));
    if(batch.length===16){await raw.batch(batch);batch.length=0;}
  }
  if(batch.length) await raw.batch(batch);
  const chart=async (reader,grain,view,id=node)=>{
    meter=empty();
    const usage=process.cpuUsage(),start=performance.now();
    const rsp=await reader(new Request('https://fixture.invalid/api/monitor/latency?id='+id+'&hours=24&view='+view+grain),env,site);
    const text=await rsp.text(),cpu=process.cpuUsage(usage),wallMs=performance.now()-start;
    assert.equal(rsp.status,200,text.slice(0,140));
    const data=JSON.parse(text);
    return {data,counters:{...meter,points:data.series.flatMap(s=>s.points).length,bucket_seconds:data.bucket_seconds,
      bytes:Buffer.byteLength(text),hostCpuMs:(cpu.user+cpu.system)/1000,wallMs}};
  };
  const report=async(view)=>{
    const old=await chart(baseline,'',view);
    const raw=await chart(handleMonitorLatency,'',view);
    assert.deepEqual(raw.data,old.data);
    const summary=await chart(handleMonitorLatency,'&grain=300',view);
    assert.equal(summary.data.bucket_seconds,300);
    console.log(JSON.stringify({case:view,oldSqlRaw:old.counters,workerRaw:raw.counters,oldTheme5m:summary.counters}));
  };
    const old=await chart(baseline,'','window');
  const initial=await chart(handleMonitorLatency,'&part=0','window');
  const anchor=initial.data.window.through,parts=[initial];
  for(let i=1;i<9;i++) parts.push(await chart(handleMonitorLatency,'&part='+i+'&anchor='+anchor,'seed'));
  const measured=parts.map(x=>x.counters);
  const joined=assembleTaskLatencySeed(parts.map(x=>x.data));
  assert.deepEqual(joined,old.data);
  const metrics=keys=>Object.fromEntries(keys.map(k=>[k,measured.reduce((sum,part)=>sum+part[k],0)]));
  console.log(JSON.stringify({case:'window seed',lanes,old:old.counters,new:metrics(['reads','writes','points','bytes']),
    parts:measured.map((m,i)=>({i,...m}))}));
  await report('tail');
  const hot=await chart(handleMonitorLatency,'&part=0','window');
  console.log(JSON.stringify({case:'same binding/part hot cache',...hot.counters}));
  const {results:blocks}=await raw.prepare('SELECT at,events FROM monitor_direct_blocks WHERE node_id=? ORDER BY at').bind(node).all();
  const roster=tasks.map(t=>({...t,task_id:t.id}));
  const runs=[];
  for(let i=0;i<40;i++){
    const start=performance.now();
    const byTask=new Map(roster.map(t=>[t.task_id,{kind:t.kind,points:[]}]));
    appendDirectFinePoints(blocks.slice(-36),roster,byTask,now-3*HOUR,now);
    const decode=performance.now()-start;
    JSON.stringify([...byTask.values()]);
    runs.push([decode,performance.now()-start]);
  }
  console.log(JSON.stringify({case:'local max-3h decode plus encode (Node, not billed CPU)',medianDecodeMs:runs.map(x=>x[0]).sort((a,b)=>a-b)[20],
    medianTotalMs:runs.map(x=>x[1]).sort((a,b)=>a-b)[20]}));
} finally {Date.now=nativeNow;await mf.dispose();}
