import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { checkOfflineNodes, checkResourceAlerts, evaluateTrafficAlert } from '../src/services/notification.js';
import { clearAllCaches } from '../src/utils/cache.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';

test('opt-in rules drive independent, recoverable public episodes through the real D1 and Worker API without delivery targets', async t => {
  const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = { DB, API_SECRET:'alerts-fixture-only' };
  const url = 'https://local.invalid';
  const ctx = {waitUntil(){}};
  const fetch = globalThis.fetch;
  t.mock.method(globalThis,'fetch',(input,...args) => {
    const u = new URL(typeof input === 'string' ? input : input.url || input);
    if (['github.com','api.github.com','raw.githubusercontent.com'].includes(u.hostname)) return Promise.resolve(new Response('{}',{status:503}));
    return fetch(input,...args);
  });
  const get = auth => worker.fetch(new Request(url+'/api/config',{headers:auth || {}}),env,ctx);
  await get();
  await saveSiteOptions(DB, {is_public:'true',show_expire:'false',public_notice_enabled:'true',tg_notify:'5',traffic_alert_threshold:'75',
    password:'fixture-hash',jwt_secret:'z'.repeat(36),notification_delivery:{channels:[],routes:{}}});
  const authorization = {Authorization:'Bearer '+await generateToken(env,await loadSiteSettings(DB))};
  const post = (action,data,auth=authorization) => worker.fetch(new Request(url+'/admin/api',{method:'POST',
    headers:{'Content-Type':'application/json',...auth},body:JSON.stringify({action,...data})}),env,ctx);
  const saveRule = async data => {const r = await post('save_notification_card',data);assert.equal(r.status,200,await r.text());};
  const read = async auth => (await (await get(auth)).json()).features.fable_public_notices;
  const alerts = async auth => (await read(auth))?.alerts || [];
  const list = async () => (await (await post('list_public_notices',{})).json()).items;
  const set = async (id,flags,auth) => (await post('set_public_notice_state',{id,...flags},auth)).status;
  const offlineRule = {kind:'category',category:'offline',ids:[],value:'5'};
  const gb = 1024**3;
  const nodes = [['visible','Visible','0','0',1],['secret-server','Secret server','1','0',2],['muted','Muted','0','1',3]];
  for (const n of nodes) await DB.prepare('INSERT INTO servers(id,name,is_hidden,offline_notify_disabled,history_partition_id,traffic_limit) VALUES (?,?,?,?,?,1)').bind(...n).run();
  clearAllCaches();
  await checkOfflineNodes(DB); // old rule does not publish even though the bell is enabled
  assert.deepEqual(await alerts(),[]);
  assert.equal((await post('save_notification_card',{...offlineRule,showPublicNotice:true},{})).status,401);
  await saveRule({...offlineRule,showPublicNotice:true});
  await checkOfflineNodes(DB);
  const [offline] = await alerts();
  assert.deepEqual((await alerts()).map(x=>x.name),['Visible']);
  assert.deepEqual(Object.keys(offline).sort(),['id','kind','name','started_at']);
  assert.equal(offline.kind,'offline');
  assert.equal((await alerts(authorization))[0].read,false);
  assert.equal(await set(offline.id,{hidden:true},{}),401);
  assert.deepEqual(await Promise.all([set(offline.id,{hidden:true}),set(offline.id,{read:true})]),[200,200]);
  await checkOfflineNodes(DB);
  assert.deepEqual(await alerts(),[]);
  assert.deepEqual((await list()).map(x=>[x.id,x.read,x.hidden]),[[offline.id,true,true]]);
  await set(offline.id,{hidden:false});assert.equal((await alerts(authorization))[0].read,true);
  assert.equal((await alerts())[0].read,undefined);
  await saveRule({...offlineRule,showPublicNotice:true}); // saving unchanged config must not create another episode
  assert.equal((await alerts())[0].id,offline.id);
  const now = Date.now();
  await DB.prepare('INSERT INTO metrics_history(id,timestamp,server_id) VALUES (?,?,?)').bind(buildHistoryId(1,now),now,'visible').run();
  clearAllCaches();
  await checkOfflineNodes(DB);assert.deepEqual(await alerts(),[]);
  assert.equal(await set(offline.id,{hidden:true}),400);
  await DB.prepare('DELETE FROM metrics_history').run();clearAllCaches();await checkOfflineNodes(DB);
  const repeat=(await alerts(authorization))[0];assert.notEqual(repeat.id,offline.id);assert.equal(repeat.read,false);
  await saveRule({...offlineRule,showPublicNotice:false});assert.deepEqual(await alerts(),[]);
  await saveRule({...offlineRule,showPublicNotice:true});assert.deepEqual(await alerts(),[]);
  await saveRule({...offlineRule,showPublicNotice:false});

  const rule={id:'cpu:example',name:'Private rule title',metric:'cpu',threshold:'80',intervalMinutes:'5',servers:['visible','secret-server']};
  const ignored = {...rule,id:'noPublish',name:'Private disabled rule',threshold:'30'};
  await saveRule({kind:'resource-rule',rule:ignored});
  await saveRule({kind:'resource-rule',rule,showPublicNotice:true});
  let probe = 'active';
  const metrics = current => [{metric:'cpu',threshold:80,current}];
  env.METRICS_BROADCASTER = {idFromName:()=>0,get:()=>({fetch:async (_url,req)=>{
    const [{ruleId,serverIds},...rest] = JSON.parse(req.body).rules;assert.equal(rest.length,0);assert.equal(ruleId,rule.id);
    if(probe==='unknown')return new Response('{}',{status:503});
    const results=[{ruleId,evaluatedServerIds:serverIds,alerts:probe==='active' ? serverIds.map(serverId=>({serverId,metrics:metrics(95)})) : [],
      evaluations:probe==='recovered' ? serverIds.map(serverId=>({serverId,metrics:metrics(10)})) : []}];
    return Response.json({results});
  }})};
  await checkResourceAlerts(env);
  const [res] = await alerts();assert.equal(res.kind,'resource');assert.equal(res.metric,'cpu');
  assert.doesNotMatch(JSON.stringify(await alerts()),/Private|secret-server|threshold|cpu:example/i);
  assert.equal((await list())[0].rule_name,rule.name);
  probe='unknown';await checkResourceAlerts(env);assert.equal((await alerts())[0].id,res.id);
  probe='recovered';await checkResourceAlerts(env);assert.deepEqual(await alerts(),[]);
  probe='active';await checkResourceAlerts(env);
  await saveRule({kind:'resource-rule',rule:{...rule,threshold:'95'},showPublicNotice:true});assert.deepEqual(await alerts(),[]);
  await checkResourceAlerts(env);assert.equal((await alerts()).length,1);
  await saveRule({kind:'delete-resource-rule',id:rule.id});assert.deepEqual(await alerts(),[]);

  const server = await DB.prepare("SELECT * FROM servers WHERE id = 'visible'").first();
  await saveRule({kind:'category',category:'traffic',ids:[],value:'75',showPublicNotice:true});
  const counters = n=>({net_tx_monthly:0,net_rx_monthly:n});
  await evaluateTrafficAlert(env,server,counters(.5*gb));assert.deepEqual(await alerts(),[]);
  await evaluateTrafficAlert(env,server,counters(gb));const [traffic] = await alerts();assert.equal(traffic.kind,'traffic');
  await evaluateTrafficAlert(env,server,counters(gb));assert.equal((await alerts())[0].id,traffic.id);
  await evaluateTrafficAlert(env,server,{});assert.equal((await alerts())[0].id,traffic.id);
  await evaluateTrafficAlert(env,server,counters(0));assert.deepEqual(await alerts(),[]);
  assert.equal(await DB.prepare("SELECT value FROM settings WHERE key='alert_state'").first(),null);
  assert.equal(await DB.prepare("SELECT value FROM settings WHERE key='resource_alert_state'").first(),null);

  const day = n => new Date(Date.now()+n*86400000).toISOString().slice(0,10);
  await saveSiteOptions(DB,{show_expire:'true',public_notice_days:'3',expire_notification_timezone:'UTC'});
  await DB.prepare("UPDATE servers SET expire_date=? WHERE id='visible'").bind(day(5)).run();
  assert.equal((await read()).items.length,0);
  await saveRule({kind:'category',category:'expiry',ids:[],value:'7',timezone:'UTC',hour:'9',showPublicNotice:true});
  assert.equal((await read()).items.length,1);
  await DB.prepare("UPDATE servers SET expire_date=? WHERE id='visible'").bind(day(2)).run();
  assert.equal((await read()).items.length,1,'overlapping expiry windows use the same row');

  // The first 100 newest incidents have been hidden: visitors must still see the one older
  // public incident. Management paginates all of them and can edit an incident on page two.
  await saveRule({...offlineRule,showPublicNotice:true});
  const {notification_delivery:delivery}=await loadSiteSettings(DB);
  const many=Array.from({length:101},(_,i)=>`many-${i}`);
  await DB.prepare("INSERT INTO servers(id,name,is_hidden) SELECT value,value,'0' FROM json_each(?)").bind(JSON.stringify(many)).run();
  await DB.prepare(`INSERT INTO fable_active_notices(scope,server_id,started_at,is_hidden)
    SELECT ?,value,? - CAST(key AS INTEGER),CASE WHEN CAST(key AS INTEGER)<100 THEN 1 ELSE 0 END FROM json_each(?)`)
    .bind(delivery.publicAlerts.offline,Date.now(),JSON.stringify(many)).run();
  const [older]=await alerts();
  assert.equal(older.name,'many-100');assert.equal((await alerts(authorization))[0].id,older.id);
  const page = async p=>(await (await post('list_public_notices',{alert_page:p})).json());
  const top=await page(0);assert.equal(top.more_alerts,true);
  assert.equal(top.items.filter(x=>x.kind==='offline'&&x.hidden).length,100);
  assert.deepEqual((await page(1)).items.map(x=>x.id),[older.id]);
  assert.equal(await set(older.id,{read:true,alert_page:'invalid'}),400);
  assert.equal((await alerts(authorization))[0].read,false,'an invalid page must not mutate state');
  assert.equal(await set(older.id,{read:true}),200);assert.equal((await alerts(authorization))[0].read,true);

});
