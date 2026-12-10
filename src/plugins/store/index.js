import { historyCapabilities } from '../advancedHistory/index.js';
import { AppError, createBadRequestResponse, createErrorResponse, createNotFoundResponse, createSuccessResponse } from '../../utils/errors.js';
import { getHistoryInstallation, reinstallHistory, uninstallHistory } from '../advancedHistory/lifecycle.js';
import { HISTORY_PACKAGE } from '../advancedHistory/package.js';
import { KOMARI_COMPAT_PACKAGE } from '../komariCompat/package.js';
import { getKomariCompat, komariCompatEntry, installKomariCompat, removeKomariCompat } from '../komariCompat/lifecycle.js';
import { ANNOUNCEMENT_TYPE, isStorePluginId, MAX_IMPORTED_PLUGINS, parsePluginManifest } from './manifest.js';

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
      return [{ ...manifest, source: 'imported', enabled: stored.enabled === true }];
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

function historyEntry(enabled) {
  return { ...HISTORY_PACKAGE, source: 'built_in', removable: true, enabled };
}

export async function handleGetPlugins({ env }) {
  const [{ installed, enabled }, komari, imported] = await Promise.all([
    getHistoryInstallation(env.DB), getKomariCompat(env.DB), listImportedPlugins(env.DB)
  ]);
  return createSuccessResponse({
    advanced_history: historyCapabilities(enabled), // Preserves the first admin panel's capability contract.
    plugins: [...(installed ? [historyEntry(enabled)] : []), ...(komari ? [komariCompatEntry(komari)] : []), ...imported]
  }, NO_STORE);
}

export async function handleInstallPlugin({ env, data }) {
  const manifest = parsePluginManifest(data.manifest);
  if (!manifest) return createBadRequestResponse('pluginInvalidManifest');
  if (manifest.id === HISTORY_PACKAGE.id) {
    if (!await reinstallHistory(env.DB)) return createErrorResponse(new AppError('pluginAlreadyInstalled', 409), false);
    return createSuccessResponse({ plugin: historyEntry(false) }, NO_STORE);
  }
  if (manifest.id === KOMARI_COMPAT_PACKAGE.id) {
    const plugin = await installKomariCompat(env.DB);
    if (!plugin) return createErrorResponse(new AppError('pluginAlreadyInstalled', 409), false);
    return createSuccessResponse({ plugin }, NO_STORE);
  }
  const key = STORE_KEY_PREFIX + manifest.id;
  const result = await env.DB.prepare(
    `INSERT INTO settings (key, value)
     SELECT ?, ? WHERE (SELECT COUNT(*) FROM settings WHERE key GLOB ?) < ?
     ON CONFLICT(key) DO NOTHING`
  ).bind(key, JSON.stringify({ manifest, enabled: false }), STORE_KEYS, MAX_IMPORTED_PLUGINS).run();
  if (!result.meta.changes) {
    const existing = await env.DB.prepare('SELECT key FROM settings WHERE key = ?').bind(key).first();
    return createErrorResponse(new AppError(existing ? 'pluginAlreadyInstalled' : 'pluginStoreFull', 409), false);
  }
  return createSuccessResponse({ plugin: { ...manifest, source: 'imported', enabled: false } }, NO_STORE);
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
  if (!isStorePluginId(data.id)) return createBadRequestResponse('pluginInvalidState');
  const result = await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(STORE_KEY_PREFIX + data.id).run();
  if (!result.meta.changes) return createNotFoundResponse('pluginNotInstalled');
  return createSuccessResponse({ id: data.id }, NO_STORE);
}
