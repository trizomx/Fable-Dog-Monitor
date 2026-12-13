import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { decodeThemeRelease, handleThemeSyncAction, installThemeSync, readThemeSyncCandidate, refreshScheduledThemeSync, resolveThemeSyncAsset, themeSyncState, themeSyncUrl } from '../src/plugins/themeSync/index.js';
import { THEME_SYNC_MANIFEST, THEME_SYNC_PACKAGE } from '../src/plugins/themeSync/package.js';
import { parsePluginManifest } from '../src/plugins/store/manifest.js';
import { handleInstallStorePlugin, handleRemovePlugin } from '../src/plugins/store/index.js';
import { serveFrontend } from '../src/handlers/frontend.js';

const a = 'a'.repeat(40), b = 'b'.repeat(40);
const html = '<html><head><script type="module" src="./assets/index.js"></script><link rel="stylesheet" href="./assets/main.css"></head><body>sample</body></html>';
const release = (commit,build) => ({
  schema:1, commit, build, theme_url:themeSyncUrl(commit),
  index_sha256:createHash('sha256').update(html).digest('hex')
});
const raw = (commit,file) => `https://raw.githubusercontent.com/trizomx/Fable-Dog-Monitor/${commit}/${file}`;
function mockOrigin(candidate, opts={}) {
  const calls=[];
  const request=async (url,init={})=>{
    calls.push([url,init.method]);
    if(url===THEME_SYNC_MANIFEST) return new Response(JSON.stringify(candidate),opts.manifestRedirect?{status:301}:undefined);
    if(url===raw(candidate.commit,'index.html')) return new Response(opts.tamper?'broken':html);
    if(url===raw(candidate.commit,'assets/index.js') || url===raw(candidate.commit,'assets/main.css'))
      return new Response(init.method==='HEAD'?null:'compiled',opts.missing?{status:404}:undefined);
    return new Response('missing',{status:404});
  };
  return { request, calls };
}
function dbFixture() {
  let value=JSON.stringify({jwt_secret:'z'.repeat(48), theme_url:'https://github.com/other/project/tree/stable'});
  const counts={writes:0};
  return { counts, read:()=>JSON.parse(value), prepare(sql){
    let args=[];
    return {
      bind(...bound){args=bound;return this;},
      async first(){return {value};},
      async all(){return {results:[]};},
      async run(){
        if (sql.includes('ON CONFLICT')&&args[0]==='site_options'&&value===args[2]){
          value=args[1];counts.writes++;return {meta:{changes:1}};
        }
        throw new Error('Unexpected test write: '+sql);
      }
    };
  }};
}

test('only the exact bundled plugin and official immutable theme URL are accepted',()=>{
  assert.deepEqual(parsePluginManifest(JSON.stringify(THEME_SYNC_PACKAGE)),THEME_SYNC_PACKAGE);
  assert.equal(parsePluginManifest(JSON.stringify({...THEME_SYNC_PACKAGE,config:{origin:'extra'}})),null);
  assert.equal(decodeThemeRelease({...release(a,2),theme_url:'https://example.net/theme'}),null);
  assert.equal(decodeThemeRelease({...release(a,2),commit:'dist'}),null);
  assert.equal(decodeThemeRelease({...release(a,2),theme_url:themeSyncUrl(a)+'?x=1'}),null);
});

test('sync validates checksum and entry assets, rejects redirects, and does not fetch unchanged bundles',async ()=>{
  let origin=mockOrigin(release(a,2));
  assert.deepEqual(await readThemeSyncCandidate(null,origin.request),release(a,2));
  assert.equal(origin.calls.filter(x=>x[1]==='HEAD').length,2);
  origin=mockOrigin(release(a,2));
  assert.equal(await readThemeSyncCandidate(release(a,2),origin.request),null);
  assert.deepEqual(origin.calls,[[THEME_SYNC_MANIFEST,'GET']]);
  for (const opts of [{tamper:true},{missing:true},{manifestRedirect:true}]) {
    await assert.rejects(readThemeSyncCandidate(null,mockOrigin(release(a,2),opts).request));
  }
  const old=mockOrigin(release(a,1));
  assert.equal(await readThemeSyncCandidate(release(b,2),old.request),null);
});

