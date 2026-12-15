import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { initDatabase } from '../src/database/schema.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';
import { KOMARI_COMPAT_PACKAGE, KOMARI_NODES_PATH } from '../src/plugins/komariCompat/package.js';
import { SERVICE_LINKS_PACKAGE } from '../src/plugins/serviceLinks/package.js';
import { curveSeverity, recentPacketLoss, recentProbeFailure } from '../src/plugins/serviceLinks/composition.js';
const visible='00000000-0000-4000-8000-000000000001',blank='00000000-0000-4000-8000-000000000002';

test('Halo failure ratio counts only reported valid samples in the last ten minutes', () => {
  const now=1_000_000;
  const row=values=>({checked_at:values.at(-1)?.[0],link_observations:JSON.stringify(values)});
  assert.equal(recentProbeFailure(null,now),null);
  assert.equal(recentProbeFailure(row([[now-600_001,0]]),now),null);
  assert.equal(recentProbeFailure(row([[now-600_001,0],[now-600_000,1],[now-60_000,null],[now-1_000,1]]),now),0);
  assert.equal(recentProbeFailure(row([[now-600_000,0],[now-1_000,1]]),now),50);
  assert.equal(recentProbeFailure(row([[now-1_000,1],[now+30_001,0]]),now),0);
  const tcpFailure=row([[now-1_000,0],[now,1]]);
  assert.equal(recentPacketLoss(tcpFailure,now),null,'a reported TCP failure is not a packet count');
  assert.equal(recentProbeFailure(tcpFailure,now),50);
  assert.equal(recentProbeFailure({...tcpFailure,checked_at:now+1},now),null,'inconsistent history is ignored');
});

