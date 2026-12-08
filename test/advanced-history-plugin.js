import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';
import { AUTH_COOKIE_NAME, generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';

export async function assertAdvancedHistoryLifecycle(db) {
  const env = { DB: db, API_SECRET: 'local-test-secret-never-deployed' };
  const id = 'f18fc9d3-cf90-435d-bbad-3b190737210c';
  const other = '39656ec4-9945-4ecd-95fe-b37cd5287043';
  const app = { 'X-App-Password': 'only-for-local-integration' };
  await saveSiteOptions(db, { is_public: 'true', app_password: app['X-App-Password'] });
  const admin = { Cookie: AUTH_COOKIE_NAME + '=' + encodeURIComponent(await generateToken(env, await loadSiteSettings(db))) };
  const day = 86_400_000, now = Date.now();
  for (const [node, part, hidden] of [[id, 23, '0'], [other, 24, '1']]) {
    await db.prepare('INSERT INTO servers (id,name,history_partition_id,timestamp,is_hidden) VALUES (?,?,?,?,?)')
      .bind(node, 'Local test node', part, now - 32*day, hidden).run();
  }
  for (const ts of [now-27*day, now-4*day, now-2000]) {
    await db.prepare('INSERT INTO metrics_history (id,server_id,timestamp,cpu) VALUES (?,?,?,?)')
      .bind(buildHistoryId(23, ts), id, ts, 15).run();
  }
  const get = (path, headers) => worker.fetch(new Request('https://unit.invalid'+path, { headers }), env, {});
  const config = async () => {
    const res = await get('/api/config');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Cache-Control'), /no-store/);
    return (await res.json()).plugins.advanced_history;
  };
  const action = (data, headers) => worker.fetch(new Request('https://unit.invalid/admin/api', {
    method:'POST', headers: { ...headers, 'Content-Type':'application/json' }, body:JSON.stringify(data)
  }), env, {});
  const change = (enabled, headers=admin) => action({ action:'set_advanced_history', enabled }, headers);
  const online = (days, headers, node=id) => get('/api/server/online-history?id='+node+'&days='+days, headers);
  const metrics = (hours, headers) => get('/api/history/all?id='+id+'&hours='+hours, headers);
  const getSettings = async () => db.prepare("SELECT value FROM settings WHERE key = 'site_options'").first('value');
  const getRows = async () => (await db.prepare('SELECT id,server_id,timestamp,cpu FROM metrics_history ORDER BY id').all()).results;
  const siteBefore = await getSettings(), rowsBefore = await getRows();
  const on = {enabled:true, online_history_days:[1,7,30], metric_history_max_hours:720};
  const off = {enabled:false, online_history_days:[], metric_history_max_hours:168};
  assert.deepEqual(await config(), on); // Old install, no flag.
  assert.deepEqual((await (await action({ action:'get_plugins' }, admin)).json()).advanced_history, on);
  assert.equal((await online(1)).status, 200);
  assert.equal((await online(1, undefined, other)).status, 404);
  assert.equal((await online(7)).status, 401);
  assert.equal((await online(7, app)).status, 200);
  assert.equal((await online(30, app)).status, 401);
  assert.equal((await online(30, admin)).status, 200);
  assert.equal((await metrics(720, app)).status, 401);
  assert.equal((await metrics(720)).status, 401);
  const before = await metrics(720, admin);
  assert.equal(before.status, 200);
  assert.match(before.headers.get('Cache-Control'), /no-store/);
  const metricRows = await before.json();
  assert.equal(metricRows.length, 3);
  assert.equal((await metrics(720, admin)).headers.get('X-Cache'), 'HIT');
  for (const actor of [{},app]) {
    assert.equal((await change(false, actor)).status, 401);
    assert.equal((await action({action:'get_plugins'}, actor)).status, 401);
  }
  for (const invalid of ['false', 0, null, undefined]) assert.equal((await change(invalid)).status, 400);
  assert.deepEqual(await config(), on);
  assert.equal((await change(false)).status, 200);
  assert.deepEqual(await config(), off);
  for (const actor of [{},app,admin]) {
    for (const days of [1,7,30]) assert.equal((await online(days, actor)).status, 404);
    assert.equal((await metrics(720, actor)).status, 404); // No leak from the warm cache.
  }
  for (const hours of [0.167, 0.5, 1, 6, 12, 24]) assert.equal((await metrics(hours)).status, 200);
  for (const hours of [48, 96, 168]) {
    assert.equal((await metrics(hours)).status, 401);
    assert.equal((await metrics(hours,app)).status, 200);
  }
  assert.equal((await metrics(360,admin)).status, 400);
  assert.deepEqual(await getRows(), rowsBefore);
  assert.equal(await getSettings(), siteBefore);
  assert.equal((await change(true)).status, 200);
  assert.deepEqual(await config(), on);
  assert.deepEqual(await (await metrics(720,admin)).json(), metricRows);
  assert.equal((await online(30,admin)).status, 200);
  await saveSiteOptions(db, {is_public:'false'});
  assert.equal((await online(1)).status, 401);
  assert.equal((await online(1, app, other)).status, 200);
  assert.equal((await metrics(24)).status, 401);
  assert.equal((await metrics(24,app)).status, 200);
}
