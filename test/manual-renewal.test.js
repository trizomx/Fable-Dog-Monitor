import { maintainPublicNoticeLifecycle } from '../src/features/publicNotices/lifecycle.js';
import { manualRenewalPreset } from "../src/frontend/utils/manual-renewal.js";
import { parseExpiryWallTime } from "../src/shared/expiry-schedule.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings,saveSiteOptions } from '../src/utils/settings.js';
import { clearServersListCache } from '../src/utils/cache.js';
import { saveMetricsHistory, getLatestMetrics } from '../src/database/schema.js';
import { collectExpiryOnlineNotices } from '../src/features/manualRenewal/overdueNotice.js';
import { checkExpiringServers } from '../src/services/notification.js';
import { advanceDueRenewals } from '../src/features/renewal/store.js';
import { collectDateNotices,listNoticeEvents,readVisibleNoticeEvent,updateNoticeEvent } from '../src/features/publicNotices/events.js';

const ISO = ms => new Date(ms).toISOString();
const day=86400000;

test('manual renewal records and safely undoes expiry while overdue-online notices require a fresh post-boundary report',async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database('DB');
  const env={DB,API_SECRET:'manual-renewal-fixture-only'}, base='https://local.invalid',ctx={waitUntil(){}};
  const realFetch=globalThis.fetch;
  t.mock.method(globalThis,'fetch',(input,...rest)=>{
    const url=new URL(typeof input==='string'?input: input?.url || input);
    return ['api.github.com','github.com','raw.githubusercontent.com'].includes(url.hostname)
      ? Promise.resolve(new Response('{}',{status:503})) : realFetch(input,...rest);
  });
  await worker.fetch(new Request(base+'/api/config'),env,ctx);
  const scope='a'.repeat(32), delivery={channels:[],routes:{},publicAlerts:{expiry:scope}};
  await saveSiteOptions(DB,{password:'fixture-hash',jwt_secret:'z'.repeat(36),is_public:'true',show_expire:'true',
    public_notice_enabled:'true',notification_delivery:delivery});
  const auth='Bearer '+await generateToken(env,await loadSiteSettings(DB));
  const admin=(action,data={},authorized=true)=>worker.fetch(new Request(base+'/admin/api',{
    method:'POST',headers:{'Content-Type':'application/json',...(authorized?{Authorization:auth}:{})},body:JSON.stringify({action,...data})
  }),env,ctx);
  const now=Math.floor(Date.now()/1000)*1000, edge=now-30_000;
  const rev='1'.repeat(32);
  const id='10000000-0000-4000-8000-000000000001';
  const privateId='10000000-0000-4000-8000-000000000002';
  const autoId='10000000-0000-4000-8000-000000000003';
  const staleId='10000000-0000-4000-8000-000000000004';
  const futureId='10000000-0000-4000-8000-000000000005';
  for(const [nid,name,p,hidden,auto,due] of [[id,'Manual',1,'0','0',edge],[privateId,'Private',2,'1','0',edge],
    [autoId,'Automatic',3,'0','1',edge],[staleId,'Old report',4,'0','0',now-999000],[futureId,'Future',5,'0','0',now+60000]]) {
    await DB.prepare(`INSERT INTO servers(id,name,is_hidden,history_partition_id,expire_date,expire_at_ms,expire_timezone,auto_renewal,
        reset_day,traffic_reset_recurrence,traffic_expiry_revision) VALUES (?,?,?,?,?,?,'UTC',?,0,'expiry',?)`)
      .bind(nid,name,hidden,p,ISO(due).slice(0,10),due,auto,rev).run();
  }
  clearServersListCache();
  const settings=()=>loadSiteSettings(DB);
  for(const [p,nid,stamp] of [[1,id,edge-1000],[2,privateId,now-1000],[3,autoId,now-1000],[4,staleId,now-700000],[5,futureId,now-1000]]) {
    await saveMetricsHistory(DB,nid,p,{net_rx_monthly:500},'',stamp,'1.1.5p');
  }
  const scan=async()=>collectExpiryOnlineNotices(DB,await settings(),now);
  assert.equal(await scan(),0,'fresh but pre-boundary reports do not count');
  await saveMetricsHistory(DB,id,1,{net_rx_monthly:555},'',edge+1000,'1.1.5p');
  assert.equal(await scan(),1);
  assert.equal(await scan(),0);
  let events=(await listNoticeEvents(DB,'public')).events;
  assert.equal(events.length,1);
  assert.equal(events[0].kind,'expiry_online');
  assert.equal(events[0].expire_at_ms,edge);
  assert.equal(events[0].expires_on,ISO(edge).slice(0,10));
  assert.equal(events[0].price,undefined);
  const noticeId=events[0].id;
  // Historical event display fields may differ after an administrator
  // corrects the timezone without altering the stored expiry instant.
  await DB.prepare('UPDATE fable_notice_events SET expires_on=?,expire_timezone=? WHERE id=?')
    .bind(ISO(edge-day).slice(0,10),'America/Los_Angeles',noticeId).run();
  assert.equal(await scan(),0,'the same exact timestamp retains a single event identity across timezone corrections');
  await saveSiteOptions(DB,{public_notice_enabled:'false'});
  assert.equal((await listNoticeEvents(DB,'public')).events.length,0);
  await saveSiteOptions(DB,{public_notice_enabled:'true'});
  const fromLedger=key=>DB.prepare('SELECT * FROM fable_notice_events WHERE id=?').bind(key).first();
  const insertOverdue=(node,date,ms=null,tz=null)=>DB.prepare(`INSERT INTO fable_notice_events
    (id,server_id,kind,phase,occurred_at,expires_on,expire_at_ms,expire_timezone,is_archived)
    VALUES (?,?,'expiry_online','notice',?,?,?,?,1)`).bind(`expiry-online:${node}:${ms ?? date}`,node,now,date,ms,tz).run();
  const otherEdge=edge-1000;
  const otherId=`expiry-online:${id}:${otherEdge}`;
  const otherNode=`expiry-online:${privateId}:${edge}`;
  await insertOverdue(id,ISO(edge).slice(0,10),otherEdge,'UTC');
  await insertOverdue(privateId,ISO(edge).slice(0,10),edge,'UTC');

  const old={expire_date:ISO(edge).slice(0,10),expire_at_ms:edge,expire_timezone:'UTC',renewal_schedule:null};
  const req=(when,expected=old)=>({id,expected_expiry:expected,expire_at_local:ISO(when).slice(0,19),expire_timezone:'UTC'});
  const newTime=now+31*day;
  assert.equal((await admin('record_manual_renewal',req(newTime),false)).status,401);
  assert.equal((await admin('record_manual_renewal',req(edge))).status,400);
  assert.equal((await admin('record_manual_renewal',req(newTime,{...old,expire_at_ms:1}))).status,400);
  assert.ok(await fromLedger(noticeId),'rejected requests cannot delete the alert');
  const contenders=await Promise.all([admin('record_manual_renewal',req(newTime)),admin('record_manual_renewal',req(newTime))]);
  assert.deepEqual(contenders.map(r=>r.status).sort(),[200,400]);
  const record=contenders.find(r=>r.status===200);
  assert.equal(record.status,200,await record.clone().text());
  const saved=(await record.json()).server;
  assert.equal(saved.expire_at_ms,newTime);
  assert.equal(saved.manual_renewal.before.expire_at_ms,edge);
  assert.equal(saved.manual_renewal.after.expire_at_ms,newTime);
  assert.equal(saved.manual_renewal.can_undo,true);
  assert.equal(await fromLedger(noticeId),null,'successful manual renewal deletes the exact alert');
  assert.ok(await fromLedger(otherId),'a different occurrence on the same date survives');
  assert.ok(await fromLedger(otherNode),'a different node at the exact same timestamp survives');
  assert.equal(await scan(),0,'a collector cannot recreate the old occurrence after renewal');
  const renewalId=saved.manual_renewal.id;
  const read=()=>DB.prepare('SELECT * FROM servers WHERE id=?').bind(id).first();
  assert.equal((await read()).traffic_expiry_due_ms,edge);
  assert.equal((await read()).traffic_expiry_revision,rev);
  assert.equal((await read()).auto_renewal,'0');
  const listing=await (await admin('list',{refresh:true})).json();
  const display=listing.servers.find(s=>s.id===id);
  assert.equal(display.expire_at_ms,newTime);
  assert.equal(display.manual_renewal.id,renewalId);
  assert.equal(display.manual_renewal_record,undefined);
  const publicNode=await (await worker.fetch(new Request(base+'/api/server?id='+id),env,ctx)).json();
  assert.equal(publicNode.manual_renewal,undefined);
  assert.equal(publicNode.manual_renewal_record,undefined);
  const publicList=await (await worker.fetch(new Request(base+'/api/servers'),env,ctx)).json();
  const publicListNode=publicList.servers.find(s=>s.id===id);
  assert.equal(publicListNode.manual_renewal,undefined);
  assert.equal(publicListNode.manual_renewal_record,undefined);
  await saveMetricsHistory(DB,id,1,{net_rx_monthly:999,traffic_reset_key:`e1|${rev}`,
    traffic_period_started_at_ms:edge,traffic_next_reset_at_ms:newTime},'',now-1000,'1.1.5p');
  assert.equal((await getLatestMetrics(DB,id,await read())).traffic_period_started_at_ms,edge);

  await saveSiteOptions(DB,{public_notice_auto_cleanup:'true'});
  const manualNotice=(await listNoticeEvents(DB,'management')).events.find(e=>e.kind==='renewal_manual');
  await updateNoticeEvent(DB,manualNotice.id,{read:true},now);
  await maintainPublicNoticeLifecycle(DB,await settings(),now+day);
  assert.ok(!(await listNoticeEvents(DB,'management')).events.some(e=>e.id===manualNotice.id));
  assert.equal(JSON.parse((await read()).manual_renewal_record).id,renewalId);
  await saveSiteOptions(DB,{public_notice_auto_cleanup:'false'});

  const undo=await admin('undo_manual_renewal',{id,renewal_id:renewalId});
  assert.equal(undo.status,200,await undo.clone().text());
  assert.equal((await undo.json()).server.expire_at_ms,edge);
  assert.equal((await read()).traffic_expiry_due_ms,edge);
  assert.equal((await read()).traffic_expiry_revision,rev);
  assert.equal((await getLatestMetrics(DB,id,await read())).traffic_period_started_at_ms,edge);
  assert.equal((await getLatestMetrics(DB,id,await read())).net_rx_monthly,999);
  assert.equal((await admin('undo_manual_renewal',{id,renewal_id:renewalId})).status,400);
  assert.equal(await scan(),1,'undo allows a still-current alert to be collected again');
  assert.equal(await updateNoticeEvent(DB,noticeId,{deleted:true}),true);
  assert.equal(await scan(),0,'explicit dismissal still suppresses the same occurrence');
  const second=await (await admin('record_manual_renewal',req(newTime))).json();
  assert.equal(second.server.expire_at_ms,newTime);
  assert.equal((await fromLedger(noticeId)).is_deleted,1,'renewal preserves the explicit dismissal tombstone');
  const correction=newTime+3*day;
  const edit=await admin('edit',{id,name:'Manual',is_hidden:'0',collect_interval:0,report_interval:60,wss_report_interval:2,
    reset_day:0,connection_mode:'http',ping_mode:'tcp',expire_date:ISO(correction).slice(0,10),expire_mode:'precise',
    expire_at_local:ISO(correction).slice(0,19),expire_timezone:'UTC',renewal_schedule:null,traffic_reset_recurrence:'expiry'});
  assert.equal(edit.status,200,await edit.clone().text());
  assert.equal((await read()).manual_renewal_record,null,'date correction cancels the stale undo token');
  assert.equal((await read()).traffic_expiry_due_ms,null,'ordinary correction still cancels the prior pending edge');
  assert.equal((await admin('undo_manual_renewal',{id,renewal_id:second.server.manual_renewal.id})).status,400);
  assert.equal((await read()).expire_at_ms,correction);

  const autoSchedule=JSON.stringify({v:1,mode:'days',interval:30,day:null,zone:'UTC',anchor_date:old.expire_date,anchor_ms:edge});
  await DB.prepare('UPDATE servers SET renewal_schedule=? WHERE id=?').bind(autoSchedule,autoId).run();
  const autoRecord=await admin('record_manual_renewal',{...req(newTime,{...old,renewal_schedule:autoSchedule}),id:autoId});
  assert.equal(autoRecord.status,200,await autoRecord.clone().text());
  const autoRenewalId=(await autoRecord.json()).server.manual_renewal.id;
  await insertOverdue(autoId,ISO(newTime).slice(0,10),newTime,'UTC');
  assert.equal(await advanceDueRenewals(DB,newTime),1);
  assert.equal(await fromLedger(`expiry-online:${autoId}:${newTime}`),null,'scheduled auto renewal deletes the exact alert');
  assert.equal((await admin('undo_manual_renewal',{id:autoId,renewal_id:autoRenewalId})).status,400,
    'auto-advanced expiry cannot be overwritten with a stale undo token');

  const legacyId='10000000-0000-4000-8000-000000000071';
  const previousDay=ISO(now-day).slice(0,10);
  await DB.prepare(`INSERT INTO servers(id,name,is_hidden,history_partition_id,expire_date,auto_renewal,billing_cycle)
    VALUES(?,?,'0',25,?,'1','month')`).bind(legacyId,'Legacy',previousDay).run();
  await insertOverdue(legacyId,previousDay);
  clearServersListCache();
  await checkExpiringServers(DB,{now});
  assert.equal(await fromLedger(`expiry-online:${legacyId}:${previousDay}`),null,'legacy auto renewal deletes the date-only alert');
  // A server can be explicitly edited back to the same occurrence and renewed
  // again. The audit entry stays deduplicated but the old alert still goes.
  await DB.prepare('UPDATE servers SET expire_date=? WHERE id=?').bind(previousDay,legacyId).run();
  await insertOverdue(legacyId,previousDay);
  clearServersListCache();
  await checkExpiringServers(DB,{now});
  assert.equal(await fromLedger(`expiry-online:${legacyId}:${previousDay}`),null,'an existing auto audit cannot block deletion');
  const legacyPreciseId='10000000-0000-4000-8000-000000000072';
  const precise=now-day;
  await DB.prepare(`INSERT INTO servers(id,name,is_hidden,history_partition_id,expire_date,expire_at_ms,expire_timezone,auto_renewal,billing_cycle)
    VALUES(?,'Legacy precise','0',26,?,?,'UTC','1','month')`).bind(legacyPreciseId,previousDay,precise).run();
  await insertOverdue(legacyPreciseId,previousDay,precise,'UTC');
  clearServersListCache();
  await checkExpiringServers(DB,{now});
  assert.equal(await fromLedger(`expiry-online:${legacyPreciseId}:${precise}`),null,'legacy precise auto renewal deletes the exact alert');
  const ledger=await listNoticeEvents(DB,'signed-in');
  const byKind=kind=>ledger.events.filter(e=>e.kind===kind);
  assert.equal(byKind('renewal_manual').length,2);
  assert.equal(byKind('renewal_undo').length,1);
  assert.equal(byKind('renewal_auto').length,3);
  const undoEvent=byKind('renewal_undo')[0];
  assert.equal(undoEvent.renewal_from_ms,newTime);
  assert.equal(undoEvent.renewal_to_ms,edge);
  assert.equal(undoEvent.renewal_to_timezone,'UTC');
  const legacy=byKind('renewal_auto').find(e=>e.name==='Legacy');
  assert.equal(legacy.renewal_from_date,previousDay);
  assert.equal(legacy.renewal_from_ms,undefined);
  assert.ok(legacy.renewal_to_date > previousDay);
  assert.equal(legacy.price,undefined);
  const config=(authorization)=>worker.fetch(new Request(base+'/api/config',{headers:authorization?{Authorization:auth}:{}}),env,ctx);
  const signed=await config(true);
  assert.match(signed.headers.get('Cache-Control'),/no-store/);
  const signedFeed=(await signed.json()).features.fable_notice_events;
  assert.ok(signedFeed.events.some(e=>e.id===undoEvent.id));
  assert.equal(signedFeed.unread,6);
  for (const shared of ['true','false']) {
    await saveSiteOptions(DB,{public_notice_guest_enabled:'true',public_notice_guest_shared:shared});
    const guestFeed=(await (await config(false)).json()).features.fable_notice_events;
    assert.ok(guestFeed.events.every(e=>!e.kind?.startsWith('renewal_')));
    assert.ok(!guestFeed.unread);
  }
  assert.equal(await readVisibleNoticeEvent(DB,undoEvent.id),null);
  assert.equal((await admin('read_public_notice',{id:undoEvent.id},false)).status,401);
  assert.equal((await admin('read_public_notice',{id:undoEvent.id})).status,200);

  // The date update cannot commit without its notice.
  await insertOverdue(id,ISO(correction).slice(0,10),correction,'UTC');
  await DB.prepare(`CREATE TRIGGER deny_test_notice BEFORE INSERT ON fable_notice_events
    WHEN NEW.kind='renewal_manual' BEGIN SELECT RAISE(ABORT,'test ledger failure'); END`).run();
  const failure=await admin('record_manual_renewal',req(correction+day,{
    expire_date:ISO(correction).slice(0,10),expire_at_ms:correction,expire_timezone:'UTC',renewal_schedule:null
  }));
  assert.ok(failure.status >= 400);
  assert.equal((await read()).expire_at_ms,correction);
  const pendingAlert=`expiry-online:${id}:${correction}`;
  assert.ok(await fromLedger(pendingAlert),'a failed audit leaves the alert untouched');
  await DB.prepare('DROP TRIGGER deny_test_notice').run();
  await DB.prepare(`CREATE TRIGGER deny_test_overdue_delete BEFORE DELETE ON fable_notice_events
    WHEN OLD.kind='expiry_online' BEGIN SELECT RAISE(ABORT,'test overdue cleanup failure'); END`).run();
  const denied=await admin('record_manual_renewal',req(correction+day,{
    expire_date:ISO(correction).slice(0,10),expire_at_ms:correction,expire_timezone:'UTC',renewal_schedule:null
  }));
  assert.equal(denied.status,500);
  assert.equal((await read()).expire_at_ms,correction,'failed cleanup rolls back the date');
  assert.ok(await fromLedger(pendingAlert));
  assert.equal(await DB.prepare(`SELECT COUNT(*) AS n FROM fable_notice_events
    WHERE kind='renewal_manual' AND server_id=? AND renewal_from_ms=?`).bind(id,correction).first('n'),0,
    'failed cleanup rolls back the success audit too');
});

