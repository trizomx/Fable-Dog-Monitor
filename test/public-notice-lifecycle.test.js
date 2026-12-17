import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { applyAlertObservations } from '../src/features/publicNotices/alerts.js';
import { collectDateNotices, ensureEventLog, listNoticeEvents, readVisibleNoticeEvent, updateNoticeEvent } from '../src/features/publicNotices/events.js';
import { maintainPublicNoticeLifecycle, retireLongOfflineDateNotices } from '../src/features/publicNotices/lifecycle.js';

import { saveMetricsHistory, initDatabase } from '../src/database/schema.js';
import { clearAllCaches } from '../src/utils/cache.js';
import { publicNoticeFeature } from '../src/features/publicNotices/feed.js';
import { listNoticeItems } from '../src/features/publicNotices/store.js';
import { persistOfflineHistory } from '../src/database/offlineHistory.js';
import { SERVER_ONLINE_WINDOW_MS } from '../src/utils/config.js';

const DAY=864e5;
test('the opt-in setting replaces only corresponding notices and expires read recoveries after the configured time', async t => {
  const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = { DB, API_SECRET:'notices-fixture-only' };
  const base='https://local.invalid';
  const ctx={waitUntil(){}};
  const fetch=globalThis.fetch;
  t.mock.method(globalThis,'fetch',(input,...args) => String(input).includes('github')
    ? Promise.resolve(new Response('{}',{status:503})) : fetch(input,...args));
  await worker.fetch(new Request(base+'/api/config'),env,ctx);
  const scope = 'd'.repeat(32);
  const settings = () => loadSiteSettings(DB,{requireFresh:true});
  await saveSiteOptions(DB,{is_public:'true',public_notice_enabled:'true',tg_notify:'5',password:'fixture-hash',
    jwt_secret:'z'.repeat(36),notification_delivery:{channels:[],routes:{},publicAlerts:{offline:scope}}});
  const authorization={Authorization:'Bearer '+await generateToken(env, await settings())};
  const post=(data,headers=authorization)=>worker.fetch(new Request(base+'/admin/api',{method:'POST',
    headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)}),env,ctx);
  assert.equal((await settings()).public_notice_auto_cleanup,'false');
  assert.equal((await settings()).public_notice_retention_hours,24);
  const set=(enabled,headers)=>post({action:'save_settings',settings:{public_notice_auto_cleanup:String(enabled)}},headers);
  assert.equal((await set(true,{})).status,401);
  const at = Date.parse('2026-12-12T00:00:00Z');
  const events = async () => (await listNoticeEvents(DB,'management')).events;
  for (const [i,id] of ['node-a','node-b','node-c','node-d'].entries()) {
    await DB.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id) VALUES(?,?,'0',?)").bind(id,id,i+1).run();
  }
  const observe=(id,down,offset)=>applyAlertObservations(DB,[[scope,id,down,null]],at+offset);
  await observe('node-a',true,-100);
  await observe('node-a',false,-90);
  assert.equal((await events()).filter(e=>e.name==='node-a').length,2); // default unchanged
  assert.equal((await set(true)).status,200);
  assert.equal((await settings()).public_notice_auto_cleanup,'true');
  await saveSiteOptions(DB,{cloudflare_usage_rule:{publicNotice:true}});
  await observe('node-b',true,-80);
  await observe('node-b',true,-79);
  await observe('node-c',true,-70);
  const offlineB=(await events()).find(e=>e.name==='node-b');
  await updateNoticeEvent(DB,offlineB.id,{read:true},at-60); // active alerts don't age out
  await observe('node-b',false,-50);
  await observe('node-b',false,-40);
  assert.deepEqual((await events()).filter(e=>e.name==='node-b').map(e=>e.phase),['recovery']);
  assert.deepEqual((await events()).filter(e=>e.name==='node-c').map(e=>e.phase),['notice']);
  const recovered=(await events()).find(e=>e.name==='node-b');
  await observe('node-d',true,-35);
  await observe('node-d',false,-30);
  const pinned=(await events()).find(e=>e.name==='node-d');
  await updateNoticeEvent(DB,pinned.id,{pinned:true});
  await updateNoticeEvent(DB,pinned.id,{read:true},at);

  await DB.prepare("INSERT INTO fable_notice_events(id,server_id,kind,phase,occurred_at) VALUES('cloudflare:2026-12-11','Cloudflare','cloudflare','notice',?)").bind(at-20).run();
  await maintainPublicNoticeLifecycle(DB,await settings(),at-1);
  assert.ok((await events()).some(e=>e.id==='cloudflare:2026-12-11'));
  const current=await settings();
  await Promise.all([maintainPublicNoticeLifecycle(DB,current,at),maintainPublicNoticeLifecycle(DB,current,at+75)]);
  const cf=(await events()).filter(e=>e.kind==='cloudflare');
  assert.deepEqual(cf.map(e=>[e.id,e.phase,e.started_at,e.read]),[['cloudflare-reset:2026-12-12','recovery',at,false]]);
  assert.equal((await listNoticeEvents(DB,'visitor')).events.find(e=>e.id===cf[0].id)?.phase,'recovery');
  await readVisibleNoticeEvent(DB,recovered.id,true,at+100);
  await readVisibleNoticeEvent(DB,recovered.id,true,at+200); // second opening does not postpone expiry
  await maintainPublicNoticeLifecycle(DB,current,at+DAY+99);
  assert.ok((await events()).some(e=>e.id===recovered.id));
  await maintainPublicNoticeLifecycle(DB,current,at+DAY+100);
  assert.ok(!(await events()).some(e=>e.id===recovered.id));
  assert.ok((await events()).some(e=>e.id===pinned.id));
  assert.ok((await events()).some(e=>e.id===cf[0].id)); // unread reset stays
  await updateNoticeEvent(DB,cf[0].id,{read:true},at);
  await updateNoticeEvent(DB,cf[0].id,{read:false},at+100);
  await maintainPublicNoticeLifecycle(DB,current,at+8*DAY);
  assert.ok((await events()).some(e=>e.id===cf[0].id && !e.read));
  await updateNoticeEvent(DB,cf[0].id,{read:true},at+8*DAY);
  await updateNoticeEvent(DB,cf[0].id,{archived:true});
  await maintainPublicNoticeLifecycle(DB,current,at+16*DAY);
  assert.ok((await listNoticeEvents(DB,'archive')).events.some(e=>e.id===cf[0].id));
  assert.equal((await post({action:'save_settings',settings:{public_notice_retention_hours:2}})).status,200);
  assert.equal((await settings()).public_notice_retention_hours,2);
  await updateNoticeEvent(DB,cf[0].id,{archived:false});
  await updateNoticeEvent(DB,cf[0].id,{read:false});
  await updateNoticeEvent(DB,cf[0].id,{read:true},at+17*DAY);
  await maintainPublicNoticeLifecycle(DB,current,at+17*DAY+7_199_999);
  assert.ok((await events()).some(e=>e.id===cf[0].id));
  await maintainPublicNoticeLifecycle(DB,current,at+17*DAY+7_200_000);
  assert.ok(!(await events()).some(e=>e.id===cf[0].id));
  const renewalAt=at+18*DAY;
  const renewalKinds=['renewal_manual','renewal_auto','renewal_undo'];
  for(const kind of [...renewalKinds,'expiry','billing','expiry_online']){
    for(const state of ['read','unread','pinned','archived','old-read']){
      const notice=kind+':'+state;
      await DB.prepare(`INSERT INTO fable_notice_events (id,server_id,kind,phase,occurred_at,is_read,is_pinned,is_archived)
        VALUES(?,'node-a',?,'notice',?,?,?,?)`).bind(notice,kind,renewalAt,+(state==='old-read'),+(state==='pinned'),+(state==='archived')).run();
      if(['read','pinned','archived'].includes(state)) await updateNoticeEvent(DB,notice,{read:true},renewalAt);
    }
  }
  await maintainPublicNoticeLifecycle(DB,current,renewalAt+7_199_999);
  let active=new Set((await events()).map(e=>e.id));
  assert.ok(renewalKinds.every(kind=>active.has(kind+':read')));
  await maintainPublicNoticeLifecycle(DB,current,renewalAt+7_200_000);
  active=new Set((await events()).map(e=>e.id));
  const archived=new Set((await listNoticeEvents(DB,'archive')).events.map(e=>e.id));
  for(const kind of renewalKinds){
    assert.ok(!active.has(kind+':read'));
    assert.ok(active.has(kind+':unread'));
    assert.ok(active.has(kind+':pinned'));
    assert.ok(active.has(kind+':old-read')); // no read timestamp means no guessed deadline
    assert.ok(archived.has(kind+':archived'));
  }
  for(const kind of ['expiry','billing','expiry_online']) assert.ok(active.has(kind+':read'));
  assert.equal((await set(false)).status,200);
  await updateNoticeEvent(DB,pinned.id,{pinned:false});
  await maintainPublicNoticeLifecycle(DB,current,at+16*DAY); // stale caller settings cannot override saved off
  assert.ok((await events()).some(e=>e.id===pinned.id));
});


