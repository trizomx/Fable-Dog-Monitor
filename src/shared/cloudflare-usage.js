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