test('manual renewal presets start at the saved expiry and distinguish a calendar month from 30 days', () => {
  const original = parseExpiryWallTime('2028-01-31T19:07:59', 'Asia/Tokyo')
  assert.deepEqual(manualRenewalPreset(original, 'month'), {
    date:'2028-02-29', clock:'19:07:59', zone:'Asia/Tokyo', choice:'earlier'
  })
  assert.equal(manualRenewalPreset(original, 'days').date, '2028-03-01')
  assert.equal(manualRenewalPreset({expire_date:'2027-02-02'}, 'month', 'Asia/Shanghai').date, '2027-03-02')
  assert.deepEqual(manualRenewalPreset({expire_date:'2027-02-02'}, 'days', 'Asia/Shanghai'), {
    date:'2027-03-04', clock:'00:00:00', zone:Intl.DateTimeFormat('en',{timeZone:'Asia/Shanghai'}).resolvedOptions().timeZone, choice:'earlier'
  })
  assert.equal(manualRenewalPreset({}, 'month'), null)
  assert.equal(manualRenewalPreset(original, 'custom'), null)
})

test('manual renewal presets round-trip deterministic provider wall time across DST', () => {
  const original = parseExpiryWallTime('2026-10-01T01:30:59', 'America/New_York')
  const preset = manualRenewalPreset(original, 'month')
  assert.equal(preset.date, '2026-11-01')
  assert.equal(preset.clock, '01:30:59')
  assert.equal(preset.choice, 'earlier')
  assert.equal(parseExpiryWallTime(preset.date+'T'+preset.clock,preset.zone,preset.choice).expire_at_ms,
    Date.parse('2026-11-01T05:30:59Z'))
})

