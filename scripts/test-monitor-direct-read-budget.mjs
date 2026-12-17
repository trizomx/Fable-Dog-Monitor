import assert from 'node:assert/strict';
import {Miniflare} from 'miniflare';
import {assignDirectEpoch,runDirectMaintenance} from '../src/features/monitoring/direct.js';
import {ensurePacked,hourlyStats} from '../src/features/monitoring/packed.js';
import {initDatabase} from '../src/database/schema.js';
import {readNodeLatency,saveMonitorTask,listMonitorPlan} from '../src/features/monitoring/store.js';
const H=3600000,B=300000,start=1800000000000,now=start+24*H-1000;
const NS=(f=()=>Response.json({latest:{},blocks:{}}))=>({idFromName:x=>x,get:()=>({fetch:f})});
const uuid=i=>'6fa24029-ebb5-476b-ab46-'+String(i).padStart(12,'0');
const one=arr=>arr.reduce((n,v)=>n+v.meta.rows_read,0);
const mf=new Miniflare({modules:true,port:0,d1Databases:['DB'],script:'export default {async fetch(){return new Response("ok")}}'});
try{
 const db=await mf.getD1Database('DB');
 const mode=['legacy','direct','mixed'];
 const nodes={legacy:uuid(1),direct:uuid(2),mixed:uuid(3)};
 const env={DB:db,MONITOR_PACKED_FROM:String(start-H),MONITOR_BUFFER:NS(),MONITOR_SNAPSHOT:NS(()=>Response.json({nodes:{}}))};
 const ctx={from:start-H,until:null,env};
 let log=[];
 const wrap=(ps,q)=>({bind:(...v)=>wrap(ps.bind(...v),q),raw:ps,
  async all(){const r=await ps.all();log.push(r);return r;},
  async first(){const r=await ps.all();log.push(r);return r.results[0]??null;},
  async run(){const r=await ps.run();log.push(r);return r;}
 });
 const DB={prepare:q=>wrap(db.prepare(q),q),batch:async ss=>await db.batch(ss.map(s=>s.raw))};
 await initDatabase(db);await ensurePacked(db);
 const tasks={};
 for(const label of mode){
  const node=nodes[label];
  await db.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id) VALUES (?,?,'0',?)").bind(node,label,parseInt(node.slice(-2))).run();
  tasks[label]=[];
  for(let j=0;j<4;j++)tasks[label].push(await saveMonitorTask(db,{id:null,revision:null,sort_order:null,name:'QA ICMP '+j,kind:'icmp',
    target:'example.com',interval_seconds:60,timeout_seconds:2,enabled:true,node_mode:'selected',node_ids:[node]},start));
  tasks[label]=await listMonitorPlan(db,node,true,false,true);
  assert.equal(tasks[label].length,4);assert.ok(tasks[label].every(t=>Number.isInteger(t.series_id)));
 }
 const insertedSamples=(label,t)=>Array.from({length:5},(_,i)=>tasks[label].map((task,k)=>
  [task.id,task.series_id,task.revision,t+i*60000+k,1,10+i,3,1,'ok',0])).flat();
 async function fill(label,epoch,after=start,before=now+1){
  const n=nodes[label];
  for(let hour=0;hour<24;hour++){
   const t=start+hour*H;
   const entries=Array.from({length:12},(_,j)=>{
    const b=t+j*B;return [b,insertedSamples(label,b)];
   }).filter(([b])=>b>=after&&b<before);
   if(!entries.length)continue;
   const stmts=epoch===undefined?
    [...entries.map(([b,s])=>db.prepare('INSERT INTO monitor_packed_blocks(node_id,at,payload) VALUES(?,?,?)').bind(n,b,JSON.stringify(s))),
    db.prepare('INSERT INTO monitor_packed_hours(node_id,at,payload) VALUES(?,?,?)').bind(n,t,JSON.stringify({s:hourlyStats(entries.flatMap(x=>x[1])),b:{},v:{}}))]:
    entries.map(([b,s])=>db.prepare('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES(?,?,?,?)').bind(n,b,epoch,
        JSON.stringify(Object.fromEntries(s.map(r=>[r[0]+':'+r[2]+':'+r[3],r])))));
   await db.batch(stmts);
  }
 }
 const facts=[];
 async function read(label,n,hours){
  log=[]; const series=await readNodeLatency(DB,n,hours,true,now,ctx);
  facts.push({label,hours,rows:one(log),calls:log.length,points:series.series.map(s=>s.points.length)});
  assert.equal(series.series.length,4); assert.ok(series.series.every(s=>s.points.length >= 359));
  return series.series.map(s=>s.points);
 }
 await fill('legacy');
 const midpoint=start+12*H+30*60000;
 await fill('mixed',undefined,start,midpoint);
 const old=await read('legacy before direct schema',nodes.legacy,24);
 const p=await listMonitorPlan(db,nodes.direct,true,false,true);
 const e=await assignDirectEpoch(db,nodes.direct,p,true,start-2*H);
 const mixedP=await listMonitorPlan(db,nodes.mixed,true,false,true);
 const m=await assignDirectEpoch(db,nodes.mixed,mixedP,true,midpoint-600000);assert.equal(m.starts,midpoint);
 await fill('direct',e.starts);await fill('mixed',m.starts,midpoint);await runDirectMaintenance({DB:db},now); env.MONITOR_DIRECT_D1_NODES=nodes.direct+','+nodes.mixed; env.DB={prepare:q=>db.prepare(q),batch:s=>db.batch(s)};
 const shared=await read('legacy after first enroll',nodes.legacy,24);
 const active=await read('direct enrolled',nodes.direct,24);
 const blended=await read('mixed 24h/partial switch hour',nodes.mixed,24);
 await read('direct enrolled',nodes.direct,6);
 await read('legacy after first enroll',nodes.legacy,6);
 console.log(JSON.stringify(facts,null,2));
 assert.deepEqual(old,shared);
 assert.deepEqual(old,active);assert.deepEqual(old,blended);
 const [before,after,owned,partial,directSix,oldSix]=facts;
 assert.ok(after.rows<=before.rows+8,'legacy nodes must not scan the direct archive');
 assert.ok(owned.rows<=before.rows*1.1,'direct reader exceeded the 24h checked control budget');
 assert.ok(partial.rows<=before.rows*1.1,'mixed reader exceeded the 24h checked control budget');
 assert.ok(directSix.rows<=oldSix.rows*1.12,'six-hour direct reader exceeded the checked control budget');
}finally{await mf.dispose();}
