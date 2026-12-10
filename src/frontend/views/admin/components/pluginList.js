const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

export function filterAndSortPlugins(plugins, { query, status, sort, nameOf, descriptionOf }) {
  const needle = query.trim().normalize('NFKC').toLocaleLowerCase();
  const rows = plugins.filter(plugin => {
    if (status === 'enabled' && !plugin.enabled) return false;
    if (status === 'disabled' && plugin.enabled) return false;
    return !needle || [nameOf(plugin), descriptionOf(plugin), plugin.developer, plugin.id, 'v' + plugin.version]
      .some(value => String(value ?? '').normalize('NFKC').toLocaleLowerCase().includes(needle));
  });
  if (sort === 'name') rows.sort((a, b) => collator.compare(nameOf(a), nameOf(b)));
  if (sort === 'version') rows.sort((a, b) => collator.compare(b.version, a.version));
  return rows;
}

// Older hosts omit removable for built-ins; never advertise deletion on those deployments.
export const canRemovePlugin = plugin => plugin?.source === 'imported'
  || (plugin?.source === 'built_in' && plugin.removable === true);

export function comparePluginVersions(a, b) {
  const aa = String(a).split('.').map(Number), bb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return (aa[i] || 0) - (bb[i] || 0);
  return 0;
}

export function groupPluginReleases(packages) {
  const grouped = new Map();
  for (const pkg of packages) {
    if (!grouped.has(pkg.id)) grouped.set(pkg.id, []);
    grouped.get(pkg.id).push(pkg);
  }
  for (const releases of grouped.values()) releases.sort((a, b) => comparePluginVersions(b.version, a.version));
  return grouped;
}
