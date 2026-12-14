import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { initDatabase } from '../src/database/schema.js';
import { handleUpdate } from '../src/handlers/update.js';
import { MonitorBuffer } from '../src/durable/MonitorBuffer.js';
import {
  HTTP_INLINE_MONITOR_BUDGET_MS as BUDGET, HTTP_INLINE_MONITOR_LEASE_MS as LEASE,
  MONITOR_LIVE_ACK_HEADER as LIVE, MONITOR_REPLAY_ACK_HEADER as REPLAY, persistHttpInlineMonitorReport
} from '../src/features/monitoring/handlers.js';
import { saveMonitorTask } from '../src/features/monitoring/store.js';
import { AGENT_CONFIG_SCHEMA_VERSION } from '../src/utils/agentConfig.js';

const HOUR=3_600_000;
const id=n=>'00000000-0000-0000-0010-'+String(n).padStart(12,'0');
const token=n=>n.toString(16).padStart(32,'0');
const defer=()=>Promise.withResolvers();
const secret='synthetic-http-monitor-fixture';
const batch=(n,...results)=>({id:token(n),schema:1,results});
const sample=(task,at)=>({id:task.id,revision:task.revision,checked_at:at,ok:true,latency_ms:27,code:'ok'});
const plainHeaders=r=>[...r.headers].filter(([name])=>![LIVE,REPLAY].some(h=>h.toLowerCase()===name));

async function fixture() {
  const now=Date.now(), from=Math.floor(now/HOUR)*HOUR-HOUR, local=new DatabaseSync(':memory:');
  const stalls={known:null,legacy:null,responseBody:null};
  const calls={known:0,legacy:0,buffer:0};
  const background=[];
  const ctx={waitUntil(p){ const item={done:false}; background.push(item); p.then(()=>{item.done=true;},()=>{item.done=true;}); }};
  const db={
    prepare(sql){
      function bound(...args) {
        const run=mode=>{
          const p=local.prepare(sql);
          const indices=[...new Set([...sql.matchAll(/\?(\d+)/g)].map(m=>+m[1]))];
          return indices.length?p[mode](Object.fromEntries(indices.map(i=>[i,args[i-1]])),...args.slice(Math.max(...indices))):p[mode](...args);
        };
        return {sql,bind:bound,
          async first(){
            if(sql==='SELECT id FROM servers WHERE id=?'){calls.known++;if(stalls.known)await stalls.known(args[0]);}
            return run('get')??null;
          },
          async all(){
            const before=local.prepare('SELECT total_changes() n').get().n;
            const results=run('all');
            return {results,meta:{changes:local.prepare('SELECT total_changes() n').get().n-before}};
          },
          async run(){return {meta:run('run')};},
          async exec(){return /(^\s*(SELECT|PRAGMA)\b|\bRETURNING\b)/i.test(sql)?this.all():this.run();}
        };
      }
      return bound();
    },
    async batch(stmts){
      if(stmts.some(s=>s.sql.includes('INSERT INTO monitor_results'))){calls.legacy++;if(stalls.legacy)await stalls.legacy();}
      return Promise.all(stmts.map(s=>s.exec()));
    }
  };
  await initDatabase(db);
  for(const n of [1,2])local.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id) VALUES(?,?,'0',?)").run(id(n),'fixture',n);
  const env={DB:db,API_SECRET:secret,MONITOR_PACKED_FROM:String(from)};
  const objects=new Map();
  env.MONITOR_BUFFER={idFromName:n=>n,get(n){
    if(!objects.has(n)){
      const values=new Map();
      let alarm=null;
      objects.set(n,new MonitorBuffer({storage:{
        get:async k=>structuredClone(values.get(k)),put:async(k,v)=>values.set(k,structuredClone(v)),
        getAlarm:async()=>alarm,setAlarm:async t=>{alarm=t;}
      },waitUntil:p=>ctx.waitUntil(p)},env));
    }
    const obj=objects.get(n);
    return {async fetch(url,opt){
      calls.buffer++;
      const res=await obj.fetch(new Request(url,opt));
      return stalls.responseBody ? {ok:res.ok,async json(){await stalls.responseBody();return res.json();}} : res;
    }};
  }};
  const task=kind=>saveMonitorTask(db,{id:null,revision:null,sort_order:null,name:'budget '+kind,kind,
    target:kind==='tcp'?'example.com:443':'example.com',interval_seconds:60,timeout_seconds:2,enabled:true,node_mode:'all',node_ids:[]},now);
  let ts=now-300_000;
  const post=(node,live,md5='none',password=secret)=>handleUpdate(new Request('https://fixture.invalid/update',{
    method:'POST',headers:{'Content-Type':'application/json','X-Agent-Version':'1.1.5r','X-Agent-Config-Schema':String(AGENT_CONFIG_SCHEMA_VERSION),'X-Agent-Config-Md5':md5},
    body:JSON.stringify({id:node,secret:password,metrics:{timestamp:(ts+=1000),cpu:21},...(live?{monitor_live:live}:{})})
  }),env,ctx);
  return {now,from,local,env,stalls,calls,background,post,task};
}

