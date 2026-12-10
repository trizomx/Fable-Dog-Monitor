import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { canViewCloudflareUsage, checkCloudflareUsage, readCloudflareUsage } from '../src/features/cloudflareUsage/store.js';
import { listNoticeEvents, readVisibleNoticeEvent } from '../src/features/publicNotices/events.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { generateToken } from '../src/middleware/auth.js';
import { CLOUDFLARE_USAGE_FREE_LIMITS, formatCloudflareQueryTime, newCloudflareUsageRule, normalizeCloudflareUsageRule, parseCloudflareUsageDisplayTimezone } from '../src/shared/cloudflare-usage.js';

const today = new Date().toISOString().slice(0, 10);
const now = Date.parse(today + 'T09:00:00Z');
const nextDay = Date.parse(today + 'T00:00:00Z') + 86_400_000;
const tomorrow = new Date(nextDay).toISOString().slice(0, 10);
const usage = {rowsRead:4_350_000,rowsWritten:90_000,workersRequests:20_000,durableObjectsRequests:80_000,durableObjectsDuration:1200};
const authSettings = {
  cloudflare_account_id:'fixture-account-only',cloudflare_token:'fixture-token-only',
  is_public:'true',public_notice_enabled:'true',public_notice_guest_enabled:'true',
  cloudflare_usage_front_enabled:'true',cloudflare_usage_guest_enabled:'false',
  jwt_secret:'abcdefgh1234567890abcdefgh123456',password:'fixture-hash'
};
const configured = {
  percent:80, metrics:['d1Read','d1Write','doRequests'], publicNotice:true, limits:{...CLOUDFLARE_USAGE_FREE_LIMITS}
};
const request = (path, init) => new Request('https://monitor.example'+path,init);

test('Cloudflare rule validation accepts explicit limits, rejects malformed metrics, and guests are opt-in', () => {
  assert.equal(normalizeCloudflareUsageRule(configured).percent,80);
  const freshRule = newCloudflareUsageRule();
  assert.equal(normalizeCloudflareUsageRule(freshRule).publicNotice,true);
  assert.equal(normalizeCloudflareUsageRule({...freshRule,publicNotice:false}).publicNotice,false);
  freshRule.limits.d1Read = 5;
  assert.equal(newCloudflareUsageRule().limits.d1Read,5_000_000);

  assert.equal(normalizeCloudflareUsageRule({...configured,metrics:['not-real']}),null);
  assert.equal(normalizeCloudflareUsageRule({...configured,limits:{d1Read:0}}),null);
  assert.equal(canViewCloudflareUsage(authSettings,false),false);
  assert.equal(canViewCloudflareUsage(authSettings,true),true);
  assert.equal(canViewCloudflareUsage({...authSettings,cloudflare_usage_guest_enabled:'true',is_public:'false'},false),false);
});

