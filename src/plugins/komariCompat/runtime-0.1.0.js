// Immutable package semantics from the deployed #75 baseline.
const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const billingDays = Object.freeze({ month: 30, quarter: 90, half_year: 180, year: 365,
  two_years: 730, three_years: 1095, four_years: 1460, five_years: 1825 });
const trafficModes = Object.freeze({ total: 'sum', max: 'max', ul: 'up', dl: 'down' });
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