test('HTTP monitoring is optional for the actual /update entry point',async t=>{
  const f=await fixture(), tcp=await f.task('tcp'), icmp=await f.task('icmp');
  const cfg=await f.post(id(1),null);
  assert.equal(cfg.status,200);
  const cfgBody=await cfg.text(), md5=cfg.headers.get('X-Agent-Config-Md5');
  assert.match(cfgBody,/report_interval=60/);
  assert.ok(md5);
  const bare=await f.post(id(1),null,md5);
  assert.equal(bare.status,204);

  await t.test('8.2s D1 preflight: original 204 in ~2s; no repeated work or late ACK',async sub=>{
    const entered=defer(), finished=defer();
    f.stalls.known=async n=>{if(n===id(1)){entered.resolve();await sleep(8200);finished.resolve();}};
    const live=batch(1,sample(tcp,f.now)), start=performance.now();
    const first=f.post(id(1),live,md5);
    await entered.promise;
    const res=await first, elapsed=performance.now()-start;
    assert.ok(elapsed>=1800&&elapsed<3500,String(elapsed));
    assert.equal(res.status,204);
    assert.equal(await res.text(),'');
    assert.deepEqual(plainHeaders(res),plainHeaders(bare));
    assert.equal(res.headers.get(LIVE),null);
    assert.ok(f.background.some(p=>!p.done),'outstanding work registered in request lifetime');
    assert.equal(f.local.prepare('SELECT count(*) n FROM metrics_history').get().n,3);
    for(let i=0;i<3;i++)assert.equal((await f.post(id(1),live,md5)).headers.get(LIVE),null);
    assert.equal(f.calls.known,1);
    assert.equal(f.calls.buffer,0);
    const other=await f.post(id(2),batch(2,sample(icmp,f.now)));
    assert.equal(other.status,200);
    assert.equal(other.headers.get(LIVE),token(2)+':1');
    assert.equal(f.calls.buffer,1);
    await finished.promise;
    await sleep(10);
    assert.equal(f.calls.buffer,1,'late D1 result must not start a Buffer RPC');
    assert.ok(f.background.every(p=>p.done));
    f.stalls.known=null;
    const recovered=await f.post(id(1),live,md5);
    assert.equal(recovered.status,204);
    assert.equal(recovered.headers.get(LIVE),token(1)+':1');
    assert.deepEqual(plainHeaders(recovered),plainHeaders(bare));
    assert.equal(f.calls.buffer,2);
    const denied=await f.post(id(1),live,md5,'wrong');
    assert.equal(denied.status,401);
    assert.equal(denied.headers.get(LIVE),null);
    assert.equal(f.calls.buffer,2);
    sub.diagnostic('complete normal 204 at '+Math.round(elapsed)+' ms before 8200 ms D1 preflight');
  });

  await t.test('mixed cutback: late legacy commit, no packed RPC or false ACK; exact retry dedupes',async sub=>{
    const began=defer(), release=defer(), cutback=f.from+3*HOUR;
    sub.mock.method(Date,'now',()=>cutback+10_000);
    f.env.MONITOR_PACKED_UNTIL=String(cutback);
    f.stalls.legacy=async()=>{began.resolve();await release.promise;};
    const mixed=batch(3,sample(tcp,cutback-20_000),sample(icmp,cutback+5000));
    const attempt=f.post(id(1),mixed,md5);
    await began.promise;
    const timedOut=await attempt;
    assert.equal(timedOut.status,204);
    assert.equal(timedOut.headers.get(LIVE),null);
    const count=f.local.prepare('SELECT COALESCE(sum(total_count),0) n FROM monitor_hourly WHERE task_id=? AND node_id=?');
    assert.equal(count.get(icmp.id,id(1)).n,0);
    const calls=f.calls.buffer;
    release.resolve();
    await sleep(20);
    assert.equal(f.calls.buffer,calls,'no further I/O after the late write');
    assert.equal(count.get(icmp.id,id(1)).n,1);
    f.stalls.legacy=null;
    const retry=await f.post(id(1),mixed,md5);
    assert.equal(retry.headers.get(LIVE),token(3)+':1');
    assert.equal(f.calls.buffer,calls+1);
    assert.equal(count.get(icmp.id,id(1)).n,1,'retry did not write a second legacy sample');
    delete f.env.MONITOR_PACKED_UNTIL;
  });

  await t.test('late Buffer body holds the slot, but not the 204; timely body preserves config content',async()=>{
    const arrived=defer(), release=defer();
    f.stalls.responseBody=async()=>{arrived.resolve();await release.promise;};
    const stalled=f.post(id(1),batch(4,sample(icmp,Date.now())),md5);
    await arrived.promise;
    const timedOut=await stalled;
    assert.equal(timedOut.status,204);
    assert.equal(timedOut.headers.get(LIVE),null);
    const calls=f.calls.buffer;
    assert.equal((await f.post(id(1),batch(5,sample(icmp,Date.now())),md5)).headers.get(LIVE),null);
    assert.equal(f.calls.buffer,calls);
    release.resolve();
    await sleep(25);
    f.stalls.responseBody=()=>sleep(1650);
    const fast=await f.post(id(1),batch(6,sample(icmp,Date.now())));
    f.stalls.responseBody=null;
    assert.equal(fast.status,200);
    assert.equal(await fast.text(),cfgBody);
    assert.deepEqual(plainHeaders(fast),plainHeaders(cfg));
    assert.match(fast.headers.get(LIVE),new RegExp('^'+token(6)+':[01]$'));
  });
});

