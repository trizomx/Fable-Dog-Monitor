import { HISTORY_PACKAGE, HISTORY_PACKAGE_URL } from '../advancedHistory/package.js';
import { KOMARI_COMPAT_PACKAGE } from '../komariCompat/package.js';
import { isStorePluginId, parsePluginManifest } from './manifest.js';

export const MAX_CATALOG_BYTES = 32 * 1024;
export const MAX_CATALOG_PACKAGES = 16;
export const MAX_CATALOG_RELEASES_PER_PLUGIN = 8;
export const MAX_PREVIEW_IMAGES = 4;

const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export function previewImagePath(id, file) {
  if (typeof file !== 'string' || file.length > 64 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*\.(?:png|webp)$/.test(file)) return null;
  if (id === HISTORY_PACKAGE.id) return HISTORY_PACKAGE_URL.slice(0, HISTORY_PACKAGE_URL.lastIndexOf('/') + 1) + file;
  return isStorePluginId(id) ? `/plugin-packages/${id}/${file}` : null;
}

function readPreviews(previews, packageIds) {
  if (!Array.isArray(previews) || previews.length > packageIds.size) return null;
  const seen = new Set();
  const result = [];
  for (const entry of previews) {
    if (!exactKeys(entry, ['id','images']) || !packageIds.has(entry.id) || seen.has(entry.id) ||
      !Array.isArray(entry.images) || !entry.images.length || entry.images.length > MAX_PREVIEW_IMAGES) return null;
    seen.add(entry.id);
    const files = new Set();
    const images = [];
    for (const image of entry.images) {
      if (!exactKeys(image, ['file','alt']) || !previewImagePath(entry.id, image.file) ||
        files.has(image.file) || typeof image.alt !== 'string' || image.alt.length > 140 || !image.alt.trim()) return null;
      files.add(image.file);
      images.push({ file: image.file, alt: image.alt.trim() });
    }
    result.push({ id: entry.id, images });
  }
  return result;
}

export function parsePluginCatalog(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_CATALOG_BYTES ||
    new TextEncoder().encode(raw).byteLength > MAX_CATALOG_BYTES) return null;
  try {
    const catalog = JSON.parse(raw);
    if (catalog?.catalog_version === 1) {
      if (!exactKeys(catalog, ['catalog_version','packages'])) return null;
    } else if ([2, 3, 4].includes(catalog?.catalog_version)) {
      if (!exactKeys(catalog, ['catalog_version','packages','previews'])) return null;
    } else return null;
    const versioned = catalog.catalog_version === 4;
    const max = versioned ? MAX_CATALOG_PACKAGES * MAX_CATALOG_RELEASES_PER_PLUGIN : MAX_CATALOG_PACKAGES;
    if (!Array.isArray(catalog.packages) || catalog.packages.length > max) return null;
    const ids = new Set();
    const groups = new Map();
    const packages = [];
    for (const entry of catalog.packages) {
      const manifest = parsePluginManifest(JSON.stringify(entry));
      if (!manifest || (!versioned && ids.has(manifest.id)) ||
          (manifest.id === KOMARI_COMPAT_PACKAGE.id && catalog.catalog_version < 3)) return null;
      const group = groups.get(manifest.id);
      if (group && (group.type !== manifest.type || group.developer !== manifest.developer ||
          group.versions.size >= MAX_CATALOG_RELEASES_PER_PLUGIN || group.versions.has(manifest.version))) return null;
      if (group) group.versions.add(manifest.version);
      else groups.set(manifest.id, { type: manifest.type, developer: manifest.developer, versions: new Set([manifest.version]) });
      ids.add(manifest.id);
      if (ids.size > MAX_CATALOG_PACKAGES) return null;
      packages.push(manifest);
    }
    const previews = readPreviews(catalog.catalog_version === 1 ? [] : catalog.previews, ids);
    return previews ? { packages, previews } : null;
  } catch {
    return null;
  }
}
