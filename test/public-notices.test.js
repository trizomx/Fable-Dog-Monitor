import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { AUTH_COOKIE_NAME, generateToken } from '../src/middleware/auth.js';
import { clearSiteSettingsCache, loadSiteSettings } from '../src/utils/settings.js';
import { publicNoticeFeature } from '../src/features/publicNotices/feed.js';
import { validNoticeDays } from '../src/features/publicNotices/store.js';

test('public notices opt in, respect visibility, survive reload and do not modify alert channels', async t => {
  const mf = new Miniflare({ modules: true, script: 'export default {fetch(){return new Response()}}', d1Databases: ['DB'] });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = { DB, API_SECRET: 'synthetic-testing-only' };
  const ctx = { waitUntil() {} };
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, ...args) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input);
    if (['github.com','api.github.com','raw.githubusercontent.com'].includes(url.hostname)) {
      return Promise.resolve(new Response('{}', {status:503}));
    }
    return originalFetch(input, ...args);
  });
  const get = (headers) => worker.fetch(new Request('https://local.invalid/api/config', { headers }), env, ctx);
  clearSiteSettingsCache();
  await get(); // Initialize a real blank schema, including all other dashboard plugins.
  const settings = { is_public:'true', show_expire:'true', notification_timezone:'UTC', expire_notification_timezone:'UTC',
    app_password:'test-app-only-password', password:'fixture-hash', jwt_secret:'a'.repeat(32), tg_bot_token:'secret-only-in-admin', expire_reminder:'15' };
  await DB.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('site_options',?)").bind(JSON.stringify(settings)).run();
  clearSiteSettingsCache();
  const token = await generateToken(env, await loadSiteSettings(DB));
  const save = (settings, auth = true) => worker.fetch(new Request('https://local.invalid/admin/api', {
    method:'POST', headers:{ 'Content-Type':'application/json', ...(auth ? {Authorization:'Bearer ' + token}: {}) },
    body:JSON.stringify({action:'save_settings',settings})
  }),env,ctx);
  const cap = async (headers) => {
    const res = await get(headers);
    assert.equal(res.status,200);assert.match(res.headers.get('Cache-Control'),/no-store/);
    const json = await res.text();
    assert.doesNotMatch(json,/secret-only-in-admin|private-node|internal note/);
    return JSON.parse(json).features.fable_public_notices;
  };
  const action = (action, data = {}, auth = true) => worker.fetch(new Request('https://local.invalid/admin/api', {
    method:'POST', headers:{ 'Content-Type':'application/json', ...(auth ? {Authorization:'Bearer ' + token}: {}) },
    body:JSON.stringify({action, ...data})
  }),env,ctx);
  const list = () => action('list_public_notices').then(r => r.json()).then(r => r.items);
  const change = (id, flags, auth = true) => action('set_public_notice_state', {id, ...flags}, auth);
  const date = offset => new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
  const rows = [['today','0',0],['tomorrow','0',1],['boundary','0',7],['too-late','0',8],['expired','0',-1],['private-node','1',2]];
  for (const [id,hidden,day] of rows) await DB.prepare('INSERT INTO servers (id,name,is_hidden,expire_date,note) VALUES (?,?,?,?,?)').bind(
    id,id,hidden,date(day),'internal note').run();
  assert.equal(await cap(),undefined);
  assert.equal((await action('list_public_notices',{},false)).status,401);
  assert.equal((await change('expiry:today:'+date(0),{hidden:true},false)).status,401);
  assert.deepEqual((await list()).map(x=>[x.name,x.read,x.hidden]),[['today',false,false],['tomorrow',false,false],['boundary',false,false]]);
  assert.equal((await save({public_notice_enabled:'true'},false)).status,401);
  assert.equal((await save({public_notice_enabled:'true',public_notice_days:0})).status,400);
  assert.equal(await cap(),undefined);
  assert.equal((await save({public_notice_enabled:'true',public_notice_days:'7'})).status,200);
  clearSiteSettingsCache();
  const initial = await cap();
  assert.equal(initial.version,1);
  assert.deepEqual(initial.items.map(x=>x.name),['today','tomorrow','boundary']);
  assert.deepEqual(initial.items[0],{id:'expiry:today:'+date(0),name:'today',expires_on:date(0)});
  const tomorrow = initial.items[1].id;
  const concurrent = await Promise.all([change(tomorrow,{read:true}),change(tomorrow,{hidden:true})]);
  assert.deepEqual(concurrent.map(r=>r.status),[200,200]);
  assert.deepEqual((await list()).find(x=>x.id===tomorrow),{...initial.items[1],read:true,hidden:true});
  assert.deepEqual((await cap()).items,[initial.items[0],initial.items[2]]);
  assert.deepEqual((await cap({Authorization:'Bearer '+token})).items, [initial.items[0],initial.items[2]].map(x=>({...x,read:false})));
  assert.equal((await change(tomorrow,{hidden:false})).status,200);
  assert.deepEqual((await cap()).items,initial.items);
  const signedIn = await cap({Authorization:'Bearer '+token});
  assert.deepEqual(signedIn.items, initial.items.map(x=>({...x,read:x.id===tomorrow})));
  assert.deepEqual(await cap({Cookie:AUTH_COOKIE_NAME+'='+token}),signedIn);
  assert.deepEqual(await cap({'X-App-Password':'test-app-only-password'}),initial);
  assert.deepEqual(await cap({Authorization:'Bearer invalid'}),initial);
  assert.equal((await list()).find(x=>x.id===tomorrow).read,true);
  assert.equal((await change(tomorrow,{read:false})).status,200);
  assert.equal((await list()).find(x=>x.id===tomorrow).read,false);
  assert.equal((await change('expiry:private-node:'+date(2),{hidden:true})).status,400);
  assert.equal((await change(tomorrow,{read:'true'})).status,400);
  assert.equal((await change(tomorrow,{read:true,hidden:true})).status,400);
  assert.equal((await change(tomorrow,{hidden:true})).status,200);
  await DB.prepare("UPDATE servers SET expire_date = ? WHERE id = 'tomorrow'").bind(date(2)).run();
  assert.equal((await list()).find(x=>x.name==='tomorrow').hidden,false);
  assert.equal((await cap()).items.find(x=>x.name==='tomorrow').id,'expiry:tomorrow:'+date(2));
  assert.equal((await change(tomorrow,{hidden:false})).status,400);
  assert.equal((await save({public_notice_days:'2'})).status,200);
  assert.equal((await cap()).items.length,2);
  assert.equal((await save({show_expire:'false'})).status,200);
  assert.deepEqual(await cap(),{version:1,items:[]});
  assert.equal((await save({is_public:'false'})).status,200);
  assert.equal(await cap(),undefined);
  assert.equal((await save({is_public:'true',show_expire:'true',turnstile_enabled:'true',turnstile_site_key:'test',turnstile_secret_key:'test'})).status,200);
  assert.equal(await cap(),undefined);
  assert.equal((await save({turnstile_enabled:'false',public_notice_enabled:'false'})).status,200);
  assert.equal(await cap(),undefined);
  const persisted = await loadSiteSettings(DB);
  assert.equal(persisted.expire_reminder,'15');
  assert.equal(persisted.tg_bot_token,'secret-only-in-admin');
});

test('disabled and unauthorized paths never query; malformed ranges or a DB error cannot expand the public feed', async () => {
  let reads=0;
  const db={ prepare(){reads++;throw Error('unavailable')} };
  assert.deepEqual(await publicNoticeFeature(db,{},true),{});
  assert.deepEqual(await publicNoticeFeature(db,{public_notice_enabled:'true'},false),{});
  assert.deepEqual(await publicNoticeFeature(db,{public_notice_enabled:'true',show_expire:'false'},true),{fable_public_notices:{version:1,items:[]}});
  assert.equal(reads,0);
  assert.deepEqual(await publicNoticeFeature(db,{public_notice_enabled:'true',show_expire:'true'},true),{});
  assert.equal(reads,1);
  for(const bad of [0,'',NaN,31,'7.5','7x',-1])assert.equal(validNoticeDays(bad),false);
  for(const good of [1,'7',30])assert.equal(validNoticeDays(good),true);
});
