import assert from 'node:assert/strict';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings } from '../src/utils/settings.js';
import { getMetricsHistory, initDatabase } from '../src/database/schema.js';
import { mergeOfflineHistory } from '../src/database/offlineHistory.js';
import { describeAgentConfig, supportsOfflineHistory } from '../src/utils/agentConfig.js';

const id = '01234567-89ab-cdef-0123-456789abcdef';
const now = Date.now();

function upload(env, samples, extra = {}) {
  return worker.fetch(new Request('https://monitor.test/update/history', {
    method: 'POST', body: JSON.stringify({version: 1, id, secret: 'fixture', samples, ...extra})
  }), env, { waitUntil() {} });
}

test('replay is persisted with exact timestamps; lost receipts and distinct conflicting points never overwrite', async t => {
  const mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("OK"); } }', d1Databases: ['DB'] });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = { DB, API_SECRET: 'fixture' };
  await DB.prepare('CREATE TABLE servers (id TEXT PRIMARY KEY)').run();
  await DB.prepare('INSERT INTO servers (id) VALUES (?)').bind(id).run();
  await DB.prepare('CREATE TABLE metrics_history (id INTEGER PRIMARY KEY, timestamp INTEGER, cpu REAL)').run();
  await DB.prepare('INSERT INTO metrics_history VALUES (?, ?, ?)').bind(buildHistoryId(17, now), now, 77).run();
  const ts = now - 120_123;
  const sample = {ts, metrics: {cpu: 22, ram_used: 512, secret: 'not persisted'}};
  assert.equal((await upload(env, [sample], {secret: 'wrong'})).status, 401);
  assert.equal((await upload(env, [sample], {id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'})).status, 404);
  const first = await upload(env, [sample]);
  assert.equal(first.status, 200); // Simulate a client that loses this response.
  const replayed = await upload(env, [sample]);
  assert.deepEqual(await replayed.json(), {version: 1, accepted: [ts]});
  const conflict = await upload(env, [{...sample, metrics: {cpu: 55}}]);
  assert.deepEqual(await conflict.json(), {version: 1, accepted: []});
  assert.deepEqual(await DB.prepare('SELECT timestamp, metrics FROM agent_offline_history').first(),
    {timestamp: ts, metrics: '{"cpu":22,"ram_used":512}'});
  assert.deepEqual(await DB.prepare('SELECT timestamp, cpu FROM metrics_history').first(),
    {timestamp: now, cpu: 77});
  assert.deepEqual(await mergeOfflineHistory(DB, id, ts - 20_000, now + 1, 10_000, [{timestamp: now, cpu: 77}], ['cpu']),
    [{timestamp: now, cpu: 77}, {timestamp: ts, cpu: 22}]);
  assert.deepEqual(await mergeOfflineHistory(DB, id, ts - 1, ts + 1, 10_000, [{timestamp: ts, cpu: 78}], ['cpu']),
    [{timestamp: ts, cpu: 78}]);
  const chart = await getMetricsHistory(DB, id, 1, 'cpu', {
    id, history_partition_id: 17, timestamp: ts - 20_000
  });
  assert.deepEqual(chart.map(({timestamp, cpu}) => [timestamp, cpu]), [[ts, 22], [now, 77]]);
  assert.equal((await upload(env, [{ts: now - 90_000_000, metrics: {cpu: 20}}])).status, 422);
  assert.equal((await upload(env, [{ts: now + 70_000, metrics: {cpu: 20}}])).status, 400);
  assert.equal((await upload(env, Array.from({length: 31}, (_, i) => ({ts: now - i, metrics: {cpu: 20}})))).status, 400);

  const failedDb = { prepare: DB.prepare.bind(DB), batch: async () => { throw new Error('D1 write rejected'); } };
  const failed = await upload({DB: failedDb, API_SECRET: 'fixture'}, [{ts: ts - 1, metrics: {cpu: 12}}]);
  assert.equal(failed.status, 503);
  assert.equal('accepted' in await failed.json(), false);
  await DB.prepare('DELETE FROM servers WHERE id = ?').bind(id).run();
  assert.equal(await DB.prepare('SELECT * FROM agent_offline_history').first(), null);
});

test('legacy Agent descriptors and digest are unchanged; only fork capability gets the toggle', async () => {
  assert.equal(supportsOfflineHistory('1.1.5'), false);
  assert.equal(supportsOfflineHistory('v1.1.5'), false);
  assert.equal(supportsOfflineHistory('1.1.5c'), true);
  assert.equal(supportsOfflineHistory('v1.1.5c'), true);
  assert.equal(supportsOfflineHistory('1.1.5d'), true);
  assert.equal(supportsOfflineHistory('v1.1.5d'), true);
  assert.equal(supportsOfflineHistory('1.1.5e'), true);
  assert.equal(supportsOfflineHistory('v1.1.5e'), true);
  assert.equal(supportsOfflineHistory('1.1.5f'), true);
  assert.equal(supportsOfflineHistory('v1.1.5f'), true);
  assert.equal(supportsOfflineHistory('1.1.5g'), true);
  assert.equal(supportsOfflineHistory('v1.1.5g'), true);
  assert.equal(supportsOfflineHistory('1.1.6c'), false);
  assert.equal(supportsOfflineHistory('1.1.5+fablehistory1'), true);
  const old = await describeAgentConfig({offline_history: 0});
  const oldEnabled = await describeAgentConfig({offline_history: 1});
  assert.deepEqual(old, oldEnabled);
  const supported = await describeAgentConfig({offline_history: 1}, null, 7, supportsOfflineHistory('1.1.5c'));
  const disabled = await describeAgentConfig({offline_history: 0}, null, 7, true);
  assert.match(supported.serialized, /&offline_history=1$/);
  assert.match(disabled.serialized, /&offline_history=0$/);
  assert.notEqual(supported.md5, disabled.md5);
});

test('admin replay switch updates only selected nodes, rejects stale selections atomically, and notifies the existing Agent config transport', async t => {
  const mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("OK"); } }', d1Databases: ['DB'] });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  await initDatabase(DB);
  const ids = [id, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'];
  for (const [i, id] of ids.entries()) {
    await DB.prepare('INSERT INTO servers (id, name, timestamp, history_partition_id) VALUES (?, ?, ?, ?)').bind(id, 'Fixture ' + i, now, i+1).run();
  }
  const notified = [], pending = [];
  const env = {
    DB, API_SECRET: 'local-fixture',
    METRICS_BROADCASTER: {
      idFromName: name => name,
      get: () => ({
        fetch: async (url, req) => {
          if (url.endsWith('/agent-config-changed')) notified.push(JSON.parse(req.body).serverId);
          return new Response('{}');
        }
      })
    }
  };
  const ctx = { waitUntil: promise => pending.push(promise) };
  const token = await generateToken(env, await loadSiteSettings(DB));
  const post = (patch, auth = true, type = 'application/json') => worker.fetch(new Request('https://monitor.test/admin/api', {
    method: 'POST',
    headers: { 'Content-Type': type, ...(auth ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify({ action: 'set_offline_history', ids: ids.slice(0, 2), enabled: true, ...patch })
  }), env, ctx);
  const get = serverId => DB.prepare('SELECT * FROM servers WHERE id = ?').bind(serverId).first();

  assert.equal((await post({}, false)).status, 401);
  assert.equal((await post({}, true, 'text/plain')).status, 400);
  assert.equal((await post({ ids: [] })).status, 400);
  assert.equal((await post({ enabled: 'true' })).status, 400);
  assert.equal((await post({ ids: [...ids, 'not-a-node'] })).status, 400);
  assert.equal((await post({ ids: [id, 'cccccccc-cccc-cccc-cccc-cccccccccccc'] })).status, 400);
  assert.equal((await get(id)).offline_history, 0);
  assert.deepEqual(notified, []);

  const enabled = await post({ ids: [ids[0], ids[1], ids[1]] });
  assert.equal(enabled.status, 200, await enabled.clone().text());
  assert.deepEqual(await enabled.json(), { enabled: true, updated: 2 });
  await Promise.all(pending);
  assert.deepEqual(notified.sort(), ids.slice(0,2).sort());
  assert.equal((await get(ids[2])).offline_history, 0);
  assert.match((await describeAgentConfig(await get(id), null, 7, true)).serialized, /&offline_history=1$/);

  const disabled = await post({ ids: [id], enabled: false });
  assert.equal(disabled.status, 200, await disabled.clone().text());
  assert.equal((await get(ids[1])).offline_history, 1);
  assert.match((await describeAgentConfig(await get(id), null, 7, true)).serialized, /&offline_history=0$/);
});