test('scheduled usage claims one poll per slot, groups threshold alerts, and safely gates usage details', async t => {
  const mf = new Miniflare({ modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(()=>mf.dispose());
  const DB = await mf.getD1Database('DB'), env = {DB,API_SECRET:'fixture'};
  const ctx = {waitUntil(){}};
  const fetchNative = globalThis.fetch;
  let liveQueries=0;
  t.mock.method(globalThis,'fetch',(input,...args)=>{
    const u=new URL(typeof input==='string'?input:input.url||input);
    if (u.hostname === 'api.cloudflare.com') {
      liveQueries++;
      const {variables} = JSON.parse(args[0].body);
      return Promise.resolve(Response.json({data:{viewer:{accounts:[{d1AnalyticsAdaptiveGroups:[
        {sum:{rowsRead:variables.start === today ? 4_500_000 : 123,rowsWritten:44}}
      ]}]}}}));
    }
    return ['github.com','api.github.com','raw.githubusercontent.com'].includes(u.hostname) ? Promise.resolve(new Response('{}',{status:503})) : fetchNative(input,...args);
  });
  await worker.fetch(request('/api/config'),env,ctx);
  const post = async (payload, auth) => worker.fetch(request('/admin/api', {method:'POST',
    headers:{'content-type':'application/json',...(auth ? {authorization:'Bearer '+auth} : {})},body:JSON.stringify(payload)}),env,ctx);
  await saveSiteOptions(DB,{...authSettings, notification_delivery:{
    channels:[{id:'test',name:'Private destination',type:'webhook',notification_webhook_url:'https://fixture.invalid'}], routes:{}
  }});
  const jwt=await generateToken(env,await loadSiteSettings(DB));
  const saved=await post({action:'save_notification_card',kind:'cloudflare-usage-rule',rule:configured,ids:['test']},jwt);
  assert.equal(saved.status,200,await saved.clone().text());
  let queries=0;
  const sent=[];
  let next=usage;
  const deps={
    fetchUsage:async (token,account,range)=>{
      queries++;
      assert.equal(token,authSettings.cloudflare_token);
      assert.equal(account,authSettings.cloudflare_account_id);
      assert.ok([today,tomorrow].includes(range.date));
      if (next === null) throw new Error('429 fixture');
      return next;
    },
    notify:async (_settings,message,context)=>sent.push({message,category:context.category})
  };
  const query = async (t) => checkCloudflareUsage(DB, await loadSiteSettings(DB),t,deps);
  const claims=await Promise.all([query(now),query(now+1000),query(now+2000)]);
  assert.equal(claims.filter(Boolean).length,1);
  assert.equal(queries,1);
  assert.equal(sent.length,1);
  assert.match(sent[0].message,/90%/);
  assert.equal(sent[0].category,'cloudflare');
  const visitor=async ()=>(await listNoticeEvents(DB,'visitor')).events.filter(x=>x.kind==='cloudflare');
  const events=await visitor();
  assert.deepEqual(events.map(x=>[x.name,x.metric,x.usage_percent]),[['Cloudflare','d1Write',90]]);
  assert.equal(await readVisibleNoticeEvent(DB,events[0].id),0);
  const guestForbidden=await worker.fetch(request('/api/cloudflare-usage'),env,ctx);
  assert.equal(guestForbidden.status,403);
  assert.equal(guestForbidden.headers.get('cache-control'),'private, no-store');
  const before=(await (await worker.fetch(request('/api/config'),env,ctx)).json()).features;
  assert.notEqual(before.fable_cloudflare_usage,true);
  assert.ok(['Asia/Shanghai','Asia/Chongqing'].includes(before.fable_cloudflare_timezone));
  const invalidZone = await post({action:'save_settings',settings:{cloudflare_usage_display_timezone:'Mars/Olympus'}},jwt);
  assert.equal(invalidZone.status,400);
  const zone = await post({action:'save_settings',settings:{cloudflare_usage_display_timezone:'America/Los_Angeles'}},jwt);
  assert.equal(zone.status,200,await zone.clone().text());
  const afterZone = (await (await worker.fetch(request('/api/config'),env,ctx)).json()).features;
  assert.equal(afterZone.fable_cloudflare_timezone,'America/Los_Angeles');
  assert.notEqual(afterZone.fable_cloudflare_usage,true,'changing time zone does not grant access to usage');

  const adminRead=await worker.fetch(request('/api/cloudflare-usage',{headers:{authorization:'Bearer '+jwt}}),env,ctx);
  assert.equal(adminRead.status,200,await adminRead.clone().text());
  assert.equal((await adminRead.json()).snapshot.usage.rowsRead,usage.rowsRead);
  assert.equal(queries,1,'opening usage does not query Cloudflare');
  await saveSiteOptions(DB,{cloudflare_usage_guest_enabled:'true'});
  const guest=await worker.fetch(request('/api/cloudflare-usage'),env,ctx);
  const body=await guest.text();
  assert.equal(guest.status,200);
  assert.doesNotMatch(body,/fixture-token|fixture-account/);
  assert.equal(JSON.parse(body).snapshot.utc_day,today);
  assert.equal((await (await worker.fetch(request('/api/config'),env,ctx)).json()).features.fable_cloudflare_usage,true);
  const guestAdminRead = await post({action:'d1_usage_cached'});
  assert.ok(guestAdminRead.status >= 400,'anonymous visitors cannot read saved admin results');
  const scheduledAdminRead = await post({action:'d1_usage_cached'},jwt);
  assert.equal(scheduledAdminRead.headers.get('cache-control'),'private, no-store');
  assert.equal((await scheduledAdminRead.json()).snapshot.usage.today.rowsRead,usage.rowsRead);
  assert.equal(liveQueries,0,'reading admin snapshot never calls Cloudflare');
  next={...usage,rowsRead:4_900_000};
  await query(now+900000);
  const updated=await visitor();
  assert.equal(updated.length,1);
  assert.equal(updated[0].usage_percent,98);
  assert.equal(updated[0].metric,'d1Read');
  assert.equal(updated[0].alert_threshold,80);
  assert.equal(updated[0].started_at,now+900000,'the time reflects the query that supplied the summary');
  assert.equal(updated[0].read,true,'updated percentage does not re-mark an announcement unread');
  assert.equal(sent.length,1);
  next=null;
  await assert.rejects(query(now+1800000),/429/);
  assert.equal(await query(now+1801000),false,'no rapid retry after a failed query');
  assert.equal((await readCloudflareUsage(DB,await loadSiteSettings(DB),now+1800000)).usage.rowsRead,4_900_000);
  next=usage;
  assert.equal(await readCloudflareUsage(DB,await loadSiteSettings(DB),nextDay),null,'does not return yesterday as today');
  await query(nextDay);
  assert.equal((await readCloudflareUsage(DB,await loadSiteSettings(DB),nextDay)).utc_day,tomorrow);
  assert.equal(sent.length,2);
  assert.equal((await visitor()).length,2,'one combined announcement per UTC day');
  const removed=await post({action:'save_notification_card',kind:'delete-alert-category',category:'cloudflare'},jwt);
  assert.equal(removed.status,200,await removed.clone().text());
  assert.equal((await visitor()).length,0,'disabling public CF alert removes it from visitor review');
  assert.equal((await listNoticeEvents(DB,'management')).events.filter(x=>x.kind==='cloudflare').length,2,'keeps the admin bulletin history');
  const manual = await post({action:'d1_usage',cloudflare_token:'fixture-manual-token'},jwt);
  assert.equal(manual.status,200,await manual.clone().text());
  assert.equal(liveQueries,2);
  const manualData = await manual.json();
  assert.equal(manualData.usage.today.rowsRead,4_500_000);
  assert.equal(manualData.usage.yesterday.rowsRead,123);
  const adminReopened = await post({action:'d1_usage_cached',cloudflare_token:'fixture-manual-token'},jwt);
  assert.equal((await adminReopened.json()).snapshot.usage.yesterday.rowsRead,123);
  assert.equal(liveQueries,2);
  const wrongCredentials = await post({action:'d1_usage_cached',cloudflare_token:'wrong'},jwt);
  assert.equal((await wrongCredentials.json()).snapshot,null);
  await saveSiteOptions(DB,{cloudflare_token:'fixture-token-rotated'});
  assert.equal(await readCloudflareUsage(DB,await loadSiteSettings(DB),nextDay),null);
});

test('admin Cloudflare query display uses UTC+8 without shifting the stored date', () => {
  assert.equal(formatCloudflareQueryTime(Date.UTC(2026,11,10,18,23,45),'en-GB'),'11/12/2026, 02:23:45 (UTC+8)');
  assert.equal(parseCloudflareUsageDisplayTimezone('UTC+8'),'Etc/GMT-8');
  assert.equal(parseCloudflareUsageDisplayTimezone('UTC+20'),null);
});
