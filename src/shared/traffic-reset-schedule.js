import { normalizeExpiryZone } from './expiry-schedule.js';

export function normalizeTrafficResetSchedule(day, time, timezone) {
  if ((time === undefined || time === null || time === '') && (timezone === undefined || timezone === null || timezone === '')) return null;
  const d = Number(day);
  if (!Number.isInteger(d) || d < 1 || d > 31 || typeof time !== 'string' ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) return false;
  const zone = normalizeExpiryZone(timezone);
  if (!zone) return false;
  const clock = time.length === 5 ? time + ':00' : time;
  return { clock, zone, key: `${d}|${clock}|${zone}` };
}

export function supportsPreciseTrafficReset(version) {
  return /^v?1\.1\.5[n-z]$/i.test(String(version ?? '').trim());
}

export function normalizeTrafficResetObservation(metrics) {
  const key = metrics?.traffic_reset_key;
  const fields = typeof key === 'string' && key.length < 96 ? key.split('|') : [];
  if (fields.length !== 3) return null;
  const schedule = normalizeTrafficResetSchedule(...fields);
  if (!schedule || schedule.key !== key) return null;
  const start = metrics.traffic_period_started_at_ms, next = metrics.traffic_next_reset_at_ms;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(next) || next <= start ||
      next > 253402300800000) return null;
  return { key, start, next };
}
