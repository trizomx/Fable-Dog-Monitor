// These constants are shared with the offline manifest parser and admin UI.
export const KOMARI_BASE_PATH = '/compat/komari';
export const KOMARI_NODES_PATH = KOMARI_BASE_PATH + '/api/nodes';
export const KOMARI_COMPAT_PACKAGE = Object.freeze({
  manifest_version: 1,
  id: 'komari-compat',
  name: 'Komari nodes compatibility',
  developer: 'Fable Dog Monitor',
  version: '0.1.0',
  description: 'Public node metadata in the Komari 1.6.2 format on a separate, IP-allowlisted endpoint.',
  type: 'bundled_runtime',
  config: Object.freeze({})
});
export const KOMARI_MODEL_URL = 'https://github.com/komari-monitor/komari/blob/ae1ae2a2e2df78dfdc262639f6d20734fd9dacbb/database/models/models.go#L11-L45';
export const KOMARI_MAX_ALLOWLIST = 64;
export const KOMARI_PACKAGES = Object.freeze([KOMARI_COMPAT_PACKAGE]);
export const getKomariPackage = version => KOMARI_PACKAGES.find(pkg => pkg.version === version);

export function matchesKomariCompatPackage(value) {
  const pkg = getKomariPackage(value?.version);
  if (!pkg) return null;
  const keys = Object.keys(pkg);
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key) && (key === 'config'
      ? value.config && typeof value.config === 'object' && !Array.isArray(value.config) && Object.keys(value.config).length === 0
      : value[key] === pkg[key])) ? pkg : null;
}
