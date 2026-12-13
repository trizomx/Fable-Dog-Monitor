import { THEME_SYNC_MANIFEST, THEME_SYNC_PACKAGE, THEME_SYNC_REPO } from './package.js';
import { loadSiteSettings, saveSiteOptions } from '../../utils/settings.js';
import { AppError, createErrorResponse, createSuccessResponse } from '../../utils/errors.js';

const COMMIT = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const HOOK_ID = /^[a-f0-9]{32}$/;
const HOOK_WINDOW_SECONDS = 120;
export const THEME_SYNC_WEBHOOK_PATH = '/api/plugins/theme-sync/refresh';
const hex = bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
const unhex = value => Uint8Array.from(value.match(/../g), n => parseInt(n, 16));
const hookContext = (id, timestamp, build) => assetEncoder.encode(`fable/theme-sync/webhook/v1\nPOST\n${THEME_SYNC_WEBHOOK_PATH}\n${id}\n${timestamp}\n${build}`);
const hookSecret = async (secret, id) => crypto.subtle.sign('HMAC', await assetSignatureKey(secret, 'sign'), assetEncoder.encode('fable/theme-sync/webhook-key/v1/' + id));
// The caller receives only a scoped derived key. D1 need only store the active key ID.
async function deriveHookKey(secret, id, usage) {
  const bytes = await hookSecret(secret, id);
  return crypto.subtle.importKey('raw', bytes, {name:'HMAC',hash:'SHA-256'}, false, [usage]);
}

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const MAX_INDEX = 256 * 1024;
const MAX_MANIFEST = 4096;
const ASSET_GRACE_PERIOD = 60 * 60 * 1000;
const assetEncoder = new TextEncoder();
const assetName = /^[a-zA-Z0-9._-]+\.(?:m?js|css)$/;
const unavailable = () => new AppError('themeSyncUnavailable', 502);
const conflict = () => new AppError('themeSyncChanged', 409);
const unchanged = Symbol('themeSyncUnchanged');
export const themeSyncUrl = commit => `https://github.com/${THEME_SYNC_REPO}/tree/${commit}`;
const pinnedRaw = (commit, path) => `https://raw.githubusercontent.com/${THEME_SYNC_REPO}/${commit}/${path}`;

const assetSignatureData = (commit, until) => assetEncoder.encode(`fable/theme-sync/asset/v1/${commit}/${until}`);
const assetSignatureKey = (secret, usage) => crypto.subtle.importKey('raw', assetEncoder.encode(secret),
  { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);

export async function themeSyncAssetVersion(commit, secret) {
  if (typeof secret !== 'string' || !secret) throw unavailable();
  const until = (Math.floor(Date.now() / ASSET_GRACE_PERIOD) + 2) * ASSET_GRACE_PERIOD;
  const mac = await crypto.subtle.sign('HMAC', await assetSignatureKey(secret, 'sign'), assetSignatureData(commit, until));
  return `${commit}/${until}/${Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2, '0')).join('')}`;
}

export async function resolveThemeSyncAsset(path, state, secret, now = Date.now()) {
  const hit = /^\/assets\/__theme-sync\/([a-f0-9]{40})\/(\d{13})\/([a-f0-9]{64})\/(.+)$/.exec(path);
  if (!hit || typeof secret !== 'string' || !secret) return null;
  const [, commit, expiry, signature, file] = hit;
  const until = Number(expiry);
  const known = state?.active?.commit === commit || state?.previous?.commit === commit;
  if (!known && (now > until || until > now + 2 * ASSET_GRACE_PERIOD)) return null;
  const bytes = Uint8Array.from(signature.match(/../g), pair => parseInt(pair, 16));
  if (!(await crypto.subtle.verify('HMAC', await assetSignatureKey(secret, 'verify'), bytes,
    assetSignatureData(commit, until)))) return null;
  return { commit, file };
}

export function decodeThemeRelease(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      input.schema !== 1 || typeof input.commit !== 'string' || !COMMIT.test(input.commit) ||
      !Number.isSafeInteger(input.build) || input.build < 1 ||
      typeof input.index_sha256 !== 'string' || !SHA256.test(input.index_sha256) ||
      input.theme_url !== themeSyncUrl(input.commit)) return null;
  return { schema: 1, commit: input.commit, build: input.build, index_sha256: input.index_sha256, theme_url: input.theme_url };
}

