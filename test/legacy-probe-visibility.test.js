import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';
import { clearServersListCache } from '../src/utils/cache.js';
import { saveSiteOptions } from '../src/utils/settings.js';
import {
  disabledLegacySlots, projectConfiguredLegacyLive, projectLegacyHistory, projectLegacyLiveUpdates, projectLegacyServer
} from '../src/features/monitoring/legacyProjection.js';

test('explicit disable wins over live data; empty inherits, override wins and timeout is not disable', () => {
  const old = { timestamp: 1700000000, ping_ct: 12, loss_ct: 0, ping_cu: 'false', ping_cm: false, cpu: 7 };
  const newest = [{ serverId: 'a', samples: [{ ts: 1700000009000, data: {
    ping_ct: 40, loss_ct: 0, ping_cu: 31, loss_cu: 0, ping_cm: null, loss_cm: 100, ping_node_1: false, loss_node_1: false, cpu: 8
  } }] }];
  const mask = disabledLegacySlots({ custom_ct: 0, custom_cu: 'ok.test.invalid', custom_bd: '' }, { custom_cu: '0', custom_bd: '0' }, old, newest);
  assert.deepEqual(mask, ['ct', 'bd', 'node_1']);
  assert.equal(projectLegacyLiveUpdates(newest, new Map([['a', mask]]))[0].samples[0].data.ping_ct, false);
  assert.equal(newest[0].samples[0].data.ping_ct, 40);
  const server = projectLegacyServer({ ...old, ping: [{ ts: 1, ct: 12, cm: 6 }, { ts: 2, ct: 14 }], loss: [{ ts: 1, ct: 0, cm: 0 }] }, mask);
  assert.deepEqual(server.ping, [{ ts: 1, cm: 6 }]);
  assert.deepEqual(server.loss, [{ ts: 1, cm: 0 }]);
  assert.deepEqual(projectLegacyHistory([old], mask), [{ timestamp: old.timestamp, ping_cu: 'false', ping_cm: false, cpu: 7 }]);
  assert.equal(old.ping_ct, 12);
});

test('public detail, dashboard and cached history enforce one configured zero without deleting D1 or other series', async t => {
  const mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("local fixture"); } }', d1Databases: ['DB'] });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = { DB, API_SECRET: 'local-fixture-only' };
  const get = path => worker.fetch(new Request('https://fixture.invalid' + path), env, { waitUntil() {} });
  await get('/api/config');
  await saveSiteOptions(DB, { show_three_net_details: 'true' });
  const id = '9a3cb1c3-59b3-4739-b02c-592862293d8a';
  const now = Date.now();
  await DB.prepare('INSERT INTO servers (id,name,history_partition_id,custom_ct) VALUES (?,?,?,?)').bind(id,'Fixture',1,'').run();
  for (const [offset, ping] of [[120000,18],[60000,23]]) {
    const ts = now-offset;
    await DB.prepare('INSERT INTO metrics_history (id,server_id,timestamp,ping_ct,loss_ct,ping_cu,loss_cu,cpu) VALUES (?,?,?,?,?,?,?,?)')
      .bind(buildHistoryId(1, ts),id,ts,ping,0,35,0,19).run();
  }
  const historyPath = '/api/history/all?hours=1&id=' + id;
  const before = await get(historyPath);
  assert.equal(before.status,200,await before.clone().text());
  assert.ok((await before.json()).some(row => row.ping_ct));
  await DB.prepare('UPDATE servers SET custom_ct=? WHERE id=?').bind('0',id).run();
  clearServersListCache();
  const detail = await (await get('/api/server?id='+id)).json();
  assert.deepEqual(detail.disabled_legacy_probes, ['ct']);
  assert.equal(projectConfiguredLegacyLive({ping_ct:42,ping_cu:77},detail.disabled_legacy_probes).ping_ct,false);
  assert.equal(detail.ping_ct,false);
  assert.equal(detail.ping_cu,35);
  const home = await (await get('/api/servers')).json();
  assert.equal(home.servers[0].ping_ct,false);
  assert.ok(home.servers[0].ping.every(row => !Object.hasOwn(row,'ct')));
  const cached = await get(historyPath);
  assert.equal(cached.headers.get('X-Cache'),'HIT');
  const rows = await cached.json();
  assert.ok(rows.length && rows.every(row => !Object.hasOwn(row,'ping_ct') && !Object.hasOwn(row,'loss_ct')));
  assert.ok(rows.some(row => row.ping_cu && row.cpu));
  assert.deepEqual((await DB.prepare('SELECT ping_ct FROM metrics_history ORDER BY timestamp').all()).results,[{ping_ct:18},{ping_ct:23}]);
  await DB.prepare('UPDATE servers SET custom_ct=? WHERE id=?').bind('',id).run();
  clearServersListCache();
  assert.ok((await (await get(historyPath)).json()).some(row => row.ping_ct), 're-enable restores the existing stored series');
});
