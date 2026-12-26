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
  let upstreamRequests = 0;
  let releaseUpstream;
  const delayedUpstream=new Promise(resolve=>{releaseUpstream=resolve;});
  t.after(()=>releaseUpstream());
  t.mock.method(globalThis,'fetch',(input,...args) => {
    const u = new URL(typeof input === 'string' ? input : input.url || input);
    if (['github.com','api.github.com','raw.githubusercontent.com'].includes(u.hostname)) {
      upstreamRequests++;
      return delayedUpstream.then(()=>Response.json(u.hostname === 'raw.githubusercontent.com'
        ? {workers:'2.8.8beta3'} : {tag_name:'v1.1.5',draft:false,prerelease:false}));
    }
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
  const configRequest = (view,headers={}) =>
    worker.fetch(new Request(origin+'/api/config?view='+view,{headers}),env,ctx);
  const initial = await (await configRequest('admin',admin)).json();
  assert.equal(initial.authorization,true);
  assert.equal(initial.features,undefined);
  assert.equal(initial.plugins,undefined);
  assert.equal(initial.upstream_version_checks,undefined);
  assert.equal((await (await configRequest('admin')).json()).authorization,false);
  assert.equal((await configRequest('admin-version')).status,401);
  assert.equal(upstreamRequests,0);
  const coldFront=await configRequest('',admin);
  assert.equal(coldFront.status,200);
  const cold=await coldFront.json();
  assert.equal(cold.authorization,true);
  assert.equal(cold.last_workers_version,undefined);
  assert.equal(cold.last_agent_version,undefined);
  assert.equal(cold.upstream_version_checks,undefined);
  assert.equal(upstreamRequests,0,'authenticated frontend boot does not start an upstream lookup');

  const pending=configRequest('admin-version',admin);
  // Confirm the explicit version request started; the frontend must work
  // while it is unresolved, not merely when version data is already cached.
  try {
    const until=performance.now()+3000;
    while(upstreamRequests===0&&performance.now()<until) await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(upstreamRequests>0);
    const concurrent=await configRequest('',admin);
    assert.equal(concurrent.status,200);
    const front=await concurrent.json();
    assert.equal(front.features.monitor_latency,true);
    assert.equal(front.last_workers_version,undefined);
    assert.equal(front.last_agent_version,undefined);
  } finally { releaseUpstream(); }
  const versions = await (await pending).json();
  assert.equal(versions.last_agent_version,'v1.1.5');
  assert.equal(versions.upstream_version_checks.agent.status,'fresh');
  assert.equal(versions.features,undefined);
  const counted = upstreamRequests;
  assert.equal(counted,2);
  await configRequest('admin-version',admin);
  assert.equal(upstreamRequests,counted,'warm version check uses cache');
  const cachedFront=await (await configRequest('',admin)).json();
  assert.equal(cachedFront.last_workers_version,'2.8.8beta3');
  assert.equal(cachedFront.last_agent_version,'v1.1.5');
  assert.equal(cachedFront.upstream_version_checks.agent.status,'fresh');
  assert.equal(upstreamRequests,counted,'frontend can read confirmed cached versions without a fetch');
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
