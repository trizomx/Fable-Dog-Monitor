import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { ensureEventLog } from '../src/features/publicNotices/events.js';
import { publicNoticeFeature } from '../src/features/publicNotices/feed.js';

test('guest display options are independent and only a logged-in public detail can mark a notice read', async t => {
  const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = {DB,API_SECRET:'guest-test-only'};
  const origin = 'https://local.invalid';
  const ctx = {waitUntil(){}};
  const fetch = globalThis.fetch;
  t.mock.method(globalThis,'fetch',(input,...args) => {
    const u = new URL(typeof input === 'string' ? input : input.url || input);
    if (['github.com','api.github.com','raw.githubusercontent.com'].includes(u.hostname)) return Promise.resolve(new Response('{}',{status:503}));
    return fetch(input,...args);
  });
  const config = async headers => (await (await worker.fetch(new Request(origin+'/api/config',{headers}),env,ctx)).json()).features;
  await config({});
  await saveSiteOptions(DB,{is_public:'true',show_expire:'true',public_notice_enabled:'true',
    password:'fixture-hash',jwt_secret:'z'.repeat(36),notification_delivery:{channels:[],routes:{}}});
  const before = await loadSiteSettings(DB);
  const admin = {Authorization:'Bearer '+await generateToken(env,before)};
  const action = (data,headers = admin, type = 'application/json') =>
    worker.fetch(new Request(origin+'/admin/api',{method:'POST',headers:{'Content-Type':type,...headers},body:JSON.stringify(data)}),env,ctx);
  const settings = values => action({action:'save_settings',settings:values});
  const mark = (id,headers,type) => action({action:'read_public_notice',id},headers,type);
  await ensureEventLog(DB);
  await DB.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id) VALUES('pub','Visible','0',1),('private','Private','1',2)").run();
  await DB.prepare(`INSERT INTO fable_notice_events(id,server_id,kind,phase,occurred_at,is_hidden)
    VALUES ('notice1','pub','offline','notice',100,0),('notice2','pub','offline','recovery',120,0),
           ('hidden','pub','offline','notice',130,1),('private','private','offline','notice',150,0)`).run();
  const ledger = async headers => (await config(headers)).fable_notice_events;
  assert.deepEqual(await ledger({}),await ledger(admin));
  assert.equal((await ledger({})).unread,2);
  assert.equal((await ledger({})).guest_details,undefined);
  assert.equal((await settings({public_notice_guest_details:'true'})).status,200);
  const withDetails = await ledger({});
  assert.equal(withDetails.guest_details,true);
  assert.deepEqual(withDetails.events.map(n=>n.id),['notice2','notice1']);
  assert.equal((await ledger(admin)).guest_details,undefined);
  assert.equal((await mark('notice1',{})).status,401);
  assert.equal((await ledger(admin)).unread,2);
  const optOut = await settings({public_notice_guest_enabled:'false'});
  assert.equal(optOut.status,200,await optOut.text());
  assert.deepEqual(await publicNoticeFeature(DB,before,true,false),{},'stale policy cannot leak older guest content');
  const none = await config({});
  assert.equal(none.fable_notice_events,undefined);
  assert.equal(none.fable_public_notices,undefined);
  assert.equal((await ledger(admin)).unread,2);
  assert.equal((await settings({public_notice_guest_enabled:'true',public_notice_guest_shared:'false'})).status,200);
  const guest = await ledger({});
  assert.equal(guest.mode,'guest-dot');
  assert.equal(guest.guest_details,true);
  assert.ok(guest.events.every(e=>!Object.hasOwn(e,'read')));
  assert.equal(guest.unread,undefined);
  assert.equal((await ledger(admin)).unread,2);
  assert.equal((await mark('notice1',{})).status,401);
  assert.equal((await mark('notice1',admin,'text/plain')).status,400);
  assert.equal((await mark('private')).status,400);
  assert.equal((await mark('hidden')).status,400);
  for (let i=0;i<2;i++) {
    const saved = await mark('notice1');
    assert.equal(saved.status,200);
    assert.deepEqual(await saved.json(),{success:true,unread:1});
  }
  assert.equal((await ledger(admin)).events.find(n=>n.id==='notice1').read,true);
  assert.deepEqual(await ledger({}),guest,'a visitor has no access to the administrator read state in dot mode');
  const beforeDisable = await loadSiteSettings(DB);
  assert.equal((await settings({public_notice_guest_details:'false'})).status,200);
  assert.equal((await publicNoticeFeature(DB,beforeDisable,true,false)).fable_notice_events.guest_details,undefined);
  assert.equal((await ledger({})).mode,'guest-dot');
  assert.equal((await settings({public_notice_guest_shared:'true'})).status,200);
  assert.deepEqual(await ledger({}),await ledger(admin));
  assert.equal((await ledger({})).unread,1);
});
