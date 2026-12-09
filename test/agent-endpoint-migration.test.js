import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import worker from '../src/index.js';
import { initDatabase } from '../src/database/schema.js';
import { loadSiteSettings } from '../src/utils/settings.js';
import { generateToken } from '../src/middleware/auth.js';
import { migrationReportURL } from '../src/features/agentMigration/handlers.js';

const OLD='https://old.example.test', NEXT='https://new.example.test', THIRD='https://another.example.test';
const node='59192745-28a9-4380-ba54-e1d5029185a2', refused='c1adcb5c-ea93-49c7-9fe6-8bccdad642ce',
  legacy='ad09b559-3985-42fa-b80d-60e17d79e6fb', cancelNode='de83f6b7-27d6-48dd-aab3-ac8fea056040';
const fakeSecret='local-migration-fixture-secret';
const makeNonce=()=>randomBytes(32).toString('hex');

test('migration is placed after cache refresh within the server batch-actions bar', () => {
  const source = path => readFileSync(new URL('../src/frontend/views/admin/' + path, import.meta.url), 'utf8');
  const table = source('components/ServerTable.vue');
  const page = source('index.vue');
  const panel = source('components/AgentMigrationPanel.vue');
  assert.match(table, /class="batch-actions">[\s\S]*?trans\.refreshCache[^<]*<\/button>\s*<slot name="batch-actions-end" \/>\s*<\/div>/);
  assert.match(page, /<template #batch-actions-end>\s*<AgentMigrationPanel[^>]*:selected-ids="selectedServers"/);
  assert.doesNotMatch(panel, /migration-entry/);
});

test('explicit HTTPS report URL rejects userinfo, ports, paths, private literals and URL disguises',()=>{
  assert.equal(migrationReportURL(NEXT),NEXT+'/update');
  assert.equal(migrationReportURL(NEXT+'/'),NEXT+'/update');
  for(const value of ['http://new.example.test/update','https://new.example.test:443/update','https://user@new.example.test/update','https://127.0.0.1/update',
    'https://srv.internal/update','https://new.example.test/update?data','https://new.example.test/update#','https://new.example.test/x/../update',
    'https://new.example.test/update/','https://new.example.test/%75pdate','https://[::1]/update','https://new.example.test./update','https://new.example.test:8443/update']){
    assert.equal(migrationReportURL(value),'',value);
  }
});

test('Worker + actual D1: opted-in nodes test or migrate, signatures and authorization are bound to host, job, node, challenge, and persisted telemetry',async t=>{
  const local=new Miniflare({modules:true,script:'export default { fetch(){return new Response("local")}}',d1Databases:['DB','FOREIGN']});
  t.after(()=>local.dispose());
  const db=await local.getD1Database('DB'),foreign=await local.getD1Database('FOREIGN');
  const env={DB:db,API_SECRET:fakeSecret},context={waitUntil(){}};
  await initDatabase(db);
  for(const [i,id] of [node,refused,legacy,cancelNode].entries())
    await db.prepare('INSERT INTO servers(id,name,history_partition_id,timestamp) VALUES(?,?,?,?)').bind(id,'fixture '+i,i+11,Date.now()-200000).run();
  const token=await generateToken(env,await loadSiteSettings(db));
  const get=(u,endpoint,headers={},envForReq=env)=>worker.fetch(new Request(u+endpoint,{headers}),envForReq,context);
  const post=(u,endpoint,body,headers={},envForReq=env)=>worker.fetch(new Request(u+endpoint,{method:'POST',
    body: body===null?undefined:JSON.stringify(body),headers:{'Content-Type':'application/json',...headers}}),envForReq,context);
  const admin=(u,data,headers={Authorization:'Bearer '+token})=>post(u,'/admin/api',data,headers);
  const agent=(id,allowed=true)=>({Authorization:'Bearer '+fakeSecret,'X-Server-ID':id,'X-Fable-Migration-Capability':'1',
    'X-Fable-Migration-Allowed':allowed?'1':'0'});
  const poll=(u,id,allowed=true,extra={})=>get(u,'/update/migration',{...agent(id,allowed),...extra});
  const proofHeaders=(id,job,nonce)=>({'X-Server-ID':id,'X-Fable-Migration-Job':job.id,'X-Fable-Migration-Nonce':nonce});
  const prove=(u,id,job,nonce,extra={},envOverride=env)=>post(u,'/update/migration/proof',null,{...proofHeaders(id,job,nonce),...extra},envOverride);
  const report=(u,job,nonce,metrics={cpu:'26.1'},extra={})=>post(u,'/update',{ id:node,secret:fakeSecret,metrics,...extra },
    job?{'X-Fable-Migration-Trial':job.id,'X-Fable-Migration-Nonce':nonce}:{});
  const verify=async(action,job,nonce,sig,override={})=>{
    const key=await crypto.subtle.importKey('raw',Buffer.from(job.public_key,'hex'),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    const message=['fable-dog-endpoint-v1',action,job.id,override.node||node,OLD+'/update',override.target||NEXT+'/update',nonce,job.dry?'test':'apply'].join('\n');
    return crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Buffer.from(sig,'hex'),new TextEncoder().encode(message));
  };
  const state=async(id)=>((await (await admin(NEXT,{action:'migrationStatus'})).json()).nodes.find(n=>n.id===id));
  assert.equal((await report(OLD,null,null)).status,200,'old Agent still reports normally');
  assert.equal((await admin(NEXT,{action:'migrationStatus'},{})).status,401);
  assert.equal((await get(OLD,'/update/migration',{'X-Server-ID':node})).status,401);
  assert.equal((await poll(OLD,node)).status,200);
  assert.equal((await poll(OLD,cancelNode)).status,200);
  assert.equal((await poll(OLD,refused,false)).status,200);
  assert.equal((await state(legacy)).state,null);
  assert.equal((await state(refused)).allowed,0);
  assert.equal((await admin(NEXT,{action:'migrationQueue',target:NEXT,dry:true,ids:[node]},{Authorization:'Bearer '+token,Origin:THIRD})).status,403);
  assert.equal((await admin(OLD,{action:'migrationQueue',target:NEXT,dry:true,ids:[node]})).status,409);
  assert.equal((await admin(NEXT,{action:'migrationQueue',target:THIRD,dry:true,ids:[node]})).status,409);
  assert.equal((await admin(NEXT,{action:'migrationQueue',target:NEXT,dry:true,ids:[refused,legacy]})).status,409);
  async function queue(dry,selection){
    const response=await admin(NEXT,{action:'migrationQueue',target:NEXT+'/update',dry,...selection});
    assert.equal(response.status,200,await response.clone().text());
    return response.json();
  }
  const trial=await queue(true,{ids:[node]});
  assert.equal(trial.queued,1);
  const {job}=await (await poll(OLD,node)).json();
  assert.equal(job.id,trial.id);
  assert.equal((await (await poll(NEXT,node)).json()).job,null);
  const nonce=makeNonce();
  assert.equal((await prove(OLD,node,job,nonce,{'X-Forwarded-Host':'new.example.test'})).status,409);
  assert.equal((await prove(THIRD,node,job,nonce)).status,409);
  assert.equal((await prove(NEXT,legacy,job,nonce)).status,409);
  // The same API secret does not give a second D1 deployment the signing key.
  await foreign.prepare('CREATE TABLE servers(id TEXT PRIMARY KEY)').run();
  assert.equal((await prove(NEXT,node,job,nonce,{}, {DB:foreign,API_SECRET:fakeSecret})).status,409);
  const valid=await prove(NEXT,node,job,nonce);
  assert.equal(valid.status,200,await valid.clone().text());
  const signed=(await valid.json()).signature;
  assert.ok(await verify('origin',job,nonce,signed));
  assert.equal(await verify('origin',job,makeNonce(),signed),false);
  assert.equal(await verify('origin',job,nonce,signed,{target:THIRD+'/update'}),false);
  assert.equal(await verify('origin',job,nonce,signed,{node:legacy}),false);
  assert.equal(await verify('report',job,nonce,signed),false);
  assert.equal((await report(OLD,job,nonce)).status,400);
  assert.equal((await report(NEXT,job,makeNonce())).status,400);
  assert.equal((await report(NEXT,job,nonce,{}, {secret:'wrong'})).status,401);
  const trialReport=await report(NEXT,job,nonce,{cpu:'26.1',timestamp:Date.now()-15000});
  assert.equal(trialReport.status,200,await trialReport.clone().text());
  assert.ok(await verify('report',job,nonce,trialReport.headers.get('X-Fable-Migration-Ack')));
  assert.equal((await report(NEXT,job,nonce)).status,400);
  assert.equal((await state(node)).state,'tested');

  const rollout=await queue(false,{all:true});
  assert.equal(rollout.queued,2);
  assert.equal((await state(cancelNode)).state,'queued');
  const active=(await (await poll(OLD,node)).json()).job;
  const n2=makeNonce();
  assert.equal((await prove(NEXT,node,active,n2)).status,200);
  const accepted=await report(NEXT,active,n2,{cpu:'31.5',timestamp:Date.now()-8000});
  assert.equal(accepted.status,200,await accepted.clone().text());
  assert.ok(await verify('report',active,n2,accepted.headers.get('X-Fable-Migration-Ack')));
  assert.equal((await state(node)).state,'verified');
  await poll(OLD,node,true,{'X-Fable-Migration-Applied':active.id});
  assert.equal((await state(node)).state,'verified','old host cannot confirm a switch');
  await poll(NEXT,node,true,{'X-Fable-Migration-Applied':active.id});
  assert.equal((await state(node)).state,'applied');
  assert.equal((await state(node)).endpoint,NEXT+'/update');
  assert.equal((await (await admin(NEXT,{action:'migrationCancel',id:rollout.id})).json()).cancelled,1);
  assert.equal((await state(cancelNode)).state,'cancelled');
  assert.equal((await prove(NEXT,cancelNode,active,makeNonce())).status,409);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM servers').first()).n,4,'no new node IDs');
  const histories=(await db.prepare('SELECT cpu FROM metrics_history WHERE server_id=? ORDER BY cpu').bind(node).all()).results.map(r=>r.cpu);
  assert.deepEqual(histories,[26.1,26.1,31.5]);
});
