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
