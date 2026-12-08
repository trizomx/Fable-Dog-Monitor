// Compose the repository storefront from checked-in originals, without downloading code.
import { readFile, writeFile } from 'node:fs/promises';
import { HISTORY_PACKAGE_URL } from '../src/plugins/advancedHistory/package.js';
import { CATALOG_ASSET, parsePluginCatalog } from '../src/plugins/store/catalog.js';

// The announcement remains a local import example, not an official store listing.
const files = [HISTORY_PACKAGE_URL];
const publicAsset = file => new URL('../public' + file, import.meta.url);
const packages = await Promise.all(files.map(async name => JSON.parse(await readFile(publicAsset(name), 'utf8'))));
const catalog = JSON.stringify({ catalog_version: 1, packages }, null, 2) + '\n';
if (!parsePluginCatalog(catalog)) throw new Error('Catalog contains incompatible packages');
await writeFile(publicAsset(CATALOG_ASSET), catalog);
console.log('Exported ' + CATALOG_ASSET);
