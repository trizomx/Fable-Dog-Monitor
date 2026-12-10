import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { collectDateNotices, collectPreciseDateNotices, listNoticeEvents } from '../src/features/publicNotices/events.js';
import { ensureServerExpiryColumns } from '../src/database/updateDatabase.js';
import { checkExpiringServers } from '../src/services/notification.js';
import { clearServersListCache } from '../src/utils/cache.js';
import { parseExpiryWallTime, expiryWallTime, shiftExpiryDays, advanceExpiryMonths } from '../src/shared/expiry-schedule.js';

test('precise expiry validates local date/time, supports DST occurrence selection and uses calendar days', () => {
  assert.equal(parseExpiryWallTime('2026-02-30T10:12:08','Asia/Tokyo'),null);
  assert.equal(parseExpiryWallTime('2026-02-22T24:00:00','Asia/Tokyo'),null);
  assert.equal(parseExpiryWallTime('2026-03-08T02:30','America/New_York'),null);
  assert.equal(parseExpiryWallTime('2026-11-01T01:30','America/New_York'),null);
  assert.equal(parseExpiryWallTime('2026-11-01T01:30','Invalid/City'),null);
  const early = parseExpiryWallTime('2026-11-01T01:30','America/New_York','earlier');
  const late = parseExpiryWallTime('2026-11-01T01:30','America/New_York','later');
  assert.equal(late.expire_at_ms-early.expire_at_ms,3600000);
  const dst = parseExpiryWallTime('2026-03-09T01:12:05','America/New_York');
  assert.equal(dst.expire_at_ms-shiftExpiryDays(dst.expire_at_ms,dst.expire_timezone,-2),47*3600000);
  const shortMonth = parseExpiryWallTime('2028-01-31T19:07:59','Asia/Tokyo');
  assert.equal(expiryWallTime(advanceExpiryMonths(shortMonth.expire_at_ms,shortMonth.expire_timezone,1),'Asia/Tokyo'),'2028-02-29T19:07:59');
});

