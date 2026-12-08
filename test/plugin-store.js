import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import worker from '../src/index.js';
import { AUTH_COOKIE_NAME, generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { MAX_IMPORTED_PLUGINS, MAX_MANIFEST_BYTES, parsePluginManifest } from '../src/plugins/store/manifest.js';

export async function assertPluginStoreLifecycle(db) {
  const env = { DB: db, API_SECRET: 'local-test-secret-never-deployed' };
  const appPassword = 'only-for-local-integration';
  const app = { 'X-App-Password': appPassword };
  await saveSiteOptions(db, { is_public: 'true', app_password: appPassword, turnstile_enabled: 'false' });
  const admin = { Cookie: AUTH_COOKIE_NAME + '=' + encodeURIComponent(await generateToken(env, await loadSiteSettings(db))) };
  const example = await readFile(new URL('../public/plugin-examples/site-announcement.json', import.meta.url), 'utf8');
  const manifest = parsePluginManifest(example);
  assert.ok(manifest, 'the example distributed with the UI must be installable');

  const get = (path, headers) => worker.fetch(new Request('https://unit.invalid' + path, { headers }), env, {});
  const action = (data, headers = admin) => worker.fetch(new Request('https://unit.invalid/admin/api', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  }), env, {});
  const list = async () => (await (await action({ action: 'get_plugins' })).json()).plugins;
  const config = async (headers) => (await (await get('/api/config', headers)).json()).plugins;
  const install = (raw = example, headers = admin) => action({ action: 'install_plugin', manifest: raw }, headers);
  const set = (enabled, id = manifest.id, headers = admin) => action({ action: 'set_imported_plugin', id, enabled }, headers);
  const remove = (id = manifest.id, headers = admin) => action({ action: 'remove_plugin', id }, headers);
  const original = await config();
  assert.deepEqual((await list()).map(({id, version, enabled}) => ({id,version,enabled})),
    [{id:'advanced_history',version:'0.1.0',enabled:true}]);
  assert.deepEqual(original.site_notices, []);
  for (const actor of [{}, app]) {
    assert.equal((await install(example, actor)).status, 401);
    assert.equal((await set(true, manifest.id, actor)).status, 401);
    assert.equal((await remove(manifest.id, actor)).status, 401);
  }
  for (const invalid of [
    '{', '{}', 'a'.repeat(MAX_MANIFEST_BYTES + 1), '日'.repeat(MAX_MANIFEST_BYTES / 2),
    JSON.stringify({ ...manifest, id: 'advanced_history' }), JSON.stringify({ ...manifest, type: 'external_code' }),
    JSON.stringify({ ...manifest, config: { ...manifest.config, external: true } }),
    JSON.stringify({ ...manifest, version: '1.2' })
  ]) assert.equal((await install(invalid)).status, 400);
  const attempts = await Promise.all([install(), install()]);
  assert.deepEqual(attempts.map(res => res.status).sort(), [200,409]);
  assert.equal((await attempts.find(res => res.status === 409).json()).error, 'pluginAlreadyInstalled');
  assert.equal((await list())[1].enabled, false);
  assert.deepEqual((await config()).site_notices, []);
  assert.equal((await set('true')).status, 400);
  assert.equal((await set(true, 'missing')).status, 404);
  assert.equal((await remove('advanced_history')).status, 400);
  assert.equal((await set(true)).status, 200);
  assert.equal((await list())[1].enabled, true);
  const notices = [{id:manifest.id,title:manifest.name,level:manifest.config.level,message:manifest.config.message}];
  assert.deepEqual((await config()).site_notices, notices);
  assert.deepEqual((await config()).advanced_history, original.advanced_history);

  await saveSiteOptions(db, { is_public: 'false' });
  assert.deepEqual((await config()).site_notices, []);
  assert.deepEqual((await config(app)).site_notices, notices);
  await saveSiteOptions(db, { is_public: 'true', turnstile_enabled: 'true' });
  assert.deepEqual((await config()).site_notices, []);
  assert.deepEqual((await config(app)).site_notices, notices);
  await saveSiteOptions(db, { turnstile_enabled: 'false' });

  assert.equal((await set(false)).status, 200);
  assert.deepEqual((await config()).site_notices, []);
  assert.equal((await remove()).status, 200);
  assert.equal((await list()).length, 1);
  assert.equal((await remove()).status, 404);

  // Concurrent installs cannot push the catalog beyond its declared capacity.
  const full = await Promise.all(Array.from({length:MAX_IMPORTED_PLUGINS + 1}, (_, i) =>
    install(JSON.stringify({ ...manifest, id: 'notice-' + i }))));
  assert.equal(full.filter(res => res.status === 200).length, MAX_IMPORTED_PLUGINS);
  assert.equal((await full.find(res => res.status === 409).json()).error, 'pluginStoreFull');
  assert.equal((await list()).length, MAX_IMPORTED_PLUGINS + 1);
  assert.deepEqual((await config()).advanced_history, original.advanced_history);
}
