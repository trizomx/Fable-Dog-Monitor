import { THEME_SYNC_PACKAGE } from "../themeSync/package.js";
import { getThemeSync, installThemeSync, removeThemeSync, themeSyncEntry } from "../themeSync/index.js";
import { SERVICE_LINKS_PACKAGE } from '../serviceLinks/package.js';
import { getServiceLinks, serviceLinksEntry, installServiceLinks, removeServiceLinks } from '../serviceLinks/index.js';
import { hasHistoryRuntime, historyCapabilities } from '../advancedHistory/index.js';
import { AppError, createBadRequestResponse, createErrorResponse, createNotFoundResponse, createSuccessResponse } from '../../utils/errors.js';
import { getHistoryInstallation, reinstallHistory, setHistoryVersion, uninstallHistory } from '../advancedHistory/lifecycle.js';
import { getHistoryPackage, HISTORY_PACKAGE } from '../advancedHistory/package.js';
import { KOMARI_COMPAT_PACKAGE } from '../komariCompat/package.js';
import { hasKomariRuntime } from '../komariCompat/nodes.js';
import { getKomariCompat, komariCompatEntry, installKomariCompat, removeKomariCompat, setKomariVersion } from '../komariCompat/lifecycle.js';
import { loadPluginCatalog } from './catalog.js';
import { ANNOUNCEMENT_TYPE, isPluginVersion, isStorePluginId, MAX_IMPORTED_PLUGINS, parsePluginManifest } from './manifest.js';

const STORE_KEY_PREFIX = 'plugin:manifest:';
const STORE_KEYS = STORE_KEY_PREFIX + '*';
const NO_STORE = { 'Cache-Control': 'private, no-store' };

async function listImportedPlugins(db) {
  const { results } = await db.prepare(
    'SELECT key, value FROM settings WHERE key GLOB ? ORDER BY key LIMIT ?'
  ).bind(STORE_KEYS, MAX_IMPORTED_PLUGINS).all();
  return results.flatMap(row => {
    try {
      const stored = JSON.parse(row.value);
      const manifest = parsePluginManifest(JSON.stringify(stored.manifest));
      if (manifest?.type !== ANNOUNCEMENT_TYPE || row.key !== STORE_KEY_PREFIX + manifest.id) return [];
      return [{ ...manifest, source: 'imported', enabled: stored.enabled === true, ...(stored.store_managed === true ? { store_managed: true } : {}) }];
    } catch {
      return [];
    }
  });
}

export async function getPublicSiteNotices(db) {
  return (await listImportedPlugins(db))
    .filter(plugin => plugin.enabled)
    .map(({ id, name, config: { level, message } }) => ({ id, title: name, level, message }));
}

function historyEntry(enabled, version = HISTORY_PACKAGE.version) {
  return { ...(getHistoryPackage(version) || HISTORY_PACKAGE), version, source: 'built_in', removable: true, enabled };
}

export async function handleGetPlugins({ env }) {
  const [{ installed, enabled, version }, komari, imported, links, themeSync] = await Promise.all([
    getHistoryInstallation(env.DB), getKomariCompat(env.DB), listImportedPlugins(env.DB), getServiceLinks(env.DB), getThemeSync(env.DB)
  ]);
  return createSuccessResponse({
    advanced_history: historyCapabilities(enabled, version), // Preserves the first admin panel's capability contract.
    plugins: [...(installed ? [historyEntry(enabled, version)] : []), ...(komari ? [komariCompatEntry(komari)] : []), ...(links ? [serviceLinksEntry(links)] : []), ...(themeSync ? [themeSyncEntry(themeSync)] : []), ...imported]
  }, NO_STORE);
}

export async function handleInstallPlugin({ env, data }) {
  const manifest = parsePluginManifest(data.manifest);
  if (!manifest) return createBadRequestResponse('pluginInvalidManifest');
  return installPlugin(env, manifest);
}

