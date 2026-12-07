import { readFile, writeFile } from 'node:fs/promises';
import { buildApiDomainsWithWs, buildBackgroundStyle, buildCspHeader, injectApiBase, injectTitle, parseCspOrigins } from '../../src/utils/csp.js';

const template = new URL('./dist/index.html', import.meta.url);
let html = await readFile(template, 'utf8');
const bases = parseCspOrigins(process.env.API_BASE || '');
if (bases.length) html = injectApiBase(html, bases);
if (process.env.TITLE) html = injectTitle(html, process.env.TITLE);

const allowedApi = [...bases, ...parseCspOrigins(process.env.CSP_API || '')];
const allowedStatic = parseCspOrigins(process.env.CSP_STATIC || '');
const styles = buildBackgroundStyle(process.env.BACKGROUND_IMAGE);
if (allowedApi.length || allowedStatic.length || styles) {
  const csp = buildCspHeader({ apiDomains: buildApiDomainsWithWs(allowedApi), staticDomains: allowedStatic });
  const escaped = csp.replace(/[&"<>]/g, char => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[char]));
  html = html.replace('</head>', `<meta http-equiv="Content-Security-Policy" content="${escaped}">${styles}</head>`);
}
await writeFile(template, html);
