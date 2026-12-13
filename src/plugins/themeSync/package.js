export const THEME_SYNC_REPO = 'trizomx/Fable-Dog-Monitor';
export const THEME_SYNC_MANIFEST = `https://raw.githubusercontent.com/${THEME_SYNC_REPO}/refs/heads/dist/theme-release.json`;
export const THEME_SYNC_PACKAGE = Object.freeze({
  manifest_version: 1, id: 'theme-sync', name: '主题同步', developer: 'Fable Dog Monitor',
  version: '0.1.0', description: '从 Fable 官方仓库的发布清单同步自定义主题，支持回退。',
  type: 'bundled_runtime', config: Object.freeze({})
});
export function matchesThemeSyncPackage(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(THEME_SYNC_PACKAGE).length &&
    Object.entries(THEME_SYNC_PACKAGE).every(([key, expected]) => key === 'config' ?
      value.config && typeof value.config === 'object' && !Array.isArray(value.config) &&
      Object.keys(value.config).length === 0 : value[key] === expected)
    ? THEME_SYNC_PACKAGE : null;
}