async function installPlugin(env, manifest, storeManaged = false) {
  if (!runtimeAvailable(manifest)) return mutationError('pluginVersionUnavailable', 404);
  if (manifest.id === HISTORY_PACKAGE.id) {
    if (!await reinstallHistory(env.DB, manifest.version)) return createErrorResponse(new AppError('pluginAlreadyInstalled', 409), false);
    return createSuccessResponse({ plugin: historyEntry(false, manifest.version) }, NO_STORE);
  }
  if (manifest.id === KOMARI_COMPAT_PACKAGE.id) {
    const plugin = await installKomariCompat(env.DB, manifest.version);
    if (!plugin) return createErrorResponse(new AppError('pluginAlreadyInstalled', 409), false);
    return createSuccessResponse({ plugin }, NO_STORE);
  }
  if (manifest.id === SERVICE_LINKS_PACKAGE.id) {
    const plugin = await installServiceLinks(env.DB);
    return plugin ? createSuccessResponse({ plugin }, NO_STORE) : mutationError('pluginAlreadyInstalled', 409);
  }
  if (manifest.id === THEME_SYNC_PACKAGE.id) {
    return themeSyncMutation(async () => ({ plugin: themeSyncEntry(await installThemeSync(env.DB)) }));
  }
  const key = STORE_KEY_PREFIX + manifest.id;
  const provenance = storeManaged ? { store_managed: true, store_developer: manifest.developer } : {};
  const result = await env.DB.prepare(
    `INSERT INTO settings (key, value)
     SELECT ?, ? WHERE (SELECT COUNT(*) FROM settings WHERE key GLOB ?) < ?
     ON CONFLICT(key) DO NOTHING`
  ).bind(key, JSON.stringify({ manifest, enabled: false, ...provenance }), STORE_KEYS, MAX_IMPORTED_PLUGINS).run();
  if (!result.meta.changes) {
    const existing = await env.DB.prepare('SELECT key FROM settings WHERE key = ?').bind(key).first();
    return createErrorResponse(new AppError(existing ? 'pluginAlreadyInstalled' : 'pluginStoreFull', 409), false);
  }
  return createSuccessResponse({ plugin: { ...manifest, source: 'imported', enabled: false, ...(storeManaged ? { store_managed: true } : {}) } }, NO_STORE);
}

const mutationError = (message, status) => createErrorResponse(new AppError(message, status), false);
async function themeSyncMutation(action) {
  try { return createSuccessResponse(await action(), NO_STORE); }
  catch (error) { return createErrorResponse(error, false); }
}
const validId = id => id === HISTORY_PACKAGE.id || isStorePluginId(id);
const runtimeAvailable = manifest => manifest.id === HISTORY_PACKAGE.id ? hasHistoryRuntime(manifest.version)
  : manifest.id === KOMARI_COMPAT_PACKAGE.id ? hasKomariRuntime(manifest.version)
  : manifest.id === SERVICE_LINKS_PACKAGE.id ? manifest.version === SERVICE_LINKS_PACKAGE.version
  : manifest.id === THEME_SYNC_PACKAGE.id ? manifest.version === THEME_SYNC_PACKAGE.version
  : manifest.type === ANNOUNCEMENT_TYPE;

async function selectedCatalogRelease(env, data) {
  if (!validId(data.id) || !isPluginVersion(data.version)) return { error: mutationError('pluginInvalidState', 400) };
  if (data.id === THEME_SYNC_PACKAGE.id) {
    const packageSnapshot = parsePluginManifest(data.manifest);
    return data.version === THEME_SYNC_PACKAGE.version && packageSnapshot === THEME_SYNC_PACKAGE
      ? { manifest: THEME_SYNC_PACKAGE } : { error: mutationError('pluginVersionChanged',409) };
  }
  const catalog = await loadPluginCatalog(env, true);
  if (!catalog) return { error: mutationError('pluginCatalogUnavailable', 502) };
  const manifest = catalog.packages.find(pkg => pkg.id === data.id && pkg.version === data.version);
  if (!manifest || !runtimeAvailable(manifest)) return { error: mutationError('pluginVersionUnavailable', 404) };
  // Confirm the exact manifest that the user previewed, not just its version.
  // The remote source cannot silently replace a version between preview and click.
  const snapshot = parsePluginManifest(data.manifest);
  if (!snapshot || JSON.stringify(snapshot) !== JSON.stringify(manifest)) {
    return { error: mutationError('pluginVersionChanged', 409) };
  }
  return { manifest };
}

export async function handleInstallStorePlugin({ env, data }) {
  const { manifest, error } = await selectedCatalogRelease(env, data);
  return error || installPlugin(env, manifest, true);
}

