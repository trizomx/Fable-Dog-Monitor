import assert from 'node:assert/strict';
import {Miniflare} from 'miniflare';
import {assignDirectEpoch,ensureDirect} from '../src/features/monitoring/direct.js';
const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('OK')}}",d1Databases:['DB'],compatibilityDate:'2024-12-01'});
try {
 const db=await mf.getD1Database('DB'),id=n=>'eef7b350-fa12-4d00-a4a2-'+String(n).padStart(12,'0');
 const now=Date.now(), k=Math.floor(now/300000)*300000-54000000;
 await db.exec('CREATE TABLE servers(id TEXT PRIMARY KEY)');
 await db.batch(Array.from({length:35},(_,n)=>db.prepare('INSERT INTO servers VALUES(?)').bind(id(n))));
 await ensureDirect(db);
 const read=[];
 const wrapStmt=(p,sql)=>({
  bind(...args){return wrapStmt(p.bind(...args),sql)},
  async run(){const r=await p.run();read.push({stage:sql.includes('COUNT(DISTINCT')?'cap':'run',read:r.meta.rows_read,write:r.meta.rows_written});return r},
  async first(){const a=await p.all();read.push({stage:sql.includes('enabled FROM')?'control':sql.includes('starts,owned,roster')?'head':'first',read:a.meta.rows_read,write:a.meta.rows_written});return a.results[0]??null}
 });
 let first=null;
 const proxy={batch:p=>db.batch(p),prepare:s=>s.startsWith('CREATE ')?db.prepare(s):wrapStmt(db.prepare(s),s)};
 const task={id:id(99),revision:1,series_id:1,kind:'icmp',target:'qa.example.com',interval_seconds:60,timeout_seconds:2};
 for(const epochs of [1,10,30,60,126]) {
  await db.exec('DELETE FROM monitor_direct_epochs');
  for(let n=0;n<17;n++) await db.prepare("WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM g WHERE i<?) INSERT INTO monitor_direct_epochs(node_id,starts,owned,roster) SELECT ?,?+300000*i,1,'[]' FROM g").bind(epochs,id(n),k).run();
  read.length=0;
  const denied=await assignDirectEpoch(proxy,id(20),[task],true,now);
  assert.equal(denied.d1,false);
  const total=read.reduce((s,o)=>s+o.read,0);
  if(first===null)first=total;
  assert.ok(total<=first+4 && total<=110,'bounded admission scans one registered node per indexed probe, not per historical epoch');
  const unchangedPlan=JSON.stringify([task]);
  await db.prepare('UPDATE monitor_direct_epochs SET roster=? WHERE node_id=? AND starts=(SELECT MAX(starts) FROM monitor_direct_epochs WHERE node_id=?)')
    .bind(unchangedPlan,id(0),id(0)).run();
  read.length=0;
  assert.equal((await assignDirectEpoch(proxy,id(0),[task],true,now)).d1,true);
  const unchanged=read.reduce((s,o)=>s+o.read,0);
  assert.ok(unchanged<=4,'unchanged roster must not scan its historic epochs');
  console.log(JSON.stringify({epochs,total,unchanged}));
 }
} finally {await mf.dispose()}
