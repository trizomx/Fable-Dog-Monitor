// Rebuild the audited installable manifest; neither a Worker deployment nor a data export.
import { writeFile } from 'node:fs/promises';
import { HISTORY_PACKAGE, HISTORY_PACKAGE_URL } from '../src/plugins/advancedHistory/package.js';

const path = new URL('../public' + HISTORY_PACKAGE_URL, import.meta.url);
await writeFile(path, JSON.stringify(HISTORY_PACKAGE, null, 2) + '\n', 'utf8');
console.log('Exported ' + HISTORY_PACKAGE_URL);