export function themeSyncState(value) {
  if (value?.installed !== true) return null;
  const active = decodeThemeRelease(value.active);
  const previous = decodeThemeRelease(value.previous);
  return { installed: true, enabled: value.enabled === true, paused: value.paused === true, active, previous,
    webhookId: typeof value.webhookId === 'string' && HOOK_ID.test(value.webhookId) ? value.webhookId : null };
}

export function themeSyncEntry(state) {
  return { ...THEME_SYNC_PACKAGE, source: 'built_in', removable: true, enabled: state.enabled,
    paused: state.paused, active: state.active, previous: state.previous, manifestUrl: THEME_SYNC_MANIFEST,
    webhookConfigured: Boolean(state.webhookId), webhookPath: THEME_SYNC_WEBHOOK_PATH };
}

async function download(fetcher, url, accept, limit) {
  const response = await fetcher(url, { method: 'GET', redirect: 'manual',
    credentials: 'omit', signal: AbortSignal.timeout(4500), headers: { Accept: accept } });
  if (!response.ok || response.redirected || !response.body ||
      Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel();
    throw unavailable();
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw unavailable();
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function readThemeSyncCandidate(current, fetcher = fetch, minimumBuild = null) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const manifest = decodeThemeRelease(JSON.parse(decoder.decode(await download(
    fetcher, minimumBuild === null ? THEME_SYNC_MANIFEST : THEME_SYNC_MANIFEST + '?build=' + minimumBuild,
    'application/json, text/plain', MAX_MANIFEST))));
  if (!manifest || (minimumBuild !== null && manifest.build < minimumBuild)) throw unavailable();
  if (current && (manifest.build < current.build ||
      (manifest.build === current.build && manifest.commit === current.commit))) return null;
  if (current && manifest.build === current.build) throw unavailable(); // conflicting rerun, never replace in place

  const bytes = await download(fetcher,pinnedRaw(manifest.commit,'index.html'),'text/html, text/plain',MAX_INDEX);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))]
    .map(byte => byte.toString(16).padStart(2,'0')).join('');
  if (digest !== manifest.index_sha256) throw unavailable();
  const html = decoder.decode(bytes);
  const entries = [...new Set([...html.matchAll(/\b(?:src|href)=["']\.?\/?assets\/([^"'?#]+)["']/gi)]
    .map(match => match[1]).filter(value => assetName.test(value)))];
  if (!entries.some(file=>/\.m?js$/.test(file)) || entries.length>20) throw unavailable();
  await Promise.all(entries.map(async file=>{
    const response=await fetcher(pinnedRaw(manifest.commit,'assets/'+file),{
      method:'HEAD',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(4500)
    });
    if (!response.ok || response.redirected) throw unavailable();
  }));
  return manifest;
}

async function change(db, callback) {
  try {
    const options = await saveSiteOptions(db, previous => ({ theme_sync: callback(themeSyncState(previous.theme_sync)) }));
    return themeSyncState(options.theme_sync);
  } catch (e) {
    if(e === unchanged) return null;
    throw e;
  }
}

export const getThemeSync = async db => themeSyncState((await loadSiteSettings(db, { forceRefresh:true })).theme_sync);

export function installThemeSync(db) {
  return change(db,current=>{
    if (current) throw new AppError('pluginAlreadyInstalled',409);
    return themeSyncState({installed:true});
  });
}

export async function removeThemeSync(db) {
  return change(db,current=>{
    if (!current) throw new AppError('pluginNotInstalled',404);
    return null;
  });
}

async function synchronize(db, known, allowPaused, webhook = null) {
  if (!known?.enabled || (known.paused && !allowPaused)) return null;
  const candidate = await readThemeSyncCandidate(known.paused ? null : known.active, fetch, webhook?.build ?? null);
  if (!candidate) return null;
  if (candidate.build < Math.max(known.active?.build ?? 0, known.previous?.build ?? 0)) throw unavailable();
  return change(db,current=>{
    if (!current?.enabled || current.paused !== known.paused ||
        current.active?.commit !== known.active?.commit || current.previous?.commit !== known.previous?.commit ||
        (webhook && current.webhookId !== webhook.id))
      throw unchanged;
    return { ...current, paused:false, active:candidate,
      previous:current.active?.commit === candidate.commit ? current.previous : current.active };
  });
}

export async function refreshScheduledThemeSync(env, siteSettings) {
  return synchronize(env.DB,themeSyncState(siteSettings.theme_sync),false);
}

