import { THEME_SYNC_PACKAGE } from "../themeSync/package.js";
import { createSuccessResponse } from '../../utils/errors.js';
import { MAX_CATALOG_BYTES, parsePluginCatalog } from './catalog-schema.js';

export const CATALOG_REPO = 'trizomx/Fable-Dog-Monitor';
export const CATALOG_ASSET_V1 = '/plugin-packages/catalog-v1.json';
export const CATALOG_ASSET_V2 = '/plugin-packages/catalog-v2.json';
export const CATALOG_ASSET = '/plugin-packages/catalog-v3.json';
export const CATALOG_URL = `https://raw.githubusercontent.com/${CATALOG_REPO}/refs/heads/main/public${CATALOG_ASSET}`;
export const CATALOG_VERSIONED_ASSET = '/plugin-packages/catalog-v4.json';
export const CATALOG_VERSIONED_URL = `https://raw.githubusercontent.com/${CATALOG_REPO}/refs/heads/main/public${CATALOG_VERSIONED_ASSET}`;
const NO_STORE = { 'Cache-Control': 'private, no-store' };

async function unpackCatalog(response, expectedSchema) {
  if (!response.ok || response.redirected ||
    !/^(?:application\/json|text\/plain)(?:\s*;|$)/i.test(response.headers.get('Content-Type') || '') ||
    Number(response.headers.get('Content-Length')) > MAX_CATALOG_BYTES || !response.body) {
    await response.body?.cancel();
    throw new Error('Invalid catalog response');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let count = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > MAX_CATALOG_BYTES) throw new Error('Catalog too large');
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    // Keep each compatibility URL pinned to its schema. A remote rewrite of
    // an old catalogue URL must not change the capability of legacy clients.
    if (expectedSchema === 4 && JSON.parse(text)?.catalog_version !== 4) throw new Error('Invalid catalogue version');
    if (expectedSchema === 3 && JSON.parse(text)?.catalog_version === 4) throw new Error('Invalid catalogue version');
    const catalog = parsePluginCatalog(text);
    if (!catalog) throw new Error('Invalid catalog');
    return catalog;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

// The admin request never supplies a URL. Catalog entries cannot request further network access.
export async function loadPluginCatalog(env, versioned = false) {
  const [url, asset, schema] = versioned
    ? [CATALOG_VERSIONED_URL, CATALOG_VERSIONED_ASSET, 4]
    : [CATALOG_URL, CATALOG_ASSET, 3];
  try {
    const catalog = await unpackCatalog(await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json, text/plain' },
      // Workerd only supports manual/follow. The non-2xx response is rejected above.
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(4500)
    }), schema);
    return { ...catalog, source: 'github', ...(versioned ? { catalog_version: schema } : {}) };
  } catch {
    try {
      const catalog = await unpackCatalog(await env.ASSETS.fetch(new Request('https://static.invalid' + asset)), schema);
      return { ...catalog, source: 'bundled', ...(versioned ? { catalog_version: schema } : {}) };
    } catch {
      return null;
    }
  }
}

export async function handleGetPluginCatalog({ env, data }) {
  const catalog = await loadPluginCatalog(env, data?.catalog_version === 4);
  return catalog ? createSuccessResponse(data?.include_bundled_theme_sync === true
    ? { ...catalog, packages: [...catalog.packages, THEME_SYNC_PACKAGE] }
    : catalog, NO_STORE)
    : Response.json({ error: 'pluginCatalogUnavailable', code: 502 }, { status: 502, headers: NO_STORE });
}
