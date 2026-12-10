// One audited, bundled runtime. This descriptor contains no executable code or site data.
export const HISTORY_PACKAGE = Object.freeze({
  manifest_version: 1,
  id: 'advanced_history',
  name: 'Uptime and 30-day history',
  developer: 'Fable Dog Monitor',
  version: '0.1.0',
  description: 'Server uptime for 1, 7 and 30 days, and up to 30 days of metric history.',
  type: 'bundled_runtime',
  config: Object.freeze({})
});
export const HISTORY_PACKAGE_FILE = `advanced-history-${HISTORY_PACKAGE.version}.json`;
export const HISTORY_PACKAGE_URL = `/plugin-packages/advanced-history/${HISTORY_PACKAGE_FILE}`;
// Keep this baseline and its runtime when later versions are shipped.
export const HISTORY_PACKAGES = Object.freeze([HISTORY_PACKAGE]);
export const getHistoryPackage = version => HISTORY_PACKAGES.find(pkg => pkg.version === version);

// Reject unknown fields/versions and all runtime parameters. Key ordering and indentation
// are immaterial. Always return host-owned metadata, never user-supplied runtime dispatch.
export function matchesHistoryPackage(value) {
  const pkg = getHistoryPackage(value?.version);
  return pkg && value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === Object.keys(pkg).length
    && Object.keys(pkg).every(key => Object.hasOwn(value, key) && (key === 'config'
      ? value.config !== null && typeof value.config === 'object' && !Array.isArray(value.config)
        && Object.keys(value.config).length === 0
      : value[key] === pkg[key])) ? pkg : null;
}