test('D1 upgrade leaves date-only values intact and precise settings round-trip through panel, reminders and backup', async t => {
  const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB','LEGACY']});
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const old = await mf.getD1Database('LEGACY');
  await old.prepare('CREATE TABLE servers (id TEXT PRIMARY KEY, expire_date TEXT)').run();
  await old.prepare("INSERT INTO servers VALUES ('old','2040-03-01')").run();
  await ensureServerExpiryColumns(old);
  assert.deepEqual(await old.prepare('SELECT * FROM servers').first(),{id:'old',expire_date:'2040-03-01',expire_at_ms:null,expire_timezone:null,renewal_schedule:null});

  const env = {DB,API_SECRET:'precision-fixture-only'};
  const url = 'https://local.invalid', ctx = {waitUntil(){}};
  const realFetch=globalThis.fetch;
  t.mock.method(globalThis,'fetch',(input,...rest) => {
    const u=new URL(typeof input==='string' ? input : input.url || input);
    return ['api.github.com','github.com','raw.githubusercontent.com'].includes(u.hostname)
      ? Promise.resolve(new Response('{}',{status:503})) : realFetch(input,...rest);
  });
  await worker.fetch(new Request(url+'/api/config'),env,ctx);
  await saveSiteOptions(DB,{is_public:'true',show_expire:'true',show_price:'true',public_notice_enabled:'true',
    expire_reminder:'7',billing_notice_days:'7',expire_notification_timezone:'UTC',password:'fixture-hash',
    jwt_secret:'z'.repeat(36), notification_delivery:{channels:[],routes:{},publicAlerts:{expiry:'a'.repeat(32)}}});
  const authorization = 'Bearer '+await generateToken(env,await loadSiteSettings(DB));
  const admin = async (action, data={}) => worker.fetch(new Request(url+'/admin/api',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:authorization},
    body:JSON.stringify({action,...data})}),env,ctx);
  const id='10000000-0000-4000-8000-000000000001';
  const legacyId='20000000-0000-4000-8000-000000000002';
  for(const [node,n,partition] of [[id,'Precise',1],[legacyId,'Date-only',2]]) {
    await DB.prepare('INSERT INTO servers(id,name,is_hidden,history_partition_id,expire_date) VALUES(?,?,?,?,?)')
      .bind(node,n,'0',partition,'2040-03-19').run();
  }
  clearServersListCache();
  const expiry = '2040-03-19T23:59:17';
  const edit = (data) => admin('edit',{id,name:'Precise',expire_date:'2040-03-19',is_hidden:'0',
    collect_interval:0,report_interval:60,wss_report_interval:2,reset_day:1,connection_mode:'http',ping_mode:'tcp',...data});
  const precise = {expire_mode:'precise',expire_at_local:expiry,expire_timezone:'Asia/Tokyo'};
  const ms = Date.parse(expiry+'+09:00');
  assert.equal((await edit({...precise,expire_timezone:'bad'})).status,400);
  const saved = await edit(precise); assert.equal(saved.status,200,await saved.text());
  const legacyEdit = await edit({}); assert.equal(legacyEdit.status,200,await legacyEdit.text());
  const select = () => DB.prepare('SELECT expire_date,expire_at_ms,expire_timezone FROM servers WHERE id=?').bind(id).first();
  assert.deepEqual(await select(),{expire_date:'2040-03-19',expire_at_ms:ms,expire_timezone:'Asia/Tokyo'});

  const due = ms-7*864e5, settings = await loadSiteSettings(DB);
  await collectDateNotices(DB,settings,due-1);
  const events = async () => (await listNoticeEvents(DB,'public')).events;
  assert.equal((await events()).filter(i=>i.name==='Precise').length,0);
  assert.equal((await events()).filter(i=>i.name==='Date-only').length,2);
  await collectPreciseDateNotices(DB,settings,due);
  await collectPreciseDateNotices(DB,settings,due+60000);
  const exact = (await events()).filter(i=>i.name==='Precise');
  assert.equal(exact.length,2);
  assert.ok(exact.every(i=>i.started_at===due && i.expire_at_ms===ms && i.expire_timezone==='Asia/Tokyo'));
  const legacy = (await (await worker.fetch(new Request(url+'/api/config'),env,ctx)).json()).features.fable_public_notices;
  assert.ok(legacy.items.every(i=>i.name!=='Precise'));

  const body = await (await admin('export_servers')).json();
  const savedNode = body.servers.find(s=>s.id===id);
  assert.equal(savedNode.expire_at_ms,ms);
  const copy='30000000-0000-4000-8000-000000000003';
  const restored = await admin('import_servers',{servers:[{...savedNode,id:copy}]});
  assert.equal(restored.status,200,await restored.text());
  assert.equal((await DB.prepare('SELECT expire_at_ms FROM servers WHERE id=?').bind(copy).first('expire_at_ms')),ms);

  await saveSiteOptions(DB,{show_expire:'false'});
  const pub = await (await worker.fetch(new Request(url+'/api/servers'),env,ctx)).json();
  assert.ok(pub.servers.every(s=>!Object.hasOwn(s,'expire_at_ms') && !Object.hasOwn(s,'expire_timezone')));
  assert.ok((await events()).every(i=>i.expire_at_ms===undefined));

  await DB.prepare("UPDATE servers SET auto_renewal='1' WHERE id=?").bind(id).run();
  clearServersListCache();
  await checkExpiringServers(DB,{now:ms});
  assert.deepEqual(await select(),{expire_date:'2040-04-19',expire_at_ms:Date.parse('2040-04-19T23:59:17+09:00'),expire_timezone:'Asia/Tokyo'});
  assert.equal((await edit({expire_mode:'date',expire_date:'2040-04-19'})).status,200);
  assert.deepEqual(await select(),{expire_date:'2040-04-19',expire_at_ms:null,expire_timezone:null});
});