test('HTTP monitoring lifecycle: 64 slots, waitUntil cleanup, lease expiry, stale completion cannot release replacement', async t=>{
  const base=Date.now();
  let now=base, reads=0;
  t.mock.method(Date,'now',()=>now);
  const active=new Map();
  const ctx={registered:0,waitUntil(p){this.registered++;p.catch(()=>{});}};
  const env={MONITOR_BUFFER:{},MONITOR_PACKED_FROM:String(Math.floor(base/HOUR)*HOUR-HOUR),DB:{
    prepare(){return {bind(node){return {first(){
      reads++;const gate=defer(), list=active.get(node)??[];list.push(gate);active.set(node,list);return gate.promise;
    }};}};}
  }};
  const input=batch(1,sample({id:id(900),revision:1},base));
  const start=(n,ms=20)=>persistHttpInlineMonitorReport(env,id(n),input,null,null,ms,ctx);
  assert.equal(await start(1,0),null);
  assert.equal(reads,0);
  const abandoned=Array.from({length:64},(_,i)=>start(i+1));
  assert.equal(await start(65),null);
  assert.equal(await start(1),null);
  assert.equal(reads,64);
  assert.equal(ctx.registered,64);
  await Promise.all(abandoned);
  now=base+LEASE-1;
  assert.equal(await start(1),null);
  assert.equal(reads,64);
  now++;
  const replacement=start(1,BUDGET);
  assert.equal(reads,65);
  active.get(id(1))[0].resolve(null);
  await sleep(5);
  assert.equal(await start(1),null);
  assert.equal(reads,65,'old finally cannot remove the current marker');
  active.get(id(1))[1].resolve(null);
  assert.equal(await replacement,null);
  const recovered=start(1,BUDGET);
  active.get(id(1))[2].resolve(null);
  assert.equal(await recovered,null);
  assert.equal(reads,66);
  for(const gates of active.values())for(const gate of gates)gate.resolve(null);
});