test('plugin is opt-in; sync, rollback, disabled and unchanged leave manual theme untouched',async t=>{
  const db=dbFixture(), env={DB:db};
  let origin=mockOrigin(release(a,2));
  t.mock.method(globalThis,'fetch',(...args)=>origin.request(...args));
  assert.equal((await installThemeSync(db)).enabled,false);
  assert.equal(await refreshScheduledThemeSync(env,db.read()),null);
  assert.equal(origin.calls.length,0);
  assert.equal((await handleThemeSyncAction({env,data:{enabled:true}})).status,200);
  assert.equal((await handleThemeSyncAction({env,data:{mode:'sync'}})).status,200);
  assert.equal(themeSyncState(db.read().theme_sync).active.commit,a);
  origin=mockOrigin(release(b,3));
  assert.equal((await refreshScheduledThemeSync(env,db.read())).active.commit,b);
  const count=db.counts.writes;
  assert.equal(await refreshScheduledThemeSync(env,db.read()),null);
  assert.equal(db.counts.writes,count);
  const rollback = (active, previous) => handleThemeSyncAction({env,data:{mode:'rollback',
    expected_active:active, expected_previous:previous}});
  assert.equal((await rollback(a,b)).status,409);
  assert.equal((await rollback(b,a)).status,200);
  assert.equal(themeSyncState(db.read().theme_sync).active.commit,a);
  assert.equal((await rollback(a,b)).status,409);
  assert.equal(db.read().theme_sync.paused,true);
  assert.equal(await refreshScheduledThemeSync(env,db.read()),null);
  origin=mockOrigin(release(b,3),{tamper:true});
  assert.equal((await handleThemeSyncAction({env,data:{mode:'sync'}})).status,502);
  assert.equal(themeSyncState(db.read().theme_sync).active.commit,a);
  assert.equal((await handleThemeSyncAction({env,data:{mode:'sync',enabled:false}})).status,502);
  assert.equal((await handleThemeSyncAction({env,data:{enabled:false}})).status,200);
  assert.equal(db.read().theme_url,'https://github.com/other/project/tree/stable');
});

test('duplicate bundled install and remove respond with a normal HTTP conflict or not found',async ()=>{
  const env={DB:dbFixture()}, data={ id:THEME_SYNC_PACKAGE.id, version:THEME_SYNC_PACKAGE.version,
    manifest:JSON.stringify(THEME_SYNC_PACKAGE) };
  assert.equal((await handleInstallStorePlugin({env,data})).status,200);
  assert.equal((await handleInstallStorePlugin({env,data})).status,409);
  assert.equal((await handleRemovePlugin({env,data})).status,200);
  assert.equal((await handleRemovePlugin({env,data})).status,404);
});

test('frontend uses commit-qualified assets, preserves the previous build and bypasses sync for admin',async t=>{
  const urls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    urls.push(url);
    if (url===raw(b,'index.html')) return new Response('missing',{status:404});
    if (url===raw(a,'index.html')) return new Response(html);
    if (url===raw(a,'assets/index.js')) return new Response('export {}');
    return new Response('missing',{status:404});
  });
  const settings={ jwt_secret:'z'.repeat(48), theme_sync:{installed:true,enabled:true,active:release(b,3),previous:release(a,2)} };
  const url='https://test.example';
  const page=await serveFrontend(new Request(url),{},settings);
  assert.equal(page.status,200);
  const assetPath=(await page.text()).match(new RegExp(`(/assets/__theme-sync/${a}/\\d{13}/[a-f0-9]{64}/index\\.js)`))?.[1];
  assert.ok(assetPath);
  const oldAsset=await serveFrontend(new Request(url+assetPath),{},settings);
  assert.equal(await oldAsset.text(),'export {}');
  const staleSettings={ jwt_secret:settings.jwt_secret, theme_sync:{installed:true,enabled:true,active:release(b,3)} };
  const crossIsolate=await serveFrontend(new Request(url+assetPath),{},staleSettings);
  assert.equal(await crossIsolate.text(),'export {}');
  const unauthorizedAsset=await serveFrontend(new Request(url+assetPath.replace(a,'c'.repeat(40))),{},settings);
  assert.equal(unauthorizedAsset.status,404);
  assert.equal(await resolveThemeSyncAsset(assetPath,null,settings.jwt_secret,Date.now()+3*3600000),null);
  const before=urls.length;
  const env={ASSETS:{fetch:async request=>String(request.url).endsWith('/dashboard.html')?new Response('<html><head></head>admin</html>'):new Response(null,{status:404})}};
  const admin=await serveFrontend(new Request(url+'/admin'),env,settings);
  assert.match(await admin.text(),/admin/);
  assert.equal(urls.length,before);
});

