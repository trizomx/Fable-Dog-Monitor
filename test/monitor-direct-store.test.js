import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  assignDirectEpoch, directDigest, directEpochAt, directWindow,
  directPlanBudget, storeDirectBlock, runDirectMaintenance
} from '../src/features/monitoring/direct.js';
import { includeDirectSources } from '../src/features/monitoring/packed.js';
const { Miniflare }=createRequire(import.meta.url)(process.env.MINIFLARE_PATH||'miniflare');
const node='7eeeeeee-1111-4222-8333-900000000001';
const task='7eeeeeee-1111-4222-8333-900000000002';
const t={id:task,revision:2147483647,series_id:1,kind:'icmp',target:'example.net',interval_seconds:30,timeout_seconds:10};
const eligible=Array.from({length:12},(_,i)=>({...t,id:task.slice(0,-2)+String(i).padStart(2,'0'),interval_seconds:60}));
const disqualified=eligible.map(x=>({...x,interval_seconds:5}));
const start=1800000000000;
const result=(checked_at,latency_ms=10)=>({id:task,revision:2147483647,checked_at,ok:true,latency_ms,code:'ok',packets_sent:3,packets_lost:0});
async function block(epoch,results) {
  const body={schema:1,epoch,results};
  return {...body,sha256:await directDigest(body)};
}

test('admission and stored block ownership survive future rollback and exact retries',async()=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local")}}',d1Databases:['DB'],port:0});
 try{
  const db=await mf.getD1Database('DB');
  await db.prepare('CREATE TABLE servers(id TEXT PRIMARY KEY)').run();
  await db.prepare('INSERT INTO servers(id) VALUES (?)').bind(node).run();
  assert.equal(directPlanBudget(eligible).fits,true);
  assert.equal(directPlanBudget(disqualified).fits,false);
  assert.equal(directPlanBudget(eligible.map(x=>({...x,interval_seconds:30}))).fits,false);
  const omitted=await assignDirectEpoch(db,node,disqualified,true,start);
  assert.equal(omitted.starts,0);
  const onboard=await assignDirectEpoch(db,node,[t],true,start);
  const epoch=onboard.starts;
  assert.equal(onboard.d1,true);
  assert.ok(epoch>=start+360000&&epoch%300000===0);
  const rollback=await assignDirectEpoch(db,node,disqualified,true,epoch+123);
  assert.equal(rollback.d1,false);
  assert.ok(rollback.starts>epoch+123);
  assert.equal((await directEpochAt(db,node,epoch-1)).d1,false);
  assert.equal((await directEpochAt(db,node,epoch)).d1,true);
  assert.equal((await directEpochAt(db,node,rollback.starts-1)).d1,true);
  assert.equal((await directEpochAt(db,node,rollback.starts)).d1,false);
  const owned=await directWindow(db,node,epoch-1,rollback.starts);
  assert.equal(owned(epoch).starts,epoch);
  assert.equal(owned(rollback.starts).d1,false);
  const payload=await block(epoch,[result(epoch+120000),result(epoch+125000)]);
  const now=rollback.starts+600000;
  await assert.rejects(()=>storeDirectBlock(db,node,payload,epoch+200000));
  for(let i=0;i<4;i++) assert.equal((await storeDirectBlock(db,node,payload,now)).accepted.length,2);
  const actual=await db.prepare('SELECT events FROM monitor_direct_blocks WHERE node_id=? AND at=?').bind(node,epoch).first();
  assert.deepEqual(Object.values(JSON.parse(actual.events)).map(x=>x[3]),[epoch+120000,epoch+125000]);
  await assert.rejects(async()=>storeDirectBlock(db,node,await block(epoch,[result(rollback.starts)]),now));
  await assert.rejects(async()=>storeDirectBlock(db,node,await block(epoch,[{...result(epoch+135000),revision:1}]),now));
  await assert.rejects(()=>storeDirectBlock(db,node,{...payload,sha256:'0'.repeat(64)},now));
 }finally{await mf.dispose()}
});