test('3-day offline cleanup removes only generated date notices using current live D1 data',async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database('DB');
  // The existing node test module has a module-wide DB boot flag. Build
  // isolated shape only if it already booted another D1 database.
  const servers=await DB.prepare("SELECT name FROM sqlite_master WHERE name='servers'").first();
  if (!servers) {
    await initDatabase(DB);
    if (!await DB.prepare("SELECT name FROM sqlite_master WHERE name='servers'").first()) {
      const freshSchema=await import('../src/database/schema.js?offline-test');
      await freshSchema.initDatabase(DB);
    }
  }
  await ensureEventLog(DB);
  clearAllCaches();
  const now=Date.parse('2026-12-17T09:00:00Z');
  const cutoff=now-3*DAY-SERVER_ONLINE_WINDOW_MS;
  const due='2026-12-18';
  const precise=Date.parse(due+'T12:00:00Z');
  await saveSiteOptions(DB,{is_public:'true',public_notice_enabled:'true',show_expire:'true',
    public_notice_auto_cleanup:'false',expire_reminder:'5',billing_notice_days:5,
    notification_delivery:{channels:[],routes:{},publicAlerts:{expiry:'d'.repeat(32)}}});
  const settings=await loadSiteSettings(DB,{requireFresh:true});
  const fixtures=[
    ['old',1,null,cutoff-1], ['boundary',2,null,cutoff], ['live',3,null,now-30_000],
    ['never',4,null,null], ['precise',5,precise,cutoff-60_000], ['new-date',6,null,cutoff-10_000],
    ['race',7,null,cutoff-90_000], ['recycled',8,null,null], ['replay',9,null,cutoff-80_000],
    ['operator',10,precise,now-20_000]
  ];
  for (const [id,p,ms,ts] of fixtures) {
    await DB.prepare(`INSERT INTO servers(id,name,is_hidden,history_partition_id,timestamp,expire_date,expire_at_ms,expire_timezone)
      VALUES(?,?,'0',?,?,?,?,?)`).bind(id,id,p,id==='recycled'?now-2*DAY:now-10*DAY,due,ms,ms?'UTC':null).run();
    if (ts) await saveMetricsHistory(DB,id,p,{cpu:1},'',ts,'1.1.5u');
  }
  await saveMetricsHistory(DB,'former-node',8,{cpu:1},'',cutoff-80_000,'1.1.5u');
  await persistOfflineHistory(DB,'replay',[{ts:now-10_000,metrics:{cpu:1}}]);
  // Seed existing generated and unrelated entries; old/precise include
  // pinned/archived examples. Stale new-date has none to begin with.
  for (const id of ['old','boundary','live','never','precise','race','recycled','replay','operator']) {
    const ms=['precise','operator'].includes(id)?precise:null;
    for (const kind of ['expiry','billing']) {
      await DB.prepare(`INSERT INTO fable_notice_events (id,server_id,kind,phase,occurred_at,
        expires_on,expire_at_ms,expire_timezone,is_pinned,is_archived)
        VALUES (?,?,?,'notice',?,?,?,?,?,?)`).bind(`${kind}:${id}:${due}`,id,kind,now-DAY,due,ms,ms?'UTC':null,
          +(id==='old' && kind==='expiry'),+(id==='precise' && kind==='billing')).run();
    }
  }
  assert.equal(await updateNoticeEvent(DB,`billing:operator:${due}`,{deleted:true}),true);
  await DB.prepare("UPDATE servers SET expire_timezone='Asia/Tokyo' WHERE id='operator'").run();
  for (const [kind,date] of [['offline',null],['renewal_auto',null],['expiry_online',due],['billing',null]]) {
    await DB.prepare(`INSERT INTO fable_notice_events (id,server_id,kind,phase,occurred_at,expires_on)
      VALUES (?,'old',?,'notice',?,?)`).bind(`unrelated:${kind}`,kind,now-DAY,date).run();
  }
  // Simulate a reconnect immediately before the destructive SQL, after any
  // earlier application work, to prove the decision is not a cached read.
  let cleanupSql, bindArgs;
  const racingDb={prepare(sql) {
    if (!sql.includes('WITH candidates AS MATERIALIZED')) return DB.prepare(sql);
    cleanupSql=sql;
    return {bind(...params) {
      bindArgs=params;
      return {async run() {
        await saveMetricsHistory(DB,'race',7,{cpu:2},'',now-1000,'1.1.5u');
        return DB.prepare(sql).bind(...params).run();
      }};
    }};
  },batch:statements=>DB.batch(statements)};
  assert.equal(await retireLongOfflineDateNotices(racingDb,now),6);
  const {results:plan}=await DB.prepare('EXPLAIN QUERY PLAN '+cleanupSql).bind(...bindArgs).all();
  assert.equal(plan.filter(row=>row.detail.includes('idx_fable_open_date_notices')).length,2,JSON.stringify(plan));
  assert.ok(plan.some(row=>row.detail.includes('SEARCH h USING INTEGER PRIMARY KEY')),JSON.stringify(plan));
  assert.equal(await retireLongOfflineDateNotices(DB,now),0);
  for (const id of ['old','precise','replay']) {
    assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM fable_notice_events WHERE server_id=? AND expires_on=? AND is_deleted=1')
      .bind(id,due).first('n'),2);
  }
  const open=async()=>new Set((await listNoticeEvents(DB,'management')).events.map(e=>e.id));
  let visible=await open();
  for (const id of ['boundary','live','never','race','recycled']) assert.ok(visible.has(`billing:${id}:${due}`));
  for (const kind of ['offline','renewal_auto','expiry_online','billing']) assert.ok(visible.has(`unrelated:${kind}`));
  await collectDateNotices(DB,settings,now);
  visible=await open();
  for (const id of ['old','precise','new-date','replay','operator']) assert.ok(![...visible].some(key=>key.startsWith(`billing:${id}:`)));
  assert.equal(await DB.prepare('SELECT detail FROM fable_notice_events WHERE id=?')
    .bind(`billing:operator:${due}`).first('detail'),null,'user dismissal is never relabeled as automatic cleanup');
  const legacy=()=>listNoticeItems(DB,settings,'visitor',now);
  assert.ok((await legacy()).every(e=>!['old','new-date','replay'].includes(e.name)));
  // A minute after recovery, a distinct cycle can create a notice; deleted
  // occurrences remain deleted, even in the dynamic legacy feed.
  await saveMetricsHistory(DB,'old',1,{cpu:2},'',now,'1.1.5u');
  await saveMetricsHistory(DB,'precise',5,{cpu:2},'',now,'1.1.5u');
  await DB.prepare("UPDATE servers SET expire_date='2026-12-19',expire_timezone='Pacific/Kiritimati' WHERE id='precise'").run();
  await collectDateNotices(DB,settings,now);
  assert.ok(![...await open()].some(key=>key.startsWith('billing:precise:')),
    'recovering with a cross-midnight timezone correction does not create a new precise occurrence');
  const revised=precise+60_000;
  await DB.prepare("UPDATE servers SET expire_at_ms=?,expire_date=?,expire_timezone='UTC' WHERE id='precise'").bind(revised,due).run();
  await collectDateNotices(DB,settings,now);
  assert.ok((await open()).has(`billing:precise:${due}:${revised}:UTC`));
  const front=await publicNoticeFeature(DB,settings,true,true,now);
  assert.ok(front.fable_public_notices.items.some(e=>e.name==='live'));
  assert.ok(!front.fable_public_notices.items.some(e=>e.name==='old'),'legacy public feed cannot re-emit a deleted cycle on recovery');
});
