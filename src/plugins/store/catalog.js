import { createSuccessResponse } from '../../utils/errors.js';
import { MAX_CATALOG_BYTES, parsePluginCatalog } from './catalog-schema.js';

export const CATALOG_REPO = 'trizomx/Fable-Dog-Monitor';
export const CATALOG_ASSET_V1 = '/plugin-packages/catalog-v1.json';
export const CATALOG_ASSET_V2 = '/plugin-packages/catalog-v2.json';
export const CATALOG_ASSET = '/plugin-packages/catalog-v3.json';
export const CATALOG_URL = `https://raw.githubusercontent.com/${CATALOG_REPO}/refs/heads/main/public${CATALOG_ASSET}`;
const NO_STORE = { 'Cache-Control': 'private, no-store' };

async function unpackCatalog(response) {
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
    const catalog = parsePluginCatalog(text + decoder.decode());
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
export async function handleGetPluginCatalog({ env }) {
  try {
    const catalog = await unpackCatalog(await fetch(CATALOG_URL, {
      method: 'GET',
      headers: { Accept: 'application/json, text/plain' },
      // Workerd only supports manual/follow. The non-2xx response is rejected above.
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(4500)
    }));
    return createSuccessResponse({ ...catalog, source: 'github' }, NO_STORE);
  } catch {
    try {
      const catalog = await unpackCatalog(await env.ASSETS.fetch(new Request('https://static.invalid' + CATALOG_ASSET)));
      return createSuccessResponse({ ...catalog, source: 'bundled' }, NO_STORE);
    } catch {
      return Response.json({ error: 'pluginCatalogUnavailable', code: 502 }, { status: 502, headers: NO_STORE });
    }
  }
}