test('direct fine and hourly readers agree through compaction, late merge and prune',async()=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local")}}',d1Databases:['DB'],port:0});
 try{
  const DB=await mf.getD1Database('DB');
  await DB.prepare('CREATE TABLE servers(id TEXT PRIMARY KEY)').run();
  await DB.prepare('INSERT INTO servers(id) VALUES (?)').bind(node).run();
  const epoch=(await assignDirectEpoch(DB,node,[t],true,start)).starts;
  const options={node,from:start,now:epoch+600000,grain:30000};
  const legacy={
   hour:'(SELECT NULL task_id,NULL series_id,NULL bucket_start,NULL node_id,NULL ok_count,NULL total_count,NULL latency_sum,NULL latency_count,NULL packets_sent,NULL packets_lost WHERE 0)',
   fine:'(SELECT NULL node_id,NULL task_id,NULL series_id,NULL grain_ms,NULL bucket_start,NULL total_count,NULL ok_count,NULL latency_sum,NULL latency_count,NULL packets_sent,NULL packets_lost WHERE 0)'
  };
  await storeDirectBlock(DB,node,await block(epoch,[result(epoch+120000),result(epoch+125000,30)]),options.now);
  const sum=async(kind,now)=>{
   const q=includeDirectSources(legacy,{...options,now,grain:kind==='hour'?0:options.grain});
   return DB.prepare('SELECT COALESCE(SUM(total_count),0) n,COALESCE(SUM(latency_sum),0) s FROM '+q[kind]).first();
  };
  for(const kind of ['fine','hour']) assert.deepEqual(await sum(kind,options.now),{n:2,s:40});
  const compact=epoch+3600000;
  await runDirectMaintenance({DB},compact);
  assert.deepEqual(await sum('hour',compact),{n:2,s:40});
  await storeDirectBlock(DB,node,await block(epoch,[result(epoch+129000,20)]),compact+600000);
  assert.deepEqual(await sum('hour',compact+600000),{n:3,s:60});
  await runDirectMaintenance({DB},compact+600000);
  assert.deepEqual(await sum('hour',compact+600000),{n:3,s:60});
  const expired=epoch+26*3600000;
  await runDirectMaintenance({DB},expired);
  assert.deepEqual(await sum('fine',expired),{n:0,s:0});
  assert.deepEqual(await sum('hour',expired),{n:3,s:60});
 }finally{await mf.dispose()}
});

test('last epoch is reserved for rollback and does not trap the oldest D1 block',async()=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local")}}',d1Databases:['DB'],port:0});
 try{
  const db=await mf.getD1Database('DB');
  await db.prepare('CREATE TABLE servers(id TEXT PRIMARY KEY)').run();
  await db.prepare('INSERT INTO servers(id) VALUES (?)').bind(node).run();
  await assignDirectEpoch(db,node,[t],true,start);
  // Seed a churned node while preserving a complete last-day timeline.
  await db.batch(Array.from({length:125},(_,i)=>db.prepare('INSERT INTO monitor_direct_epochs VALUES(?,?,?,?)')
    .bind(node,start+900000+i*300000,0,'[]')));
  const before=start+900000+125*300000+60000;
  const finalD1=await assignDirectEpoch(db,node,[t],true,before);
  assert.equal(finalD1.d1,true);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM monitor_direct_epochs WHERE node_id=?').bind(node).first()).n,127);
  assert.equal((await assignDirectEpoch(db,node,[t],true,finalD1.starts+60000)).starts,finalD1.starts);
  const rollback=await assignDirectEpoch(db,node,[{...t,timeout_seconds:8}],true,finalD1.starts+60001);
  assert.equal(rollback.d1,false);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM monitor_direct_epochs WHERE node_id=?').bind(node).first()).n,128);
  assert.equal((await assignDirectEpoch(db,node,[t],true,rollback.starts+60000)).starts,rollback.starts);
  assert.equal((await directEpochAt(db,node,finalD1.starts)).d1,true);
  assert.equal((await directEpochAt(db,node,rollback.starts)).d1,false);
  const payload=await block(finalD1.starts,[result(finalD1.starts+123000)]);
  assert.equal((await storeDirectBlock(db,node,payload,rollback.starts+60000)).accepted.length,1);
  assert.equal((await storeDirectBlock(db,node,payload,rollback.starts+90000)).accepted.length,1);
  await assert.rejects(async()=>storeDirectBlock(db,node,await block(finalD1.starts,[result(rollback.starts)]),rollback.starts+600000));
 }finally{await mf.dispose()}
});