test('real Worker and D1: webhook is signed, one-time-key lifecycle works and published releases apply immediately', async t=>{
  const [{Miniflare},{default:worker},{generateToken},{initDatabase},{notifyThemeSync},{THEME_SYNC_WEBHOOK_PATH}]=await Promise.all([
    import('miniflare'),import('../src/index.js'),import('../src/middleware/auth.js'),import('../src/database/schema.js'),
    import('../scripts/notify-theme-sync.mjs'),import('../src/plugins/themeSync/index.js')
  ]);
  const mf=new Miniflare({modules:true,script:'export default { fetch(){return new Response()} }',d1Databases:['DB']});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database('DB');
  const env={DB,API_SECRET:'theme-sync-fixture'};
  await initDatabase(DB);
  const sys={jwt_secret:'j'.repeat(48),is_public:'true',turnstile_enabled:'false',app_password:'read-only-fixture'};
  await DB.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('site_options',?)").bind(JSON.stringify(sys)).run();
  const auth={Authorization:'Bearer '+await generateToken(env,sys)};
  const base='https://application.example';
  const request=(url,init)=>worker.fetch(new Request(url,init),env,{waitUntil(){}});
  const action=(action,data={},headers=auth)=>request(base+'/admin/api',{ method:'POST',
    headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({action,...data})});
  const notify=(token,build,more={})=>notifyThemeSync({url:base+THEME_SYNC_WEBHOOK_PATH,token,build,
    request,sleep:async()=>{},...more});

  let origin=mockOrigin(release(a,2)), blockedFetch;
  const realFetch=globalThis.fetch;
  t.mock.method(globalThis,'fetch',async (input, init)=>{
    const url=typeof input === 'string' ? input : String(input.url ?? input);
    if (/^http:\/\/(127\.0\.0\.1|localhost)(?::\d+)?\//.test(url)) return realFetch(input,init);
    if (blockedFetch && url.includes('?build=')) await blockedFetch;
    return origin.request(url.replace(/\?build=\d+$/,''),init);
  });
  assert.equal((await action('install_store_plugin',{id:THEME_SYNC_PACKAGE.id,version:THEME_SYNC_PACKAGE.version,manifest:JSON.stringify(THEME_SYNC_PACKAGE)})).status,200);
  assert.equal((await action('set_theme_sync',{mode:'generate_webhook'},{})).status,401);
  assert.equal((await action('set_theme_sync',{mode:'generate_webhook'},{'X-App-Password':sys.app_password})).status,401);
  assert.equal((await request(base+THEME_SYNC_WEBHOOK_PATH)).status,405);
  // The edge can expose an empty body as a stream, even when Content-Length is zero.
  const emptyStream={method:'POST',body:new Uint8Array(),headers:{'Content-Length':'0'}};
  assert.equal((await request(base+THEME_SYNC_WEBHOOK_PATH,emptyStream)).status,401);
  assert.equal((await request(base+THEME_SYNC_WEBHOOK_PATH,{method:'POST',body:'x',headers:{'Content-Length':'1'}})).status,400);
  const minted=await action('set_theme_sync',{mode:'generate_webhook'});
  assert.match(minted.headers.get('Cache-Control'),/no-store/);
  const {webhookKey,plugin}=await minted.json();
  assert.match(webhookKey,/^[a-f0-9]{32}\.[a-f0-9]{64}$/);
  assert.equal(plugin.webhookConfigured,true);
  assert.ok(!(await (await action('get_plugins')).text()).includes(webhookKey.split('.')[0]));
  assert.ok(!(await (await action('get_settings')).text()).includes(webhookKey.split('.')[0]));
  const stored=await DB.prepare("SELECT value FROM settings WHERE key='site_options'").first();
  assert.ok(!stored.value.includes(webhookKey.split('.')[1]));
  assert.equal(await notify(webhookKey,2),'accepted'); // disabled, no outbound theme request
  assert.equal(origin.calls.length,0);
  await action('set_theme_sync',{enabled:true});
  await assert.rejects(notify(webhookKey,2,{now:()=>Date.now()-121_000}),/HTTP 401/);
  await assert.rejects(notify(webhookKey.split('.')[0]+'.'+'0'.repeat(64),2),/HTTP 401/);
  await assert.rejects(notify(webhookKey,2,{request:(url,init)=>request(url,{...init,headers:{...init.headers,'X-Theme-Sync-Build':'3'}})}),/HTTP 401/);
  assert.equal(origin.calls.length,0);
  assert.equal(await notify(webhookKey,2,{request:(url,init)=>request(url,{...init,body:new Uint8Array(),
    headers:{...init.headers,'Content-Length':'0'}})}),'accepted');
  assert.equal((await (await action('get_plugins')).json()).plugins.find(p=>p.id==='theme-sync').active.build,2);
  const count=origin.calls.length;
  assert.equal(await notify(webhookKey,2),'accepted');
  assert.equal(origin.calls.length,count,'the already-applied build does not fetch again');
  await assert.rejects(notify(webhookKey,3),/scheduled sync/); // serving old release doesn't undo state
  origin=mockOrigin(release(b,3));
  const rotation=await (await action('set_theme_sync',{mode:'generate_webhook'})).json();
  assert.notEqual(rotation.webhookKey,webhookKey);
  await assert.rejects(notify(webhookKey,3),/HTTP 401/);
  assert.equal(await notify(rotation.webhookKey,3),'accepted');
  assert.equal((await action('set_theme_sync',{mode:'rollback',expected_active:b,expected_previous:a})).status,200);
  origin=mockOrigin(release('c'.repeat(40),4));
  assert.equal(await notify(rotation.webhookKey,4),'accepted');
  assert.equal(origin.calls.length,0,'rollback pause is respected');
  await action('set_theme_sync',{enabled:true});

  let unblock;
  blockedFetch=new Promise(resolve=>{unblock=resolve});
  let started;
  const entered=new Promise(resolve=>{started=resolve});
  // Wait until a signed request has taken its fresh state and reached the manifest fetch.
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const loc=typeof url==='string'?url:String(url.url??url);
    if (/^http:\/\/(127\.0\.0\.1|localhost)(?::\d+)?\//.test(loc)) return realFetch(url,init);
    if (loc.includes('?build=')) { started(); await blockedFetch; }
    return origin.request(loc.replace(/\?build=\d+$/,''),init);
  });
  const inFlight=notify(rotation.webhookKey,4);
  const rejected=assert.rejects(inFlight,/HTTP 401/);
  await entered;
  assert.equal((await action('set_theme_sync',{mode:'revoke_webhook'})).status,200);
  unblock();
  await rejected;
  await assert.rejects(notify(rotation.webhookKey,4),/HTTP 401/);
  const latest=(await (await action('get_plugins')).json()).plugins.find(p=>p.id==='theme-sync');
  assert.equal(latest.webhookConfigured,false);
  assert.equal(latest.active.build,2);
});
