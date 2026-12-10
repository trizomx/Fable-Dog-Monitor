export const CLOUDFLARE_USAGE_DEFAULT_DISPLAY_TIMEZONE = 'Asia/Shanghai';

// Presentation only. Do not use this setting for analytics day keys or alerts.
export function parseCloudflareUsageDisplayTimezone(value) {
  if (typeof value !== 'string') return null;
  let zone = value.trim();
  const offset = /^UTC([+-])(\d{1,2})(?::00)?$/i.exec(zone);
  if (offset) {
    const hours = Number(offset[2]);
    if (hours > (offset[1] === '+' ? 14 : 12)) return null;
    zone = hours ? 'Etc/GMT' + (offset[1] === '+' ? '-' : '+') + hours : 'UTC';
  }
  if (!zone) return CLOUDFLARE_USAGE_DEFAULT_DISPLAY_TIMEZONE;
  if (zone.length > 64 || !/^[A-Za-z0-9_+/-]+$/.test(zone)) return null;
  try {
    return new Intl.DateTimeFormat('en', {timeZone:zone}).resolvedOptions().timeZone;
  } catch { return null; }
}

export const CLOUDFLARE_USAGE_METRICS = Object.freeze([
  'd1Read','d1Write','workersRequests','doRequests','doDuration'
]);

// Daily reference quotas for Workers Free. A paid-plan operator can set custom alert limits.
export const CLOUDFLARE_USAGE_FREE_LIMITS = Object.freeze({
  d1Read:5_000_000, d1Write:100_000, workersRequests:100_000, doRequests:100_000, doDuration:13_000
});

export const CLOUDFLARE_USAGE_FIELDS = Object.freeze({
  d1Read:'rowsRead',d1Write:'rowsWritten',workersRequests:'workersRequests',
  doRequests:'durableObjectsRequests',doDuration:'durableObjectsDuration'
});

export const CLOUDFLARE_USAGE_LABELS = Object.freeze({
  d1Read:'D1 rows read',d1Write:'D1 rows written',workersRequests:'Workers requests',
  doRequests:'Durable Objects requests (estimated)',doDuration:'Durable Objects duration (GB-s)'
});

export function newCloudflareUsageRule() {
  return {percent:80, publicNotice:true, metrics:[...CLOUDFLARE_USAGE_METRICS], limits:{...CLOUDFLARE_USAGE_FREE_LIMITS}};
}

export function normalizeCloudflareUsageRule(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!Number.isInteger(value.percent) || value.percent < 1 || value.percent > 100 ||
      !Array.isArray(value.metrics) || !value.metrics.length ||
      value.metrics.some(metric => !CLOUDFLARE_USAGE_METRICS.includes(metric)) ||
      typeof value.publicNotice !== 'boolean') return null;
  if (!value.limits || typeof value.limits !== 'object' || Array.isArray(value.limits) ||
      Object.keys(value.limits).some(metric => !CLOUDFLARE_USAGE_METRICS.includes(metric))) return null;
  const limits = {...CLOUDFLARE_USAGE_FREE_LIMITS,...value.limits};
  if (Object.values(limits).some(limit => !Number.isSafeInteger(limit) || limit <= 0)) return null;
  return {percent:value.percent,publicNotice:value.publicNotice,metrics:[...new Set(value.metrics)],limits};
}

// The displayed query clock is UTC+8; analytics day keys remain UTC.
export function formatCloudflareQueryTime(at, locale) {
  const stamp = new Intl.DateTimeFormat(locale, {
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit',
    second:'2-digit', hourCycle:'h23', timeZone:'Asia/Shanghai'
  }).format(at);
  return stamp + ' (UTC+8)';
}
