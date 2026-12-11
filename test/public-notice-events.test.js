import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { applyAlertObservations } from '../src/features/publicNotices/alerts.js';
import { collectDateNotices, ensureEventLog, updateNoticeEvent } from '../src/features/publicNotices/events.js';

test('notification ledger retains each transition, dedupes bills, and shares public visibility and read state', async t => {
  const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = { DB, API_SECRET:'ledger-fixture-only' };
  const base = 'https://local.invalid';
  const ctx = {waitUntil(){}};
  const fetch = globalThis.fetch;
  t.mock.method(globalThis,'fetch',(input,...args) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input);
    if (['github.com','api.github.com','raw.githubusercontent.com'].includes(url.hostname)) return Promise.resolve(new Response('{}',{status:503}));
    return fetch(input,...args);
  });
  const get = (headers={},p=0) => worker.fetch(new Request(base+'/api/config?notice_page='+p,{headers}),env,ctx);
  await get();
  const scope = 'b'.repeat(32);
  await saveSiteOptions(DB, {is_public:'true',show_expire:'true',show_price:'true',public_notice_enabled:'true',tg_notify:'5',
    password:'fixture-hash',jwt_secret:'z'.repeat(36),expire_notification_timezone:'UTC',
    notification_delivery:{channels:[],routes:{},publicAlerts:{offline:scope}}});
  const authorization = {Authorization:'Bearer '+await generateToken(env,await loadSiteSettings(DB))};
  const post = (action,data,headers=authorization) => worker.fetch(new Request(base+'/admin/api',{method:'POST',
    headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({action,ledger:true,...data})}),env,ctx);
  const publicFeed = async (headers,p) => (await (await get(headers,p)).json()).features.fable_notice_events;
  const change = (id,data,headers) => post('set_public_notice_state',{id,...data},headers);
  const now = Date.now(), date = days => new Date(now+864e5*days).toISOString().slice(0,10);
  const date1 = date(5);
  for (const [i,id,hidden] of [[1,'visible','0'],[2,'hidden','1']]) {
    await DB.prepare('INSERT INTO servers(id,name,is_hidden,history_partition_id,expire_date,price,currency,billing_cycle) VALUES(?,?,?,?,?,?,?,?)')
      .bind(id,id,hidden,i,date1,'5.39','$','month').run();
  }
  assert.equal((await post('save_notification_card',{kind:'billing-rule',value:-1})).status,400);
  assert.equal((await post('save_notification_card',{kind:'billing-rule',value:3})).status,200);
  assert.deepEqual((await publicFeed()).events,[]);
  assert.equal((await post('save_notification_card',{kind:'billing-rule',value:7})).status,200);
  await collectDateNotices(DB, await loadSiteSettings(DB), now+10000); // same cycle doesn't duplicate
  const [bill] = (await publicFeed()).events;
  assert.equal(bill.id,'billing:visible:'+date1);
  assert.equal(bill.price,5.39);
  assert.equal((await publicFeed()).events.length,1);
  const observe = (down, at, details) => applyAlertObservations(DB,[[scope,'visible',down,details],[scope,'hidden',down,details]],at);
  await observe(false,now+15000); // no prior alert, no recovery
  await observe(true,now+20000,{offline_at:now+6000,neverExposed:'not in API'});
  await observe(true,now+21000,{offline_at:now+8000});
  const [alarm] = (await publicFeed()).events;
  assert.equal(alarm.kind,'offline');
  assert.equal(alarm.offline_at,now+6000);
  assert.equal(alarm.started_at,now+20000);
  assert.doesNotMatch(JSON.stringify(alarm),/neverExposed/);
  assert.ok((await (await get()).json()).features.fable_public_notices.alerts.some(n=>n.id===alarm.id));
  assert.equal((await change(alarm.id,{archived:true},{})).status,401);
  assert.equal((await change(alarm.id,{archived:true, read:true})).status,400);
  assert.equal((await change(alarm.id,{archived:true, archive:'yes'})).status,400);
  assert.equal((await change(alarm.id,{archived:true})).status,200);
  assert.equal((await publicFeed()).unread,1);
  assert.ok(!(await publicFeed(authorization)).events.some(n=>n.id===alarm.id));
  assert.ok(!((await (await get()).json()).features.fable_public_notices.alerts ?? []).some(n=>n.id===alarm.id));
  assert.equal((await post('read_public_notice',{id:alarm.id})).status,400);
  assert.equal((await (await post('list_public_notices',{})).json()).items.some(n=>n.id===alarm.id),false);
  const archivedAlarm = (await (await post('list_public_notices',{archive:true})).json()).items.find(n=>n.id===alarm.id);
  assert.equal(archivedAlarm.archived,true);
  assert.equal(archivedAlarm.read,false);
  assert.equal((await change(alarm.id,{archived:false,archive:true})).status,200);
  assert.equal((await publicFeed()).unread,2);
  await observe(false,now+30000);
  await observe(false,now+40000);
  const feed = await publicFeed();
  const [recovered] = feed.events;
  assert.equal(recovered.phase,'recovery');
  assert.equal(recovered.offline_at,now+6000);
  assert.equal(recovered.started_at,now+30000);
  assert.deepEqual(feed.events.map(n=>n.id),[recovered.id,alarm.id,bill.id]);
  assert.deepEqual(feed,await publicFeed(authorization));
  assert.equal(feed.unread,3);
  assert.equal((await change(alarm.id,{read:true},{})).status,401);
  assert.equal((await change(alarm.id,{read:true})).status,200);
  assert.equal((await change(bill.id,{pinned:true})).status,200);
  assert.equal((await publicFeed()).unread,2);
  assert.deepEqual((await publicFeed()).events.map(n=>n.id),[bill.id,recovered.id,alarm.id]);
  assert.equal((await change(alarm.id,{deleted:true})).status,200);
  await observe(true,now+41000); // a new episode is distinct from the deleted one
  await observe(false,now+42000);
  assert.ok(!(await publicFeed()).events.some(n=>n.id===alarm.id));
  assert.ok((await publicFeed()).events.some(n=>n.id===recovered.id));
  assert.equal((await change(bill.id,{hidden:true})).status,200);
  assert.ok(!(await publicFeed()).events.some(n=>n.id===bill.id));
  assert.equal((await change(bill.id,{hidden:false})).status,200);
  assert.equal((await change(bill.id,{archived:true})).status,200);
  await collectDateNotices(DB, await loadSiteSettings(DB), now+43000);
  assert.equal((await publicFeed()).events.some(n=>n.id===bill.id),false);
  const archive = (await (await post('list_public_notices',{archive:true})).json()).items;
  assert.deepEqual(archive.map(n=>[n.id,n.pinned,n.read]),[[bill.id,true,false]]);
  assert.equal((await change(bill.id,{archived:false,archive:true})).status,200);
  assert.equal((await publicFeed()).events[0].id,bill.id);

  await DB.prepare("UPDATE servers SET expire_date = ? WHERE id = 'visible'").bind(date(35)).run();
  await saveSiteOptions(DB,{show_price:'false'});
  await collectDateNotices(DB,await loadSiteSettings(DB),now+8*864e5);
  const retained=(await publicFeed()).events.find(n=>n.id===bill.id);
  assert.ok(retained,'renewing does not delete a bill already posted');
  assert.equal(retained.price,undefined);
  assert.equal(retained.billing_cycle,undefined);

  const oldRows = Array.from({length:100},(_,i)=>DB.prepare(
    "INSERT INTO fable_notice_events(id,server_id,kind,phase,occurred_at) VALUES (?,'visible','offline','notice',?)"
  ).bind('test:'+i,10000+i));
  await DB.batch(oldRows);
  assert.equal((await publicFeed()).more,true);
  assert.equal((await publicFeed({},1)).events.length,4);
  await DB.prepare("UPDATE servers SET is_hidden = '1' WHERE id = 'visible'").run();
  assert.deepEqual((await publicFeed()).events,[]);
  assert.ok((await (await post('list_public_notices',{})).json()).items.length>0);
  const trafficScope = 'c'.repeat(32), resourceScope = 'd'.repeat(32);
  await DB.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id) VALUES('sample','Sample','0',3)").run();
  await saveSiteOptions(DB,{notification_delivery:{channels:[],routes:{},publicAlerts:{traffic:trafficScope,'resource:sample-rule':resourceScope}}});
  await applyAlertObservations(DB,[
    [trafficScope,'sample',true,{value:93.2,threshold:85}],
    [resourceScope,'sample',true,{metrics:[{metric:'netOut',value:12500000,threshold:8000000},{metric:'invalid',value:1,threshold:1}]}],
  ],now+50000);
  await applyAlertObservations(DB,[
    [trafficScope,'sample',false,{value:62.4,threshold:85}],
    [resourceScope,'sample',false,{metrics:[{metric:'netOut',value:2000000,threshold:8000000}]}],
  ],now+60000);
  const details = (await publicFeed()).events.filter(n=>n.name==='Sample');
  assert.deepEqual(details.filter(n=>n.kind==='traffic').map(n=>[n.phase,n.alert_value,n.alert_threshold]),[
    ['recovery',62.4,85],['notice',93.2,85],
  ]);
  assert.deepEqual(details.filter(n=>n.kind==='resource').map(n=>n.alert_metrics),[
    [{metric:'netOut',value:2000000,threshold:8000000}],[{metric:'netOut',value:12500000,threshold:8000000}],
  ]);

});