export async function handleThemeSyncWebhook(request, env) {
  const unauthorized = () => new Response(null,{status:401,headers:NO_STORE});
  if (request.method !== 'POST') return new Response(null,{status:405,headers:{...NO_STORE,Allow:'POST'}});
  // Workers may expose even a zero-length POST as a ReadableStream.
  // The webhook uses signed headers only; never consume or interpret the body.
  const contentLength = request.headers.get('Content-Length');
  if ((contentLength !== null && contentLength !== '0') || new URL(request.url).search)
    return new Response(null,{status:400,headers:NO_STORE});

  const id=request.headers.get('X-Theme-Sync-Key-Id') ?? '';
  const timestamp=request.headers.get('X-Theme-Sync-Timestamp') ?? '';
  const buildText=request.headers.get('X-Theme-Sync-Build') ?? '';
  const signature=request.headers.get('X-Theme-Sync-Signature') ?? '';
  const build=Number(buildText);
  if (!HOOK_ID.test(id) || !/^\d{10}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now()/1000)-Number(timestamp)) > HOOK_WINDOW_SECONDS ||
      !/^[1-9]\d{0,14}$/.test(buildText) || !Number.isSafeInteger(build) ||
      !SHA256.test(signature)) return unauthorized();
  try {
    const cached=await loadSiteSettings(env.DB);
    if (!cached.jwt_secret) return unauthorized();
    const key=await deriveHookKey(cached.jwt_secret,id,'verify');
    if (!await crypto.subtle.verify('HMAC',key,unhex(signature),hookContext(id,timestamp,buildText))) return unauthorized();

    // A previously valid key must not survive rotation/revocation in another isolate.
    const fresh=await loadSiteSettings(env.DB,{requireFresh:true});
    const known=themeSyncState(fresh.theme_sync);
    if (fresh.jwt_secret !== cached.jwt_secret || known?.webhookId !== id) return unauthorized();
    if (!known.enabled || known.paused || (known.active?.build ?? 0) >= build)
      return createSuccessResponse({updated:false},NO_STORE);
    const next=await synchronize(env.DB,known,false,{id,build});
    if (!next) {
      const latest=themeSyncState((await loadSiteSettings(env.DB,{requireFresh:true})).theme_sync);
      if (latest?.webhookId !== id) return unauthorized();
      if (latest.enabled && !latest.paused && (latest.active?.build ?? 0) < build)
        return new Response(null,{status:409,headers:NO_STORE});
    }
    return createSuccessResponse({updated:!!next},NO_STORE);
  } catch {
    return new Response(null,{status:502,headers:NO_STORE});
  }
}

export async function handleThemeSyncAction({env,data}) {
  try {
    if (typeof data.enabled === 'boolean' && data.mode === undefined) {
      const saved=await change(env.DB,current=>{
        if (!current) throw new AppError('pluginNotInstalled',404);
        return { ...current, enabled:data.enabled, paused:false };
      });
      return createSuccessResponse({plugin:themeSyncEntry(saved)},NO_STORE);
    }
    const settings=await loadSiteSettings(env.DB,{requireFresh:true});
    const known=themeSyncState(settings.theme_sync);
    if (!known) throw new AppError('pluginNotInstalled',404);
    if (data.mode === 'generate_webhook' || data.mode === 'revoke_webhook') {
      const id=data.mode === 'generate_webhook' ? hex(crypto.getRandomValues(new Uint8Array(16))) : null;
      const secret=id ? id + '.' + hex(await hookSecret(settings.jwt_secret,id)) : null;
      const saved=await change(env.DB,current=>{
        if (!current || current.webhookId !== known.webhookId) throw conflict();
        return { ...current, webhookId:id };
      });
      return createSuccessResponse({plugin:themeSyncEntry(saved), ...(secret && {webhookKey:secret})},NO_STORE);
    }
    if (data.mode === 'sync') {
      if (!known.enabled) throw new AppError('themeSyncDisabled',409);
      const next=await synchronize(env.DB,known,true);
      return createSuccessResponse({plugin:themeSyncEntry(next??known),unchanged:!next},NO_STORE);
    }
    if (data.mode === 'rollback') {
      const saved=await change(env.DB,current=>{
        if (!current?.enabled || current.paused || !current.active || !current.previous ||
            current.previous.build >= current.active.build ||
            current.active.commit !== known.active?.commit || current.previous.commit !== known.previous?.commit ||
            data.expected_active !== current.active.commit || data.expected_previous !== current.previous.commit) throw conflict();
        return { ...current, paused:true, active:current.previous, previous:current.active };
      });
      return createSuccessResponse({plugin:themeSyncEntry(saved)},NO_STORE);
    }
    throw new AppError('pluginInvalidState',400);
  } catch (e) {
    return createErrorResponse(e instanceof AppError ? e : unavailable(),false);
  }
}
