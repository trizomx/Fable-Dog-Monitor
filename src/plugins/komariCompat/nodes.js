import { getHistoryIdRange, getServerHistoryInfo } from '../../database/indexOptimization.js';
import { checkAuth, hasAppPasswordAccess } from '../../middleware/auth.js';
import { loadSiteSettings } from '../../utils/settings.js';
import { requestIsAllowed } from './allowlist.js';
import { getKomariCompat } from './lifecycle.js';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const billingDays = Object.freeze({ month: 30, quarter: 90, half_year: 180, year: 365,
  two_years: 730, three_years: 1095, four_years: 1460, five_years: 1825 });
const trafficModes = Object.freeze({ total: 'sum', max: 'max', ul: 'up', dl: 'down' });
const NO_STORE = {
  'Cache-Control': 'private, no-store',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};

function string(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function number(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toInteger(value) {
  const n = number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function toBytes(value, scale) {
  const n = number(value);
  if (n === null || n < 0) return null;
  const bytes = Math.round(n * scale);
  return Number.isSafeInteger(bytes) ? bytes : null;
}

function flag(value) {
  if ([true, 1, '1', 'true'].includes(value)) return true;
  if ([false, 0, '0', 'false'].includes(value)) return false;
  return null;
}

function regionEmoji(value) {
  const code = string(value)?.toUpperCase();
  if (code && /^[A-Z]{2}$/.test(code)) {
    return String.fromCodePoint(...Array.from(code, letter => 0x1f1e6 + letter.charCodeAt(0) - 65));
  }
  return code && /^\p{Regional_Indicator}{2}$/u.test(code) ? code : null;
}

function dateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return null;
  const epoch = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(epoch)) return null;
  const iso = new Date(epoch).toISOString();
  return iso.slice(0, 10) === value ? iso : null;
}

function creationDate(value) {
  const timestamp = toInteger(value);
  if (timestamp === null || timestamp <= 0) return null;
  const date = new Date(timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp);
  return Number.isFinite(date.getTime()) && date.getUTCFullYear() <= 9999 ? date.toISOString() : null;
}

function gpuName(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!Array.isArray(value)) return null;
  return [...new Set(value.map(entry => string(entry?.name)).filter(Boolean))].join(', ') || null;
}

const lookup = (values, key) => Object.hasOwn(values, key) ? values[key] : null;

// Public Komari 1.6.2 nodes response, projected explicitly. No credentials,
// IPs, internal notes, version, monitoring values, or hidden node records.
export function projectKomariNode(server, metrics, settings) {
  const priceValue = number(server.price);
  const price = settings.show_price === 'true' && (priceValue === -1 || (priceValue !== null && priceValue >= 0))
    ? priceValue : null;
  const expiry = settings.show_expire === 'true' ? dateOnly(server.expire_date) : null;
  const trafficLimit = settings.show_tf === 'true' ? toBytes(server.traffic_limit, GiB) : null;
  const cores = toInteger(metrics?.cpu_cores);
  return {
    uuid: server.id,
    name: string(server.name),
    cpu_name: string(metrics?.cpu_info),
    virtualization: null,
    arch: string(metrics?.arch),
    cpu_cores: cores !== null && cores > 0 ? cores : null,
    cpu_physical_cores: null,
    os: string(metrics?.os),
    kernel_version: string(metrics?.kernel_version),
    gpu_name: gpuName(metrics?.gpu_info),
    region: regionEmoji(string(server.region) ?? metrics?.region),
    public_remark: null,
    mem_total: toBytes(metrics?.ram_total, MiB),
    swap_total: toBytes(metrics?.swap_total, MiB),
    disk_total: toBytes(metrics?.disk_total, MiB),
    weight: toInteger(server.sort_order),
    price,
    billing_cycle: price !== null || expiry !== null ? lookup(billingDays, server.billing_cycle) : null,
    auto_renewal: expiry !== null ? flag(server.auto_renewal) : null,
    currency: price !== null ? string(server.currency) : null,
    expired_at: expiry,
    group: string(server.server_group),
    tags: string(server.tags)?.split(',').map(tag => tag.trim()).filter(Boolean).join(';') || null,
    hidden: false,
    traffic_limit: trafficLimit,
    traffic_limit_type: trafficLimit !== null ? lookup(trafficModes, server.traffic_calc_type) : null,
    created_at: creationDate(server.timestamp),
    updated_at: null
  };
}

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { ...NO_STORE, ...headers } });
}
const reject = (status, message, headers) => json({ status: 'error', message }, status, headers);

