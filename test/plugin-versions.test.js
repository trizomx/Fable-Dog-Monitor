import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { initDatabase } from '../src/database/schema.js';
import { HISTORY_PACKAGE } from '../src/plugins/advancedHistory/package.js';
import { SERVICE_LINKS_PACKAGE } from '../src/plugins/serviceLinks/package.js';
import { KOMARI_COMPAT_PACKAGE } from '../src/plugins/komariCompat/package.js';
import { CATALOG_VERSIONED_ASSET, CATALOG_VERSIONED_URL, CATALOG_ASSET, CATALOG_URL } from '../src/plugins/store/catalog.js';
import { parsePluginCatalog, previewImagePath } from '../src/plugins/store/catalog-schema.js';
import { groupPluginReleases } from '../src/frontend/views/admin/components/pluginList.js';

const sec = 'test-plugin-versions-only';
const pkg = (version, message, id='fixture-notice') => ({
  manifest_version:1, id, name:'Version test notice', developer:'Fixture release owner',
  version, description:'A test-only plain text release.', type:'site_announcement',
  config:{ level:'info', message }
});
const v1=pkg('1.2.0','Old public notice'), v2=pkg('1.10.0','New public notice');
const catalog = packages => ({ catalog_version:4, packages, previews:[] });
const raw = data => JSON.stringify(data);

test('v4 groups and sorts supported real releases without modifying v3 or inventing versions', async () => {
  const v4 = await readFile(new URL('../public'+CATALOG_VERSIONED_ASSET,import.meta.url),'utf8');
  const v3 = await readFile(new URL('../public'+CATALOG_ASSET,import.meta.url),'utf8');
  assert.deepEqual(parsePluginCatalog(v3).packages, [HISTORY_PACKAGE,KOMARI_COMPAT_PACKAGE]);
  assert.deepEqual(parsePluginCatalog(v4).packages, [HISTORY_PACKAGE,KOMARI_COMPAT_PACKAGE,SERVICE_LINKS_PACKAGE]);
  const previews = parsePluginCatalog(v4).previews;
  assert.deepEqual(previews.filter(({ id }) => id !== SERVICE_LINKS_PACKAGE.id), parsePluginCatalog(v3).previews);
  const linkPreview = previews.find(({ id }) => id === SERVICE_LINKS_PACKAGE.id);
  assert.deepEqual(linkPreview?.images.map(({ file }) => file), ['preview-desktop.webp', 'preview-mobile.webp']);
  for (const { file } of linkPreview.images) {
    const path = previewImagePath(linkPreview.id, file);
    assert.equal(path, '/plugin-packages/service-links/' + file);
    const image = await readFile(new URL('../public' + path, import.meta.url));
    assert.equal(image.toString('ascii', 0, 4), 'RIFF');
    assert.equal(image.toString('ascii', 8, 12), 'WEBP');
  }
  const p = parsePluginCatalog(raw(catalog([v1,v2])));
  assert.deepEqual(groupPluginReleases(p.packages).get(v1.id).map(x=>x.version),[v2.version,v1.version]);
  assert.equal(parsePluginCatalog(raw({...catalog([v1,v2]),catalog_version:3})),null);
  for (const bad of [
    [v1, {...v1,version:'v'+v1.version}], [v1,{...v2,developer:'Different'}],
    [{...SERVICE_LINKS_PACKAGE,version:'0.0.0'}], [{...KOMARI_COMPAT_PACKAGE,version:'0.0.0'}], [{...HISTORY_PACKAGE,version:'99.0.0'}]
  ]) assert.equal(parsePluginCatalog(raw(catalog(bad))), null);
});

