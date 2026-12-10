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
  const recurrence = normalizeTrafficRecurrence(key);
  const isFollow = isExpiryTrafficObservation(key);
  const schedule = recurrence || (fields.length === 3 ? normalizeTrafficResetSchedule(...fields) : null);
  if (!isFollow && (!schedule || schedule.key !== key)) return null;
  const start = metrics.traffic_period_started_at_ms, next = metrics.traffic_next_reset_at_ms;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(next) ||
      next > 253402300800000 || start > 253402300800000) return null;
  if (isFollow) return next === 0 || next > start ? {key,start,next} : null;
  if (next === 0) {
    if (recurrence?.mode !== 'once' || (start !== 0 && start !== recurrence.first * 1000)) return null;
  } else if (next <= start || (recurrence && next < recurrence.first * 1000) ||
      (recurrence?.mode === 'once' && (start !== 0 || next !== recurrence.first * 1000))) {
    return null;
  }
  return { key, start, next };
}

// Canonical, versioned and identical on the Worker and Agent. The first
// boundary is absolute; the provider zone supplies the wall clock for months.
export function normalizeTrafficRecurrence(value) {
  if (value === 'expiry') return {mode:'expiry', key:'expiry'};
  if (value == null || value === '') return null;
  const parts = typeof value === 'string' && value.length <= 120 ? value.split('|') : [];
  if (parts.length !== 5 || parts[0] !== 'r1') return false;
  const [,mode, first, suppliedZone, interval] = parts;
  const zone = normalizeExpiryZone(suppliedZone);
  const seconds = Number(first), every = Number(interval);
  if (!zone || !/^\d{1,12}$/.test(first) || !/^\d{1,5}$/.test(interval) ||
      seconds < 946684800 || seconds > 4102444799 ||
      !((mode === 'once' && every === 0) || (mode === 'days' && every >= 1 && every <= 36500) ||
        (mode === 'months' && every >= 1 && every <= 1200))) return false;
  return {mode,first:seconds,every,zone,key:`r1|${mode}|${seconds}|${zone}|${every}`};
}

export function supportsTrafficRecurrence(version) {
  return /^v?1\.1\.5[o-z]$/i.test(String(version ?? '').trim());
}


export function supportsExpiryTrafficReset(version) {
  return /^v?1\.1\.5[p-z]$/i.test(String(version ?? '').trim());
}
export const isExpiryTrafficObservation = key => typeof key === 'string' && /^e1\|[a-f0-9]{32}$/.test(key);
