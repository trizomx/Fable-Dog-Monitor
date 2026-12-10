import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { AUTH_COOKIE_NAME, generateToken } from '../src/middleware/auth.js';
import { clearSiteSettingsCache, loadSiteSettings } from '../src/utils/settings.js';
import { publicNoticeFeature } from '../src/features/publicNotices/feed.js';

test('expiry notices come only from opt-in alert rules, keep their state, and respect billing visibility', async t => {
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
  const settings = { is_public:'true', show_expire:'true', show_price:'true', public_notice_enabled:'true', public_notice_days:'30', notification_timezone:'UTC', expire_notification_timezone:'UTC',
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
  const rows = [
    ['today','0',0,'1.00','¥','month','0'], ['tomorrow','0',1,'39.50','$','quarter','0'],
    ['boundary','0',7,'0','¥','month','0'], ['too-late','0',8,'','¥','unknown','0'],
    ['expired','0',-1,'','¥','month','0'], ['private-node','1',2,'777.77','HK$','year','0'],
    ['auto-renews','0',3,'20.00','¥','month','1'], ['free-sentinel','0',5,'-1','€','annuaL','0'],
    ['unknown-price','0',6,'unknown','HK$','half_year','0'], ['invalid','0',6,'-3','unknown','unknown','0']
  ];
  for (const [id,hidden,day,price,currency,cycle,auto] of rows) await DB.prepare(
    'INSERT INTO servers (id,name,is_hidden,expire_date,note,price,currency,billing_cycle,auto_renewal) VALUES (?,?,?,?,?,?,?,?,?)'
  ).bind(id,id,hidden,date(day),'internal note',price,currency,cycle,auto).run();
  const rule = (value, showPublicNotice) => action('save_notification_card', {
    kind:'category', category:'expiry', ids:[], value, hour:'9', timezone:'UTC', showPublicNotice
  });
  const noItems = {version:1,items:[]};
  // A previously enabled bell and 30-day window are not interpreted as rule publication.
  assert.deepEqual(await cap(),noItems);
  assert.equal((await action('list_public_notices',{},false)).status,401);
  assert.equal((await change('expiry:today:'+date(0),{hidden:true},false)).status,401);
  assert.deepEqual(await list(),[]);
  assert.equal((await save({public_notice_enabled:'false'},false)).status,401);
  assert.equal((await save({public_notice_enabled:'false'})).status,200);
  assert.equal(await cap(),undefined);
  assert.equal((await save({public_notice_enabled:'true',public_notice_days:'30'})).status,200);
  assert.deepEqual(await cap(),noItems);
  assert.equal((await rule('7',false)).status,200);
  assert.deepEqual(await cap(),noItems);
  assert.equal((await rule('7',true)).status,200);
  const initial = await cap();
  assert.equal(initial.version,1);
  assert.deepEqual(initial.items,[
    {id:'expiry:tomorrow:'+date(1),name:'tomorrow',expires_on:date(1),price:39.5,currency:'$',billing_cycle:'quarter'},
    {id:'expiry:free-sentinel:'+date(5),name:'free-sentinel',expires_on:date(5),price:0,currency:'€',billing_cycle:'year'},
    {id:'expiry:invalid:'+date(6),name:'invalid',expires_on:date(6)},
    {id:'expiry:unknown-price:'+date(6),name:'unknown-price',expires_on:date(6),billing_cycle:'half_year'},
    {id:'expiry:boundary:'+date(7),name:'boundary',expires_on:date(7),price:0,currency:'¥',billing_cycle:'month'}
  ]);
  const tomorrow = initial.items[0].id;
  const hiddenBilling = initial.items.map(({price,currency,billing_cycle,...item}) => item);
  const oldPublishedSettings = await loadSiteSettings(DB);
  assert.equal((await save({show_price:'false'})).status,200);
  assert.deepEqual((await cap()).items,hiddenBilling);
  assert.deepEqual(await list(),hiddenBilling.map(item=>({...item,read:false,hidden:false})));
  assert.deepEqual((await publicNoticeFeature(DB,oldPublishedSettings,true)).fable_public_notices.items,hiddenBilling,
    'cached show_price enabled must not disclose billing after it is disabled');
  assert.equal((await save({show_price:'true'})).status,200);
  const concurrent = await Promise.all([change(tomorrow,{read:true}),change(tomorrow,{hidden:true})]);
  assert.deepEqual(concurrent.map(r=>r.status),[200,200]);
  assert.deepEqual((await list()).find(x=>x.id===tomorrow),{...initial.items[0],read:true,hidden:true});
  assert.deepEqual((await cap()).items,initial.items.slice(1));
  assert.deepEqual((await cap({Authorization:'Bearer '+token})).items, initial.items.slice(1).map(x=>({...x,read:false})));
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
  assert.equal((await rule('2',true)).status,200);
  assert.equal((await cap()).items.length,1);
  assert.deepEqual((await publicNoticeFeature(DB,oldPublishedSettings,true)).fable_public_notices,noItems,
    'cached longer window must not publish more after the window is shortened');
  const todayExpiry = 'expiry:today:'+date(0);
  const nextExpiry = 'expiry:tomorrow:'+date(2);
  assert.equal((await change(todayExpiry,{hidden:true})).status,400);
  assert.equal((await change(nextExpiry,{read:true})).status,200);
  assert.equal((await rule('2',false)).status,200);
  assert.deepEqual(await cap(),noItems);
  assert.equal((await change(nextExpiry,{read:false})).status,400);
  assert.deepEqual((await publicNoticeFeature(DB,oldPublishedSettings,true)).fable_public_notices,noItems,
    'cached opt-in must not disclose rows after revocation');
  assert.equal((await rule('0',true)).status,200);
  assert.deepEqual(await cap(),noItems);
  assert.equal((await rule('2',true)).status,200);
  assert.equal((await list())[0].read,true,'disable and re-enable preserve the item state');
  assert.equal((await save({show_expire:'false'})).status,200);
  assert.deepEqual(await cap(),{version:1,items:[]});
  assert.equal((await save({is_public:'false'})).status,200);
  assert.equal(await cap(),undefined);
  assert.equal((await save({is_public:'true',show_expire:'true',turnstile_enabled:'true',turnstile_site_key:'test',turnstile_secret_key:'test'})).status,200);
  assert.equal(await cap(),undefined);
  assert.equal((await save({turnstile_enabled:'false',public_notice_enabled:'false'})).status,200);
  assert.equal(await cap(),undefined);
  const persisted = await loadSiteSettings(DB);
  assert.equal(persisted.expire_reminder,'2');
  assert.equal(persisted.expire_notification_time,'9');
  assert.equal(persisted.expire_notification_timezone,'UTC');
  assert.equal(Object.hasOwn(persisted,'public_notice_days'),false);
  assert.equal(persisted.tg_bot_token,'secret-only-in-admin');
});

test('disabled or inaccessible features do not read D1, and legacy/ledger feeds fail closed on errors', async () => {
  let reads=0;
  const db={ prepare(){reads++;throw Error('unavailable')} };
  assert.deepEqual(await publicNoticeFeature(db,{},true),{});
  assert.deepEqual(await publicNoticeFeature(db,{public_notice_enabled:'true'},false),{});
  assert.equal(reads,0);
  const empty = {fable_public_notices:{version:1,items:[]},fable_notice_events:{version:1,events:[],more:false,unread:0}};
  assert.deepEqual(await publicNoticeFeature(db,{public_notice_enabled:'true',show_expire:'false'},true),empty);
  const legacy = {public_notice_enabled:'true', show_expire:'true', public_notice_days:'7', expire_reminder:'7'};
  assert.deepEqual(await publicNoticeFeature(db,legacy,true),empty);
  const optedIn = {...legacy, notification_delivery:{publicAlerts:{expiry:'a'.repeat(32)}}};
  assert.deepEqual(await publicNoticeFeature(db,{...optedIn,expire_reminder:'0'},true),empty);
  assert.equal(reads,3);
  assert.deepEqual(await publicNoticeFeature(db,optedIn,true),{});
  assert.equal(reads,4);
});