test('administrator pins a store release, then explicitly upgrades and rolls back without resetting enabled or taking over local imports', async t => {
  const mf = new Miniflare({ modules:true, script:'export default {fetch(){return new Response()}}', d1Databases:['DB'] });
  t.after(() => mf.dispose());
  const DB=await mf.getD1Database('DB');
  const env={ DB, API_SECRET:sec };
  const base = [HISTORY_PACKAGE,KOMARI_COMPAT_PACKAGE];
  let versioned = catalog([...base,v1,v2]);
  const originalFetch = globalThis.fetch;
  let networkReads=0;
  t.mock.method(globalThis,'fetch',(input, ...args)=>{
    const url=typeof input==='string'?input:input.url || String(input);
    if (/^http:\/\/(127\.0\.0\.1|localhost)(?::\d+)?\//.test(url)) return originalFetch(input,...args);
    networkReads++;
    assert.equal(url===CATALOG_VERSIONED_URL || url===CATALOG_URL,true,url);
    const body=url===CATALOG_VERSIONED_URL ? versioned : {catalog_version:3,packages:base,previews:[]};
    return Promise.resolve(new Response(raw(body),{headers:{'Content-Type':'application/json'}}));
  });
  await initDatabase(DB);
  const sys={jwt_secret:'z'.repeat(32),is_public:'true',turnstile_enabled:'false',app_password:'fixture-local-app'};
  await DB.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('site_options',?)").bind(raw(sys)).run();
  const admin={Authorization:'Bearer '+await generateToken(env,sys)};
  const app={'X-App-Password':sys.app_password};
  const request=(path, opts)=>worker.fetch(new Request('https://local.invalid'+path,opts),env,{waitUntil(){}});
  const action=(action,data={},headers=admin)=>request('/admin/api',{
    method:'POST', headers:{...headers,'Content-Type':'application/json'}, body:raw({action,...data})
  });
  const submission=pkg=>({id:pkg.id,version:pkg.version,manifest:raw(pkg)});
  const storeInstall=(pkg, headers)=>action('install_store_plugin',submission(pkg),headers);
  const change=(pkg, expected_version, headers)=>action('set_plugin_version',{...submission(pkg),expected_version},headers);
  const listed=async(id)=> (await (await action('get_plugins')).json()).plugins.find(p=>p.id===id);
  const notices=async()=> (await (await request('/api/config')).json()).plugins.site_notices;
  assert.equal((await storeInstall(v1,{})).status,401);
  assert.equal((await change(v1,v2.version,app)).status,401);
  assert.equal(networkReads,0,'unauthorized calls must not fetch catalogue');
  const oldList=await (await action('get_plugin_catalog')).json();
  assert.equal(oldList.catalog_version,undefined);
  assert.deepEqual(oldList.packages,base);
  const newList=await (await action('get_plugin_catalog',{catalog_version:4})).json();
  assert.equal(newList.catalog_version,4);
  assert.deepEqual(newList.packages,[...base,v1,v2]);

  versioned = catalog([...base,v1,v2,SERVICE_LINKS_PACKAGE]);
  assert.equal((await storeInstall(SERVICE_LINKS_PACKAGE)).status,200);
  assert.equal((await listed(SERVICE_LINKS_PACKAGE.id)).enabled,false);
  assert.equal((await change(SERVICE_LINKS_PACKAGE,SERVICE_LINKS_PACKAGE.version)).status,200);

  assert.equal((await storeInstall(v1)).status,200);
  assert.deepEqual((await listed(v1.id)).config,v1.config);
  assert.equal((await listed(v1.id)).enabled,false);
  assert.equal((await listed(v1.id)).store_managed,true);
  await action('set_imported_plugin',{id:v1.id,enabled:true});
  await action('get_plugin_catalog',{catalog_version:4});
  assert.equal((await listed(v1.id)).version,v1.version,'read/refresh must not upgrade');
  assert.equal((await notices())[0].message,v1.config.message);
  const silentlyChanged={...v1,config:{level:'warning',message:'Modified catalogue entry at the same version'}};
  versioned=catalog([...base,silentlyChanged,v2]);
  assert.equal((await change(v1,v1.version)).status,409,'an old preview cannot select rewritten manifest');
  assert.equal((await (await change(silentlyChanged,v1.version)).json()).unchanged,true);
  assert.equal((await notices())[0].message,v1.config.message,'same version performs no replacement');
  versioned=catalog([...base,v1,v2]);
  const conflicting=await Promise.all([change(v2,v1.version),change(v2,v1.version)]);
  assert.deepEqual(conflicting.map(r=>r.status).sort(),[200,409]);
  assert.equal((await listed(v1.id)).version,v2.version);
  assert.equal((await listed(v1.id)).enabled,true);
  assert.equal((await notices())[0].message,v2.config.message);
  assert.equal((await change(v1,v2.version)).status,200);
  assert.equal((await listed(v1.id)).enabled,true);
  assert.equal((await notices())[0].message,v1.config.message);
  versioned=catalog([...base,v2,{...v1,id:'local-notice'}, {...v2,id:'local-notice'}]);
  assert.equal((await change(v1,v2.version)).status,404);
  const local={...v1,id:'local-notice'};
  assert.equal((await action('install_plugin',{manifest:raw(local)})).status,200);
  assert.equal((await storeInstall(local)).status,409);
  assert.equal((await change({...v2,id:local.id},local.version)).status,409);
  assert.equal((await listed(local.id)).version,v1.version);

  assert.equal((await listed(HISTORY_PACKAGE.id)).version,HISTORY_PACKAGE.version,'legacy state pins baseline');
  const historyKey='plugin:advanced_history:enabled';
  await DB.prepare('INSERT INTO settings(key,value) VALUES (?,?)').bind(historyKey,raw({version:'0.2.0',enabled:true})).run();
  assert.equal((await listed(HISTORY_PACKAGE.id)).enabled,false,'unsupported runtime must stay closed');
  assert.equal((await change(HISTORY_PACKAGE,'0.2.0')).status,200);
  assert.equal((await listed(HISTORY_PACKAGE.id)).enabled,true,'switch back to supported version preserves enabled');
  assert.equal((await DB.prepare('SELECT value FROM settings WHERE key=?').bind(historyKey).first()).value,'true');

  const policyKey='plugin:komari-compat:policy';
  await DB.prepare('INSERT INTO settings(key,value) VALUES (?,?)').bind(policyKey,raw({enabled:true,allowAnyIp:false,allowlist:['192.0.2.18']})).run();
  assert.equal((await listed(KOMARI_COMPAT_PACKAGE.id)).version,KOMARI_COMPAT_PACKAGE.version,'legacy policy pins baseline');
  await DB.prepare("UPDATE settings SET value=json_set(value,'$.version','0.2.0') WHERE key=?").bind(policyKey).run();
  assert.equal((await listed(KOMARI_COMPAT_PACKAGE.id)).enabled,false);
  assert.equal((await change(KOMARI_COMPAT_PACKAGE,'0.2.0')).status,200);
  const komari=await listed(KOMARI_COMPAT_PACKAGE.id);
  assert.equal(komari.enabled,true);
  assert.equal(komari.allowAnyIp,false);
  assert.deepEqual(komari.allowlist,['192.0.2.18']);
  assert.equal((await change({...KOMARI_COMPAT_PACKAGE,version:'99.0.0'},KOMARI_COMPAT_PACKAGE.version)).status,404);
});