async function getKomariNodes(db, sys) {
  // Read current visibility on the primary. The dashboard's cached inventory
  // may still contain nodes that have just been made private or removed.
  const { results } = await db.prepare(`
    SELECT id, name, server_group, region, tags, price, billing_cycle, currency,
           expire_date, auto_renewal, traffic_limit, traffic_calc_type, sort_order,
           history_partition_id, timestamp
      FROM servers WHERE is_hidden = '0' ORDER BY sort_order ASC, id ASC
  `).all();
  const valid = results.filter(row => UUID.test(row.id));
  const latest = new Map();
  // D1 limits a statement to 100 bindings. A bounded set of correlated
  // primary-key seeks avoids one SQL statement per node.
  const batchSize = 32;
  for (let offset = 0; offset < valid.length; offset += batchSize) {
    const chunk = valid.slice(offset, offset + batchSize);
    const ranges = [];
    for (const server of chunk) {
      const { partitionId, startTimestamp } = await getServerHistoryInfo(db, server.id, server);
      if (!partitionId) continue;
      try {
        const { startId, endId } = getHistoryIdRange(partitionId, startTimestamp > 0 ? startTimestamp : null);
        ranges.push([server.id, startId, endId]);
      } catch { /* invalid legacy partition boundary: leave metrics unknown */ }
    }
    if (ranges.length) {
      const { results: metrics } = await db.prepare(`
        WITH nodes(server_id, start_id, end_id) AS (VALUES ${ranges.map(() => '(?, ?, ?)').join(',')})
        SELECT nodes.server_id, m.cpu_info, m.cpu_cores, m.arch, m.os, m.kernel_version,
               m.gpu_info, m.region, m.ram_total, m.swap_total, m.disk_total
          FROM nodes
          JOIN metrics_history AS m ON m.id = (
            SELECT id FROM metrics_history
             WHERE id BETWEEN nodes.start_id AND nodes.end_id AND server_id = nodes.server_id
             ORDER BY id DESC LIMIT 1
          )
      `).bind(...ranges.flat()).all();
      for (const row of metrics) latest.set(row.server_id, row);
    }
  }
  return valid.map(server => projectKomariNode(server, latest.get(server.id), sys));
}

export async function handleKomariNodes(request, env, isTurnstileVerified) {
  // Host policy and node visibility must not fall back to stale public state.
  try {
    const db = typeof env.DB.withSession === 'function' ? env.DB.withSession('first-primary') : env.DB;
    const policy = await getKomariCompat(db);
    if (!policy?.enabled) return reject(404, 'Not found');
    if (request.method !== 'GET') return reject(405, 'Method not allowed', { Allow: 'GET' });
    if (!policy.allowAnyIp && !requestIsAllowed(request, policy.ranges)) return reject(403, 'Forbidden');

    const sys = await loadSiteSettings(env.DB, { requireFresh: true });
    const hasAppAccess = hasAppPasswordAccess(request, sys);
    if (sys.is_public !== 'true' && !hasAppAccess && !await checkAuth(request, env, sys)) {
      return reject(401, 'Unauthorized');
    }
    if (sys.turnstile_enabled === 'true' && !hasAppAccess && !await isTurnstileVerified(request, env, sys)) {
      return reject(403, 'Turnstile verification required');
    }
    return json({ status: 'success', message: '', data: await getKomariNodes(db, sys) });
  } catch {
    return reject(503, 'Komari compatibility unavailable');
  }
}
