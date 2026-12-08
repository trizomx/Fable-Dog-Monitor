// Compose the repository storefront from checked-in originals, without downloading code.
import { readFile, writeFile } from 'node:fs/promises';
import { HISTORY_PACKAGE, HISTORY_PACKAGE_URL } from '../src/plugins/advancedHistory/package.js';
import { CATALOG_ASSET, CATALOG_ASSET_V1 } from '../src/plugins/store/catalog.js';
import { parsePluginCatalog, previewImagePath } from '../src/plugins/store/catalog-schema.js';

// The announcement remains a local import example, not an official store listing.
const files = [HISTORY_PACKAGE_URL];
const previews = [{
  id: HISTORY_PACKAGE.id,
  images: [
    { file: 'preview-30-day-metrics.webp', alt: '哪吒主题演示节点的 30 天历史指标，包括 CPU、内存和硬盘。' },
    { file: 'preview-uptime.webp', alt: '哪吒主题演示节点的在线率、累计在线与离线时长，以及每日在线记录。' }
  ]
}];
const publicAsset = file => new URL('../public' + file, import.meta.url);
const packages = await Promise.all(files.map(async name => JSON.parse(await readFile(publicAsset(name), 'utf8'))));
const toJson = value => JSON.stringify(value, null, 2) + '\n';
const v1 = toJson({ catalog_version: 1, packages });
const v2 = toJson({ catalog_version: 2, packages, previews });
if (!parsePluginCatalog(v1) || !parsePluginCatalog(v2)) throw new Error('Catalog contains incompatible packages or previews');
for (const { id, images } of previews) {
  for (const image of images) {
    const bytes = await readFile(publicAsset(previewImagePath(id, image.file)));
    const format = image.file.endsWith('.webp')
      ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
      : bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if (!format || bytes.length > 65 * 1024) throw new Error(`Invalid or oversized preview image: ${image.file}`);
  }
}
await Promise.all([writeFile(publicAsset(CATALOG_ASSET_V1), v1), writeFile(publicAsset(CATALOG_ASSET), v2)]);
console.log('Exported ' + CATALOG_ASSET_V1 + ' and ' + CATALOG_ASSET);
