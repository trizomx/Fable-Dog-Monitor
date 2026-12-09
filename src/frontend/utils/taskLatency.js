import { calculatePacketLoss, normalizeMeasuredPacketLoss } from '../../shared/monitorPacketLoss.js';

const MAX_LATENCY_BUCKETS = 24 * 120 + 2; // One day at 30-second resolution.
const hoursAvailable = new Set([0.167, 0.5, 1, 6, 12, 24, 48, 96, 168, 720]);

export function supportsTaskLatency(config, hours) {
  return config?.features?.monitor_latency === true && hoursAvailable.has(Number(hours));
}

export function normalizeTaskLatency(series, id, hours, now = Date.now()) {
  if (!Array.isArray(series?.series) || String(series.id) !== String(id) ||
    Number(series.hours) !== Number(hours)) return [];
  const min = now - (Number(hours) * 3600000) - (Number(series.bucket_seconds || 0) * 1000);
  const used = new Set();
  return series.series.slice(0, 12).flatMap(item => {
    if (typeof item?.task_id !== 'string' || !item.task_id || used.has(item.task_id) ||
        typeof item.name !== 'string' || !item.name.trim() || !Array.isArray(item.points)) return [];
    used.add(item.task_id);
    const isTrace = ['nexttrace_tcp', 'nexttrace_icmp', 'nexttrace_udp'].includes(item.kind);
    const kind = item.kind === 'icmp' || item.kind === 'tcp' || isTrace ? item.kind : null;
    const points = item.points.slice(-MAX_LATENCY_BUCKETS).flatMap(({ bucket_start: ts, avg_latency_ms: value, packet_loss_pct: loss, resolution_seconds: resolution } = {}) =>
      typeof ts === 'number' && Number.isSafeInteger(ts) && ts >= min && ts <= now + 60000 &&
      (value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0))
        ? [{ timestamp: ts, value, ...(resolution === 3600 ? { resolution } : {}), loss: kind === 'icmp' ? normalizeMeasuredPacketLoss(loss) : null }]
        : []).sort((a, b) => a.timestamp - b.timestamp);
    if (kind === 'tcp') {
      const estimated = calculatePacketLoss(points.map(p => p.value));
      points.forEach((point, idx) => { point.loss = estimated[idx]; });
    }
    return points.some(point => point.value !== null || point.loss !== null) || (isTrace && points.length)
      ? [{ id: item.task_id, name: item.name, kind, points, ...(isTrace ? {
          latestLoss: normalizeMeasuredPacketLoss(item.latest_packet_loss_pct),
          latestDelay: item.latest_latency_ms,
          latestCheckedAt: item.latest_checked_at
        } : {}) }] : [];
  });
}
