import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import worker from '../src/index.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';
import { AUTH_COOKIE_NAME, generateToken } from '../src/middleware/auth.js';
import { HISTORY_PACKAGE, HISTORY_PACKAGE_URL } from '../src/plugins/advancedHistory/package.js';
import { parsePluginManifest } from '../src/plugins/store/manifest.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';

export async function assertHistoryPackageRoundTrip(db) {
  // Use exactly the download bytes, not a handwritten request in place of the delivered file.
  const raw = await readFile(new URL('../public' + HISTORY_PACKAGE_URL, import.meta.url), 'utf8');
  assert.equal(raw, JSON.stringify(HISTORY_PACKAGE, null, 2) + '\n');
  assert.deepEqual(parsePluginManifest(raw), HISTORY_PACKAGE);
  const id = 'fa5ffceb-6443-415d-81d6-52dcc0ad4b06';
  const now = Date.now(), day = 86_400_000;
  const env = { DB: db, API_SECRET: 'local-test-secret-never-deployed' };
  const app = { 'X-App-Password': 'package-test-local-only' };
  await saveSiteOptions(db, { is_public: 'true', app_password: app['X-App-Password'], turnstile_enabled: 'false' });
  const admin = { Cookie: AUTH_COOKIE_NAME + '=' + encodeURIComponent(await generateToken(env, await loadSiteSettings(db))) };
  await db.prepare('INSERT INTO servers (id,name,history_partition_id,timestamp) VALUES (?,?,?,?)')
    .bind(id, 'Package test node', 41, now - 31*day).run();
  for (const ts of [now-26*day, now-5*day, now-1_000]) {
    await db.prepare('INSERT INTO metrics_history (id,server_id,timestamp,cpu) VALUES (?,?,?,?)')
      .bind(buildHistoryId(41,ts), id, ts, 18).run();
  }
  const request = (path, init) => worker.fetch(new Request('https://local.invalid'+path, init), env, {});
  const action = (action, data={}, headers=admin) => request('/admin/api', {
    method:'POST', headers:{ ...headers, 'Content-Type':'application/json' }, body: JSON.stringify({ action, ...data })
  });
  const list = async () => (await (await action('get_plugins')).json()).plugins;
  const entry = async () => (await list()).filter(row => row.id === HISTORY_PACKAGE.id);
  const pub = async () => (await (await request('/api/config')).json()).plugins;
  const caps = async () => (await pub()).advanced_history;
  const install = (manifest=raw, headers=admin) => action('install_plugin', {manifest}, headers);
  const remove = (headers=admin) => action('remove_plugin', {id:HISTORY_PACKAGE.id}, headers);
  const toggle = (enabled, headers=admin) => action('set_advanced_history', {enabled}, headers);
  const online = headers => request('/api/server/online-history?id='+id+'&days=30', {headers});
  const metrics = headers => request('/api/history/all?id='+id+'&hours=720', {headers});
  const shortMetrics = () => request('/api/history/all?id='+id+'&hours=24');
  const otherSettings = async () => (await db.prepare('SELECT key,value FROM settings WHERE key != ? ORDER BY key')
    .bind('plugin:advanced_history:enabled').all()).results;
  const history = async () => (await db.prepare('SELECT id,timestamp,cpu FROM metrics_history WHERE server_id=? ORDER BY id').bind(id).all()).results;
  const before = await history(), other = await otherSettings(), notices = (await pub()).site_notices;
  const on={enabled:true,online_history_days:[1,7,30],metric_history_max_hours:720};
  const off={enabled:false,online_history_days:[],metric_history_max_hours:168};
  await db.prepare('DELETE FROM settings WHERE key=?').bind('plugin:advanced_history:enabled').run();
  assert.deepEqual(await caps(), on);
  assert.equal((await entry())[0].removable, true);
  assert.equal((await install()).status, 409); // Existing legacy installation must not be reset to off.
  assert.deepEqual(await caps(), on);
  assert.equal((await toggle(false)).status, 200);
  assert.equal((await install()).status, 409);
  assert.deepEqual(await caps(), off); // Previously saved opt-out is also preserved.
  for (const actor of [{},app]) {
    assert.equal((await remove(actor)).status, 401);
    assert.equal((await install(raw,actor)).status, 401);
    assert.equal((await toggle(true,actor)).status, 401);
  }
  for (const change of [{version:'99.0.0'}, {id:'other-runtime'}, {type:'external_code'},
    {config:{url:'https://invalid.example/plugin.js'}}, {code:'unused'}, {developer:'Other'}]) {
    const bad = JSON.stringify({...HISTORY_PACKAGE,...change});
    assert.equal(parsePluginManifest(bad), null);
    assert.equal((await install(bad)).status, 400);
  }
  const beforeRow = (await entry())[0];
  assert.equal(beforeRow.enabled, false);
  assert.equal((await remove()).status, 200); // Make the legacy installation absent.
  for (let cycle=1; cycle<=2; cycle++) {
    assert.deepEqual(await entry(), []);
    assert.deepEqual(await caps(), off);
    assert.equal((await remove()).status, 404);
    for (const value of [true,false]) assert.equal((await toggle(value)).status, 404);
    for (const actor of [{}, app, admin]) {
      assert.equal((await online(actor)).status, 404);
      assert.equal((await metrics(actor)).status, 404);
    }
    assert.equal((await shortMetrics()).status, 200);
    assert.deepEqual(await history(), before);
    assert.deepEqual(await otherSettings(), other);
    // Concurrent imports of the exact same bytes produce one installation, not duplicates.
    const attempts = await Promise.all([install(),install()]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200,409]);
    assert.deepEqual((await attempts.find(r => r.status===200).json()).plugin, beforeRow);
    assert.deepEqual(await entry(), [beforeRow]);
    assert.deepEqual(await caps(), off);
    assert.equal((await online(admin)).status, 404);
    assert.equal((await toggle(true)).status, 200);
    assert.deepEqual(await caps(), on);
    for (const actor of [{},app]) {
      assert.equal((await online(actor)).status, 401);
      assert.equal((await metrics(actor)).status, 401);
    }
    assert.equal((await online(admin)).status, 200);
    const res = await metrics(admin);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).map(m=>m.timestamp), before.map(m=>m.timestamp));
    assert.equal((await install()).status, 409);
    assert.deepEqual(await caps(), on);
    assert.deepEqual((await pub()).site_notices, notices);
    assert.deepEqual(await otherSettings(), other);
    if (cycle===1) assert.equal((await remove()).status, 200);
  }
}
