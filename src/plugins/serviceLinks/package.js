export const SERVICE_LINKS_PACKAGE = Object.freeze({
  manifest_version: 1,
  id: 'service-links',
  name: '链路卡片',
  developer: 'Fable Dog Monitor',
  version: '0.1.0',
  description: '在 Fable 哪吒主题的「服务」中显示所选节点的链路卡片。需要启用 Komari 兼容插件。',
  type: 'bundled_runtime',
  config: Object.freeze({})
});

export const SERVICE_LINKS_PACKAGE_URL = '/plugin-packages/service-links/service-links-0.1.0.json';

export function matchesServiceLinksPackage(value) {
  const pkg = SERVICE_LINKS_PACKAGE;
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === Object.keys(pkg).length
    && Object.keys(pkg).every(key => Object.hasOwn(value, key) && (key === 'config'
      ? value.config && typeof value.config === 'object' && !Array.isArray(value.config) && Object.keys(value.config).length === 0
      : value[key] === pkg[key])) ? pkg : null;
}
