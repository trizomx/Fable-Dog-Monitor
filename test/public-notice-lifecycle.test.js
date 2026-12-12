import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { applyAlertObservations } from '../src/features/publicNotices/alerts.js';
import { listNoticeEvents, readVisibleNoticeEvent, updateNoticeEvent } from '../src/features/publicNotices/events.js';
import { maintainPublicNoticeLifecycle } from '../src/features/publicNotices/lifecycle.js';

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
