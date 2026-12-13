import { THEME_SYNC_PACKAGE, matchesThemeSyncPackage } from "../themeSync/package.js";
// Version 1 describes content for a bundled runtime. A manifest cannot load code or remote assets.
import { SERVICE_LINKS_PACKAGE, matchesServiceLinksPackage } from '../serviceLinks/package.js';
import { HISTORY_PACKAGE, matchesHistoryPackage } from '../advancedHistory/package.js';
import { KOMARI_COMPAT_PACKAGE, matchesKomariCompatPackage } from '../komariCompat/package.js';

export const MAX_MANIFEST_BYTES = 8192;
export const MAX_IMPORTED_PLUGINS = 16;
export const ANNOUNCEMENT_TYPE = 'site_announcement';
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
export const isPluginVersion = value => typeof value === 'string' && VERSION.test(value);
const validKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const text = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;

export function isStorePluginId(id) {
  return typeof id === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) && id.length <= 48;
}

export function parsePluginManifest(input) {
  if (typeof input !== 'string' || input.length > MAX_MANIFEST_BYTES
    || new TextEncoder().encode(input).byteLength > MAX_MANIFEST_BYTES) return null;
  try {
    const value = JSON.parse(input);
    const bundled = matchesHistoryPackage(value) || matchesKomariCompatPackage(value) || matchesServiceLinksPackage(value) || matchesThemeSyncPackage(value);
    if (bundled) return bundled;
    if (!validKeys(value, ['manifest_version','id','name','developer','version','description','type','config'])
      || value.manifest_version !== 1 || !isStorePluginId(value.id)
      || value.id === KOMARI_COMPAT_PACKAGE.id || value.id === HISTORY_PACKAGE.id || value.id === SERVICE_LINKS_PACKAGE.id || value.id === THEME_SYNC_PACKAGE.id
      || !text(value.name,80) || !text(value.developer,80) || !text(value.description,600)
      || typeof value.version !== 'string' || !isPluginVersion(value.version.replace(/^v/, ''))
      || value.type !== ANNOUNCEMENT_TYPE || !validKeys(value.config, ['level','message'])
      || !['info','warning'].includes(value.config.level) || !text(value.config.message,600)) return null;
    return {
      manifest_version: 1,
      id: value.id,
      name: value.name.trim(),
      developer: value.developer.trim(),
      version: value.version.replace(/^v/, ''),
      description: value.description.trim(),
      type: ANNOUNCEMENT_TYPE,
      config: { level: value.config.level, message: value.config.message.trim() }
    };
  } catch {
    return null;
  }
}
