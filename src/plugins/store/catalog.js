import { createSuccessResponse } from '../../utils/errors.js';
import { parsePluginManifest } from './manifest.js';

export const CATALOG_REPO = 'trizomx/Fable-Dog-Monitor';
export const CATALOG_ASSET = '/plugin-packages/catalog-v1.json';
export const CATALOG_URL = `https://raw.githubusercontent.com/${CATALOG_REPO}/refs/heads/main/public${CATALOG_ASSET}`;
export const MAX_CATALOG_BYTES = 32 * 1024;
export const MAX_CATALOG_PACKAGES = 16;
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export function parsePluginCatalog(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_CATALOG_BYTES ||
    new TextEncoder().encode(raw).byteLength > MAX_CATALOG_BYTES) return null;
  try {
    const catalog = JSON.parse(raw);
    if (catalog?.catalog_version !== 1 || Object.keys(catalog).length !== 2 ||
      !Object.hasOwn(catalog, 'packages') || !Array.isArray(catalog.packages) ||
      catalog.packages.length > MAX_CATALOG_PACKAGES) return null;
    const ids = new Set();
    const packages = [];
    for (const entry of catalog.packages) {
      const manifest = parsePluginManifest(JSON.stringify(entry));
      if (!manifest || ids.has(manifest.id)) return null;
      ids.add(manifest.id);
      packages.push(manifest);
    }
    return packages;
  } catch {
    return null;
  }
}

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
    const packages = parsePluginCatalog(text + decoder.decode());
    if (!packages) throw new Error('Invalid catalog');
    return packages;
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
    const packages = await unpackCatalog(await fetch(CATALOG_URL, {
      method: 'GET',
      headers: { Accept: 'application/json, text/plain' },
      // Workerd only supports manual/follow. The non-2xx response is rejected above.
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(4500)
    }));
    return createSuccessResponse({ packages, source: 'github' }, NO_STORE);
  } catch {
    try {
      const packages = await unpackCatalog(await env.ASSETS.fetch(new Request('https://static.invalid' + CATALOG_ASSET)));
      return createSuccessResponse({ packages, source: 'bundled' }, NO_STORE);
    } catch {
      return Response.json({ error: 'pluginCatalogUnavailable', code: 502 }, { status: 502, headers: NO_STORE });
    }
  }
}
