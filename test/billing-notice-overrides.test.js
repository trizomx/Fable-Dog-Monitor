import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { collectDateNotices } from '../src/features/publicNotices/events.js';

test('node-specific bill reminder lead times override the default, including off and inheritance', async t => {
  const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = {DB,API_SECRET:'override-fixture-only'};
  const url = 'https://local.invalid';
  const ctx = {waitUntil(){}};
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis,'fetch',(input,...args) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input);
    return /(^|\.)(github\.com|githubusercontent\.com)$/.test(url.hostname)
      ? Promise.resolve(new Response('{}',{status:503})) : realFetch(input,...args);
  });
  await worker.fetch(new Request(url+'/api/config'),env,ctx);
  await saveSiteOptions(DB,{is_public:'true',show_expire:'true',public_notice_enabled:'true',expire_notification_timezone:'UTC',
    password:'fixture-hash',jwt_secret:'z'.repeat(36)});
  const settings = await loadSiteSettings(DB);
  const authorization = 'Bearer '+await generateToken(env,settings);
  const save = (value,overrides) => worker.fetch(new Request(url+'/admin/api',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:authorization},body:JSON.stringify({action:'save_notification_card',kind:'billing-rule',value,overrides})}),env,ctx);
  const now = Date.now(), DAY = 86400000, expiry = new Date(now+8*DAY).toISOString().slice(0,10);
  for (const [i,id] of ['early','late','inherit','off','private','override-only'].entries()) {
    await DB.prepare('INSERT INTO servers(id,name,is_hidden,history_partition_id,expire_date) VALUES(?,?,?,?,?)')
      .bind(id,id,id==='private'?'1':'0',i+1,expiry).run();
  }
  const rule = {early:10,late:2,off:0,private:15,'override-only':1};
  assert.equal((await save(7,{early:366})).status,400);
  assert.equal((await save(7,{early:'10'})).status,400);
  assert.equal((await save(7,rule)).status,200);
  const events = async () => (await DB.prepare("SELECT server_id FROM fable_notice_events WHERE kind='billing' ORDER BY server_id").all()).results.map(r=>r.server_id);
  assert.deepEqual(await events(),['early']);
  const sweep = async days => collectDateNotices(DB,await loadSiteSettings(DB),now+days*DAY);
  await sweep(1); await sweep(1);
  assert.deepEqual(await events(),['early','inherit']);
  assert.equal((await save(7)).status,200);
  assert.deepEqual((await loadSiteSettings(DB)).billing_notice_overrides,rule,'older admin clients do not erase overrides');
  await sweep(6);
  assert.deepEqual(await events(),['early','inherit','late']);
  assert.equal((await save(0,{...rule,'override-only':1})).status,200);
  await sweep(7);
  assert.deepEqual(await events(),['early','inherit','late','override-only']);
  assert.equal((await save(0,{})).status,200);
  assert.deepEqual((await loadSiteSettings(DB)).billing_notice_overrides,{});
  assert.equal((await events()).length,4,'editing rules does not withdraw past notifications');
});
