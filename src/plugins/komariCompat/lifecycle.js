import { parseAllowlist } from './allowlist.js';
import { getKomariPackage, KOMARI_COMPAT_PACKAGE } from './package.js';
import { AppError, createErrorResponse, createNotFoundResponse, createSuccessResponse } from '../../utils/errors.js';

const KEY = 'plugin:komari-compat:policy';
const BASE = KOMARI_COMPAT_PACKAGE.version;
const disabledPolicy = version => ({ version, enabled: false, allowAnyIp: false, allowlist: [] });
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function getKomariCompat(db) {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY).first();
  if (!row) return null;
  let stored;
  try { stored = JSON.parse(row.value); } catch {}
  const ranges = parseAllowlist(stored?.allowlist);
  if (!ranges || typeof stored?.enabled !== 'boolean' ||
      (stored.allowAnyIp !== undefined && typeof stored.allowAnyIp !== 'boolean')) throw new Error('Invalid Komari compatibility policy');
  // Before pins existed the deployed runtime was exactly this baseline.
  const version = Object.hasOwn(stored, 'version') ? stored.version : BASE;
  return { version, enabled: stored.enabled, allowAnyIp: stored.allowAnyIp === true, allowlist: ranges.map(range => range.entry), ranges };
}

export function komariCompatEntry({ version, enabled, allowAnyIp, allowlist }) {
  const pkg = getKomariPackage(version);
  return { ...(pkg || KOMARI_COMPAT_PACKAGE), version, source: 'built_in', removable: true, enabled: !!pkg && enabled, allowAnyIp, allowlist };
}

export async function installKomariCompat(db, version = BASE) {
  if (!getKomariPackage(version)) return null;
  const policy = disabledPolicy(version);
  const { meta } = await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING')
    .bind(KEY, JSON.stringify(policy)).run();
  return meta.changes ? komariCompatEntry(policy) : null;
}

export async function setKomariVersion(db, expected, next) {
  if (!getKomariPackage(next)) return false;
  const { meta } = await db.prepare(`
    UPDATE settings SET value = json_set(value,'$.version',?)
    WHERE key = ? AND COALESCE(json_extract(value,'$.version'),?) = ?
  `).bind(next, KEY, BASE, expected).run();
  return meta.changes > 0;
}

export async function removeKomariCompat(db) {
  const { meta } = await db.prepare('DELETE FROM settings WHERE key = ?').bind(KEY).run();
  return Boolean(meta.changes);
}

export async function handleSetKomariCompat({ env, data }) {
  const { enabled, allowAnyIp, allowlist } = data;
  if ((enabled === undefined && allowAnyIp === undefined && allowlist === undefined) ||
      (enabled !== undefined && typeof enabled !== 'boolean') ||
      (allowAnyIp !== undefined && typeof allowAnyIp !== 'boolean')) {
    return createErrorResponse(new AppError('pluginInvalidState', 400), false);
  }
  const ranges = allowlist === undefined ? null : parseAllowlist(allowlist);
  if (allowlist !== undefined && !ranges) {
    return createErrorResponse(new AppError('komariInvalidAllowlist', 400), false);
  }
  // Apply only the supplied fields atomically. A stale settings page cannot
  // undo a concurrent enable/disable or re-create an uninstalled plugin.
  const operations = [];
  const values = [];
  if (enabled !== undefined) {
    operations.push("'$.enabled', json(?)");
    values.push(JSON.stringify(enabled));
  }
  if (allowAnyIp !== undefined) {
    operations.push("'$.allowAnyIp', json(?)");
    values.push(JSON.stringify(allowAnyIp));
  }
  if (ranges) {
    operations.push("'$.allowlist', json(?)");
    values.push(JSON.stringify(ranges.map(range => range.entry)));
  }
  const { meta } = await env.DB.prepare(`UPDATE settings SET value = json_set(value, ${operations.join(', ')}) WHERE key = ?`)
    .bind(...values, KEY).run();
  if (!meta.changes) return createNotFoundResponse('pluginNotInstalled');
  return createSuccessResponse({ id: KOMARI_COMPAT_PACKAGE.id }, NO_STORE);
}
