import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import worker from '../src/index.js';
import { AUTH_COOKIE_NAME, generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { HISTORY_PACKAGE_URL } from '../src/plugins/advancedHistory/package.js';
import { CATALOG_ASSET, CATALOG_URL, MAX_CATALOG_BYTES, parsePluginCatalog } from '../src/plugins/store/catalog.js';

const asset = path => new URL('../public' + path, import.meta.url);
const json = () => ({ 'Content-Type': 'application/json; charset=utf-8' });

export async function assertPluginCatalog(db) {
  const raw = await readFile(asset(CATALOG_ASSET), 'utf8');
  const original = await Promise.all([HISTORY_PACKAGE_URL, '/plugin-examples/site-announcement.json']
    .map(async url => JSON.parse(await readFile(asset(url), 'utf8'))));
  assert.deepEqual(parsePluginCatalog(raw), original, 'the shipped catalog must match both original manifests');
  const withPackages = packages => JSON.stringify({ catalog_version: 1, packages });
  for (const bad of [
    JSON.stringify({ catalog_version: 2, packages: original }), withPackages([...original, original[0]]),
    withPackages([{...original[1], url:'https://invalid.example/not-a-manifest'}]),
    withPackages([{...original[1], type:'external_code'}]),
    withPackages([{...original[1], config:{...original[1].config, script:'unsupported'}}]),
    '{', 'x'.repeat(MAX_CATALOG_BYTES + 1)
  ]) assert.equal(parsePluginCatalog(bad), null);

  // Only this Worker call uses the stub; no requests escape to an external server.
  let upstream = () => new Response(raw, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  let reads = 0, assetReads = 0;
  let assetBody = () => new Response(raw, { headers: json() });
  const env = {
    DB: db,
    API_SECRET: 'local-catalog-test-key',
    ASSETS: { fetch(request) {
      assert.equal(request.url, 'https://static.invalid' + CATALOG_ASSET);
      assert.equal(request.headers.get('Authorization'), null);
      assetReads++;
      return assetBody();
    } }
  };
  const app = { 'X-App-Password': 'local-catalog-test-app-password' };
  await saveSiteOptions(db, { is_public: 'true', app_password: app['X-App-Password'], turnstile_enabled: 'false' });
  const admin = { Cookie: AUTH_COOKIE_NAME + '=' + encodeURIComponent(await generateToken(env, await loadSiteSettings(db))) };
  const action = (action, data = {}, headers=admin) => worker.fetch(new Request('https://local.invalid/admin/api', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...data })
  }), env, {});
  const snapshot = async () => (await db.prepare('SELECT key,value FROM settings ORDER BY key').all()).results;
  const before = await snapshot();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    // Miniflare's D1 proxy may use fetch internally; leave the local test harness alone.
    const target = url instanceof Request ? url.url : String(url);
    if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/.test(target)) return originalFetch(url,options);
    assert.equal(target, CATALOG_URL, 'no caller-controlled or catalog-controlled destination');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.headers.Cookie, undefined);
    reads++;
    return upstream();
  };
  try {
    for (const actor of [{}, app]) assert.equal((await action('get_plugin_catalog', {}, actor)).status, 401);
    assert.equal(reads, 0);
    assert.equal(assetReads, 0);
    const response = await action('get_plugin_catalog', {url:'http://127.0.0.1/catalog.json', repository:'not-the-owner'});
    assert.equal(response.status,200);
    const catalog = await response.json();
    assert.deepEqual(catalog, {source:'github', packages:original});
    assert.match(response.headers.get('Cache-Control'), /no-store/);
    assert.equal(reads,1);
    assert.equal(assetReads,0);
    const initialList = await (await action('get_plugins')).json();
    assert.ok(initialList.plugins.some(p => p.id===original[0].id), 'the bundled history runtime is already installed');
    assert.ok(!initialList.plugins.some(p => p.id===original[1].id));

    for (const fake of [
      () => Promise.reject(new Error('Network restricted')),
      () => Response.redirect('https://invalid.example/catalog-v1.json'),
      () => new Response(raw, { headers:{'Content-Type':'text/html'} }),
      () => new Response(raw, { headers:{...json(), 'Content-Length':String(MAX_CATALOG_BYTES+1)} }),
      () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(MAX_CATALOG_BYTES+1)); c.close(); } }), { headers:json() }),
      () => new Response(withPackages([{ ...original[0], config:{external:true}}]), {headers:json()})
    ]) {
      upstream = fake;
      const cached = await action('get_plugin_catalog');
      assert.equal(cached.status,200);
      assert.deepEqual(await cached.json(), {source:'bundled', packages:original});
    }
    assert.equal(reads,7);
    assert.equal(assetReads,6);
    assetBody = () => new Response('not available', {status:404});
    const unavailable = await action('get_plugin_catalog');
    assert.equal(unavailable.status,502);
    assert.equal((await unavailable.json()).error,'pluginCatalogUnavailable');
    assert.match(unavailable.headers.get('Cache-Control'),/no-store/);
    assert.deepEqual(await snapshot(), before, 'catalog reads and previews never write settings');

    // The store selection can only be installed using the same deliberate admin action as a file.
    const upgraded = await action('install_plugin', {manifest:JSON.stringify(catalog.packages[1])});
    assert.equal(upgraded.status, 200);
    const {plugin} = await upgraded.json();
    assert.equal(plugin.enabled, false);
    assert.equal(plugin.id, original[1].id);
    assert.equal((await action('remove_plugin', {id:plugin.id})).status, 200);
    assert.deepEqual(await snapshot(), before);
  } finally {
    globalThis.fetch = originalFetch;
  }
}