test('archive migration keeps existing notification rows and can be rerun', async t => {
  const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  await db.prepare(`CREATE TABLE fable_notice_events (
    id TEXT PRIMARY KEY NOT NULL, server_id TEXT NOT NULL, kind TEXT NOT NULL,
    phase TEXT NOT NULL, occurred_at INTEGER NOT NULL, is_read INTEGER NOT NULL DEFAULT 0,
    is_hidden INTEGER NOT NULL DEFAULT 0, is_pinned INTEGER NOT NULL DEFAULT 0,
    is_deleted INTEGER NOT NULL DEFAULT 0)`).run();
  await db.prepare("INSERT INTO fable_notice_events VALUES ('old','node','offline','notice',10,1,0,1,0)").run();
  const row = () => db.prepare("SELECT is_read,is_pinned,is_hidden,is_archived FROM fable_notice_events WHERE id='old'").first();
  await ensureEventLog(db);
  assert.deepEqual(await row(),{is_read:1,is_pinned:1,is_hidden:0,is_archived:0});
  assert.equal(await updateNoticeEvent(db,'old',{archived:true}),true);
  await ensureEventLog(await mf.getD1Database('DB'));
  assert.deepEqual(await row(),{is_read:1,is_pinned:1,is_hidden:0,is_archived:1});
  assert.equal(await updateNoticeEvent(db,'old',{archived:false}),true);
  assert.deepEqual(await row(),{is_read:1,is_pinned:1,is_hidden:0,is_archived:0});
});