export async function handleSetPluginVersion({ env, data }) {
  if (!isPluginVersion(data.expected_version)) return mutationError('pluginInvalidState', 400);
  const { manifest, error } = await selectedCatalogRelease(env, data);
  if (error) return error;
  const db = env.DB;
  const { id, version } = manifest;
  const expected = data.expected_version;
  if (id === THEME_SYNC_PACKAGE.id) {
    const current = await getThemeSync(db);
    return current && expected === THEME_SYNC_PACKAGE.version
      ? createSuccessResponse({ id, version, unchanged:true },NO_STORE)
      : mutationError('pluginVersionChanged',409);
  }
  if (id === SERVICE_LINKS_PACKAGE.id) {
    const current = await getServiceLinks(db);
    if (!current) return createNotFoundResponse('pluginNotInstalled');
    return current.version === expected && version === expected
      ? createSuccessResponse({ id, version, unchanged: true }, NO_STORE)
      : mutationError('pluginVersionChanged', 409);
  }
  let changed;
  if (id === HISTORY_PACKAGE.id || id === KOMARI_COMPAT_PACKAGE.id) {
    const history = id === HISTORY_PACKAGE.id;
    const current = history ? await getHistoryInstallation(db) : await getKomariCompat(db);
    if (!current || current.installed === false) return createNotFoundResponse('pluginNotInstalled');
    if (current.version !== expected) return mutationError('pluginVersionChanged', 409);
    if (version === expected) return createSuccessResponse({ id, version, unchanged: true }, NO_STORE);
    changed = await (history ? setHistoryVersion : setKomariVersion)(db, expected, version);
  } else {
    const key = STORE_KEY_PREFIX + id;
    const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
    if (!row) return createNotFoundResponse('pluginNotInstalled');
    let stored;
    try { stored = JSON.parse(row.value); } catch {}
    const current = parsePluginManifest(JSON.stringify(stored?.manifest));
    if (stored?.store_managed !== true || !current || current.type !== ANNOUNCEMENT_TYPE ||
        current.id !== id || stored.store_developer !== manifest.developer || current.developer !== manifest.developer) {
      return mutationError('pluginNotStoreManaged', 409);
    }
    if (current.version !== expected) return mutationError('pluginVersionChanged', 409);
    if (version === expected) return createSuccessResponse({ id, version, unchanged: true }, NO_STORE);
    // The only imported runtime is a plain announcement: message and level
    // are release content, not user-configured settings. Replace the release
    // but leave the enclosing installation (including enabled) intact.
    const { meta } = await db.prepare(`
      UPDATE settings SET value = json_set(value, '$.manifest', json(?)) WHERE key = ?
         AND json_extract(value, '$.manifest.version') = ?
         AND json_extract(value, '$.store_managed') = 1
         AND json_extract(value, '$.store_developer') = ?
    `).bind(JSON.stringify(manifest), key, expected, manifest.developer).run();
    changed = Boolean(meta.changes);
  }
  return changed ? createSuccessResponse({ id, version }, NO_STORE) : mutationError('pluginVersionChanged', 409);
}

export async function handleSetImportedPlugin({ env, data }) {
  if (!isStorePluginId(data.id) || typeof data.enabled !== 'boolean') return createBadRequestResponse('pluginInvalidState');
  const result = await env.DB.prepare(
    "UPDATE settings SET value = json_set(value, '$.enabled', json(?)) WHERE key = ?"
  ).bind(String(data.enabled), STORE_KEY_PREFIX + data.id).run();
  if (!result.meta.changes) return createNotFoundResponse('pluginNotInstalled');
  return createSuccessResponse({ id: data.id, enabled: data.enabled }, NO_STORE);
}

export async function handleRemovePlugin({ env, data }) {
  if (data.id === HISTORY_PACKAGE.id) {
    if (!await uninstallHistory(env.DB)) return createNotFoundResponse('pluginNotInstalled');
    return createSuccessResponse({ id: HISTORY_PACKAGE.id }, NO_STORE);
  }
  if (data.id === KOMARI_COMPAT_PACKAGE.id) {
    if (!await removeKomariCompat(env.DB)) return createNotFoundResponse('pluginNotInstalled');
    return createSuccessResponse({ id: KOMARI_COMPAT_PACKAGE.id }, NO_STORE);
  }
  if (data.id === SERVICE_LINKS_PACKAGE.id) {
    if (!await removeServiceLinks(env.DB)) return createNotFoundResponse('pluginNotInstalled');
    return createSuccessResponse({ id: SERVICE_LINKS_PACKAGE.id }, NO_STORE);
  }
  if (data.id === THEME_SYNC_PACKAGE.id) {
    return themeSyncMutation(async () => {
      await removeThemeSync(env.DB);
      return { id: data.id };
    });
  }
  if (!isStorePluginId(data.id)) return createBadRequestResponse('pluginInvalidState');
  const result = await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(STORE_KEY_PREFIX + data.id).run();
  if (!result.meta.changes) return createNotFoundResponse('pluginNotInstalled');
  return createSuccessResponse({ id: data.id }, NO_STORE);
}