test('Cali link view keeps the standard API and prior link view intact, gates details and applies strict evidence', async t => {
  const mf = new Miniflare({ modules:true, script:'export default {fetch(){return new Response()}}', d1Databases:['DB'] });
  t.after(() => mf.dispose());
  const DB=await mf.getD1Database('DB'), env={DB,API_SECRET:'synthetic-recovery-only'}, ctx={waitUntil(){}};
  await initDatabase(DB);
  const config={is_public:'true',jwt_secret:'u'.repeat(32),turnstile_enabled:'false'};
  await DB.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)').bind('site_options',JSON.stringify(config)).run();
  const now=Date.now();
  for(const [i,n] of [visible,blank].entries()) {
    await DB.prepare("INSERT INTO servers(id,name,is_hidden,timestamp,history_partition_id) VALUES (?,?,'0',?,?)").bind(n,'source '+i,now-86400000,i+1).run();
    await DB.prepare('INSERT INTO metrics_history(id,server_id,timestamp) VALUES (?,?,?)').bind(buildHistoryId(i+1,now),n,now).run();
  }
  const auth={Authorization:'Bearer '+await generateToken(env,config)};
  const req=(path,o)=>worker.fetch(new Request('https://fixture.invalid'+path,o),env,ctx);
  const post=(path,data,headers)=>req(path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  const admin=(action,p={})=>post('/admin/api',{action,...p},auth);
  for(const manifest of [KOMARI_COMPAT_PACKAGE,SERVICE_LINKS_PACKAGE])
    assert.equal((await admin('install_plugin',{manifest:JSON.stringify(manifest)})).status,200);
  assert.equal((await admin('set_komari_compat',{enabled:true,allowAnyIp:true})).status,200);
  const definition={name:'TCP egress',kind:'tcp',target:'example.com:443',interval_seconds:60,timeout_seconds:5,enabled:true,node_ids:[blank]};
  const task=(await (await admin('monitorSave',{task:definition})).json()).task;
  assert.deepEqual((await (await admin('get_service_link_nodes')).json()).tasks,[{nodeId:blank,taskId:task.id,name:'TCP egress',kind:'tcp'}]);
  const c={nodeId:blank,taskId:task.id,latencyThresholdMs:180,lossThresholdPercent:10};
  const cards=[{nodeId:visible,checks:[c],latencyColor:{enabled:true,referenceMs:10,redOffsetMs:10}}];
  assert.equal((await admin('set_service_links',{enabled:true,cards})).status,200);
  const path=KOMARI_NODES_PATH+'?view=service-links';
  const card=async mode=>(await (await req(path+mode)).json()).data[0];
  const send=(checked_at,ok,id=task.id,latency=17,extra={})=>post('/update/monitors',{schema:1,results:[{id,revision:1,checked_at,ok,latency_ms:ok?latency:null,code:ok?'ok':'timeout',...extra}]},
    {Authorization:'Bearer '+env.API_SECRET,'X-Server-ID':blank});
  assert.equal((await card('&checks=1')).health.state,'unknown');
  assert.deepEqual((await card('&checks=2')).presentation,{warning:null,sourceOffline:false},'missing is not a failure');
  assert.equal((await (await send(now-180000,false)).json()).accepted.length,1);
  assert.deepEqual((await card('&checks=2')).presentation,{warning:null,sourceOffline:false},'one TCP timeout does not color the card');
  assert.equal((await card('&checks=1')).health.state,'unknown');
  const recorded=await DB.prepare('SELECT ok,code FROM monitor_results WHERE task_id=? AND node_id=?').bind(task.id,blank).first();
  assert.deepEqual(recorded,{ok:0,code:'timeout'},'timeout is still recorded');
  assert.equal((await (await send(now-120000,false)).json()).accepted.length,1);
  assert.deepEqual((await card('&checks=2')).presentation,{warning:'bad',sourceOffline:false},'repeated TCP failures still color the card');
  assert.equal((await (await send(now-60000,false)).json()).accepted.length,1);
  assert.equal((await card('&checks=1')).health.state,'fault');
  assert.deepEqual((await card('&checks=2')).presentation,{warning:'bad',sourceOffline:false},'reported TCP failures color the curve even without packet counters');
  assert.equal('presentation' in await card(''),false);
  assert.equal('health' in await card(''),false);
  assert.equal((await (await send(now-5000,true)).json()).accepted.length,1);
  assert.deepEqual((await card('&checks=2')).presentation,{warning:'bad',sourceOffline:false},'recent failures still count after one successful probe');
  // A fresh window with only the latest success isolates the latency-rule cases below.
  await DB.prepare('UPDATE monitor_results SET link_observations=json_array(json_extract(link_observations,\'$[#-1]\')) WHERE task_id=? AND node_id=?').bind(task.id,blank).run();
  assert.deepEqual((await card('&checks=2')).presentation,{warning:'warn',sourceOffline:false});
  assert.equal((await admin('set_service_links',{showChecks:true})).status,200);
  const shown=(await card('&checks=2')).presentation;
  assert.deepEqual(shown,{warning:'warn',sourceOffline:false,checks:[{nodeName:'source 1',taskName:'TCP egress',latencyMs:17}]});
  assert.equal(JSON.stringify(shown).includes('example.com'),false);
  await DB.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").bind(blank).run();
  assert.deepEqual((await card('&checks=2')).presentation,{warning:null,sourceOffline:false,checks:[]});
  assert.equal(curveSeverity(1,null,null),'warn');
  assert.equal(curveSeverity(3,null,null),'bad');
  assert.equal(curveSeverity(null,50,{enabled:true,referenceMs:50,redOffsetMs:20}),null);
  assert.equal(recentPacketLoss({checked_at:now,link_observations:JSON.stringify([[now-610000,1,10,10],[now-60000,1,2,1],[now,1,98,0]])},now),1);
  await DB.prepare("UPDATE servers SET is_hidden='0' WHERE id=?").bind(blank).run();
  for (const orderedCards of [[{nodeId:blank,name:'Second'},cards[0]], [cards[0],{nodeId:blank,name:'Second'}]]) {
    assert.equal((await admin('set_service_links',{cards:orderedCards})).status,200);
    const links=await (await req(path+'&checks=2&pools=1')).json();
    assert.deepEqual(links.data.map(link=>link.node.uuid),orderedCards.map(card=>card.nodeId),'front-end API honors edited card order');
  }

  const other=(await (await admin('monitorSave',{task:{...definition,name:'ICMP return',kind:'icmp',target:'example.net'}})).json()).task;
  const otherCheck={...c,taskId:other.id};
  const global={enabled:true,referenceMs:100,redOffsetMs:20};
  const fast={enabled:true,referenceMs:15,redOffsetMs:2};
  const slow={enabled:true,referenceMs:30,redOffsetMs:5};
  const perCheckCard={nodeId:visible,latencyMode:'max',latencyColor:{...global,mode:'perCheck'},checks:[
    {...c,latencyColor:fast},{...otherCheck,latencyColor:slow},
  ]};
  const save=card=>admin('set_service_links',{cards:[card]});
  const visualWarning=async()=>(await card('&checks=2')).presentation.warning;
  assert.equal((await save(perCheckCard)).status,200);
  assert.equal(await visualWarning(),'bad','17 ms reaches the first check red threshold even with the other check missing');
  assert.deepEqual((await card('&checks=1')).health,{state:'unknown',latencyMs:null,sourceOffline:false},'legacy aggregate health is unchanged');
  assert.equal((await (await send(now-175000,false,other.id,34,{packets_sent:4,packets_lost:4})).json()).accepted.length,1);
  assert.equal((await save({...perCheckCard,latencyColor:{...global,mode:'perCheck',enabled:false}})).status,200);
  assert.equal(await visualWarning(),null,'isolated ICMP timeout cannot color the card via its packet counters');
  const packetRecord=await DB.prepare('SELECT ok,code,packets_sent,packets_lost FROM monitor_results WHERE task_id=? AND node_id=?').bind(other.id,blank).first();
  assert.deepEqual(packetRecord,{ok:0,code:'timeout',packets_sent:4,packets_lost:4},'packet counts remain recorded');
  assert.equal((await save(perCheckCard)).status,200);
  assert.equal((await (await send(now-64000,true,other.id,34,{packets_sent:4,packets_lost:0})).json()).accepted.length,1);
  assert.equal(await visualWarning(),'bad','orange on the second check does not override red');
  assert.equal((await save({...perCheckCard,checks:[{...c,latencyColor:{...fast,enabled:false}},perCheckCard.checks[1]]})).status,200);
  assert.equal(await visualWarning(),'warn','the enabled second check independently turns the curve orange');
  assert.equal((await save({...perCheckCard,latencyColor:global})).status,200);
  assert.equal(await visualWarning(),null,'omitting mode keeps the legacy card-level thresholds');
  assert.equal((await save({...perCheckCard,latencyColor:{...global,mode:'invalid'}})).status,400);
  assert.equal((await save({...perCheckCard,checks:[{...c,latencyColor:{...fast,redOffsetMs:0}},otherCheck]})).status,400);
  assert.equal((await save({...perCheckCard,checks:[{...c,latencyColor:{...fast,referenceMs:0}},otherCheck]})).status,200);
  assert.equal(await visualWarning(),'bad','zero is a valid latency reference');
  assert.equal((await save({...perCheckCard,latencyColor:{...perCheckCard.latencyColor,enabled:false}})).status,200);
  assert.equal(await visualWarning(),null,'card-wide switch pauses all latency rules');
  assert.equal((await (await send(now-3000,true,other.id,20,{packets_sent:4,packets_lost:1})).json()).accepted.length,1);
  assert.equal(await visualWarning(),'bad','measured packet loss applies even when latency coloring is off');

});