test('quarterly and annual manual presets advance once and clamp leap-day anniversaries', () => {
  const original = parseExpiryWallTime('2028-02-29T19:07:59', 'Asia/Tokyo')
  const expected = {
    quarter:'2028-05-29', half_year:'2028-08-29', year:'2029-02-28',
    two_years:'2030-02-28', three_years:'2031-02-28', four_years:'2032-02-29', five_years:'2033-02-28'
  }
  for (const [preset,date] of Object.entries(expected)) {
    assert.deepEqual(manualRenewalPreset(original,preset), {date,clock:'19:07:59',zone:'Asia/Tokyo',choice:'earlier'})
  }
  assert.equal(manualRenewalPreset({expire_date:'2027-01-31'},'quarter').date,'2027-04-30')
})

test('manual renewal archives and restores only public reminders for the linked occurrence', async t => {
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database('DB'), base='https://local.invalid';
  const env={DB,API_SECRET:'renewal-date-notice-fixture'},ctx={waitUntil(){}};
  const realFetch=globalThis.fetch;
  t.mock.method(globalThis,'fetch',(input,...rest)=>{
    const hostname=new URL(typeof input==='string'?input: input?.url || input).hostname;
    return ['api.github.com','github.com','raw.githubusercontent.com'].includes(hostname)
      ? Promise.resolve(new Response('{}',{status:503})) : realFetch(input,...rest);
  });
  const initial=Date.parse('2026-12-17T20:00:00Z');
  let now=initial;
  t.mock.method(Date,'now',()=>now);
  await (await import('../src/database/schema.js?renewal-date-notice-fixture')).initDatabase(DB);
  await worker.fetch(new Request(base+'/api/config'),env,ctx);
  const delivery={channels:[],routes:{},publicAlerts:{expiry:'a'.repeat(32)}};
  await saveSiteOptions(DB,{password:'fixture-hash',jwt_secret:'z'.repeat(36),is_public:'true',show_expire:'true',
    public_notice_enabled:'true',public_notice_guest_enabled:'true',public_notice_guest_shared:'true',
    expire_reminder:'3',billing_notice_days:'3',expire_notification_timezone:'UTC',notification_delivery:delivery});
  const auth='Bearer '+await generateToken(env,await loadSiteSettings(DB));
  const admin=(action,data={})=>worker.fetch(new Request(base+'/admin/api',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:auth},body:JSON.stringify({action,...data})
  }),env,ctx);
  const config=async signed=>{
    const response=await worker.fetch(new Request(base+'/api/config',{headers:signed?{Authorization:auth}:{}}),env,ctx);
    assert.equal(response.status,200);
    return (await response.json()).features;
  };
  const state=async action=>{
    const response=await admin('list_public_notices',{ledger:true,archive:action==='archive'});
    assert.equal(response.status,200,await response.clone().text());
    return (await response.json()).items;
  };
  const a='70000000-0000-4000-8000-000000000001', neighbor='70000000-0000-4000-8000-000000000002';
  const date='2026-12-18', later='2026-12-18T13:00:00', laterMs=Date.parse(later+'Z');
  const tzNode='70000000-0000-4000-8000-000000000003';
  for(const [i,id] of [a,neighbor,tzNode].entries()) {
    await DB.prepare(`INSERT INTO servers(id,name,is_hidden,history_partition_id,expire_date,auto_renewal)
      VALUES(?,?,'0',?,?,'0')`).bind(id,'Node '+i,i+1,date).run();
  }
  clearServersListCache();
  await collectDateNotices(DB,await loadSiteSettings(DB),now);
  const expiry='expiry:'+a+':'+date,bill='billing:'+a+':'+date;
  const old={expire_date:date,expire_at_ms:null,expire_timezone:null,renewal_schedule:null};
  const renew=(id=a)=>admin('record_manual_renewal',{id,expected_expiry:old,expire_at_local:later,expire_timezone:'UTC'});
  const undo=renewal_id=>admin('undo_manual_renewal',{id:a,renewal_id});
  const idFrom=async response=>{
    assert.equal(response.status,200,await response.clone().text());
    return (await response.json()).server.manual_renewal.id;
  };
  const setState=(id, change, archive=false)=>admin('set_public_notice_state',{ledger:true,archive,id,...change});
  assert.equal((await setState(expiry,{read:true})).status,200);
  assert.equal((await setState(expiry,{pinned:true})).status,200);
  assert.ok((await config(true)).fable_public_notices.items.some(e=>e.id===expiry));
  const action=await idFrom(await renew());
  const alreadyChanged=await renew();
  assert.equal(alreadyChanged.status,400);
  const signed=await config(true),guest=await config(false);
  assert.ok(!signed.fable_public_notices.items.some(e=>e.id===expiry));
  assert.ok(!guest.fable_public_notices.items.some(e=>e.id===expiry));
  assert.ok(signed.fable_notice_events.events.every(e=>![expiry,bill].includes(e.id)));
  assert.ok(signed.fable_notice_events.events.some(e=>e.kind==='renewal_manual'));
  assert.ok(guest.fable_notice_events.events.every(e=>e.kind!=='renewal_manual'));
  assert.ok(guest.fable_notice_events.events.some(e=>e.id==='expiry:'+neighbor+':'+date));

  const archived=await state('archive'); // This real admin action also collects the current occurrence.
  assert.ok(archived.some(e=>e.id===bill && e.archived && !e.expire_at_ms));
  assert.ok(archived.some(e=>e.id===expiry && e.archived && e.read && e.pinned && !e.expire_at_ms));
  let active=(await config(true)).fable_notice_events.events;
  const current=active.filter(e=>e.expire_at_ms===laterMs && ['expiry','billing'].includes(e.kind));
  assert.equal(current.length,2);
  assert.ok(current.every(e=>![expiry,bill].includes(e.id)));

  assert.equal((await undo(action)).status,200);
  assert.equal((await undo(action)).status,400);
  const restored=await config(true);
  assert.ok(restored.fable_public_notices.items.some(e=>e.id===expiry));
  assert.ok(restored.fable_notice_events.events.some(e=>e.id===expiry && e.read && e.pinned));
  assert.ok(restored.fable_notice_events.events.some(e=>e.id===bill));
  assert.ok(restored.fable_notice_events.events.every(e=>!current.some(b=>e.id===b.id)));
  assert.ok((await state('archive')).some(e=>e.id===current[0].id && e.expire_at_ms===laterMs));

  const second=await idFrom(await renew());
  active=(await config(true)).fable_notice_events.events;
  for (const item of current) assert.equal(active.filter(e=>e.id===item.id).length,1,'same destination is restored, not duplicated');

  // The original date is now today's date: only date-only billing still qualifies.
  now=Date.parse('2026-12-18T02:00:00Z');
  assert.equal((await undo(second)).status,200);
  active=(await config(true)).fable_notice_events.events;
  assert.ok(active.some(e=>e.id===bill));
  assert.ok(active.every(e=>e.id!==expiry));

  // Prove failed CAS/ledger linking rolls back all three writes in the real worker route.
  now=initial;
  const neighborExpiry='expiry:'+neighbor+':'+date;
  await DB.prepare(`CREATE TRIGGER fail_linking BEFORE UPDATE OF is_archived ON fable_notice_events
    WHEN old.id='${neighborExpiry}' BEGIN SELECT RAISE(ABORT,'fixture archive denied'); END`).run();
  assert.equal((await renew(neighbor)).status,500);
  const unchanged=await DB.prepare('SELECT expire_date,expire_at_ms,manual_renewal_record FROM servers WHERE id=?').bind(neighbor).first();
  assert.equal(unchanged.expire_date,date);
  assert.equal(unchanged.expire_at_ms,null);
  assert.equal(unchanged.manual_renewal_record,null);
  active=(await config(true)).fable_notice_events.events;
  assert.ok(active.some(e=>e.id===neighborExpiry));
  assert.ok(!active.some(e=>e.kind==='renewal_manual' && e.name==='Node 1'));

  await DB.prepare('DROP TRIGGER fail_linking').run();
  assert.equal((await setState(neighborExpiry,{hidden:true})).status,200);
  const hiddenSource=await idFrom(await renew(neighbor));
  let hiddenManagement=(await state('active')).find(e=>e.id===neighborExpiry);
  assert.ok(hiddenManagement?.hidden && !hiddenManagement.archived);
  assert.ok((await state('archive')).every(e=>e.id!==neighborExpiry));
  assert.equal((await admin('undo_manual_renewal',{id:neighbor,renewal_id:hiddenSource})).status,200);
  hiddenManagement=(await state('active')).find(e=>e.id===neighborExpiry);
  assert.ok(hiddenManagement?.hidden && !hiddenManagement.archived);
  const afterHiddenUndo=await config(true);
  assert.ok(afterHiddenUndo.fable_public_notices.items.every(e=>e.id!==neighborExpiry));
  assert.ok(afterHiddenUndo.fable_notice_events.events.every(e=>e.id!==neighborExpiry));

  // Explicit admin actions take precedence over the automatic link.
  const third=await idFrom(await renew());
  assert.equal((await setState(bill,{archived:true},true)).status,200);
  assert.equal((await setState(expiry,{deleted:true},true)).status,200);
  assert.equal((await undo(third)).status,200);
  await state('archive');
  const moderated=await config(true);
  assert.ok(moderated.fable_public_notices.items.every(e=>e.id!==expiry));
  assert.ok(moderated.fable_notice_events.events.every(e=>![expiry,bill].includes(e.id)));

  // The authoritative date can roll over while an isolate still has the old zone.
  const tzAction=await idFrom(await renew(tzNode));
  const staleSettings=await loadSiteSettings(DB);
  await DB.prepare(`UPDATE settings SET value=json_set(value,'$.expire_notification_timezone','Asia/Shanghai')
    WHERE key='site_options'`).run();
  assert.equal((await admin('undo_manual_renewal',{id:tzNode,renewal_id:tzAction})).status,200);
  await collectDateNotices(DB,staleSettings,now);
  const tzExpiry='expiry:'+tzNode+':'+date, tzBill='billing:'+tzNode+':'+date;
  assert.ok((await state('archive')).some(e=>e.id===tzExpiry));
  assert.ok((await config(true)).fable_notice_events.events.every(e=>e.id!==tzExpiry));
  await collectDateNotices(DB,{...staleSettings,expire_notification_timezone:'Asia/Shanghai'},now);
  const tzNotices=(await config(true)).fable_notice_events.events;
  assert.ok(tzNotices.every(e=>e.id!==tzExpiry));
  assert.ok(tzNotices.some(e=>e.id===tzBill));
});
