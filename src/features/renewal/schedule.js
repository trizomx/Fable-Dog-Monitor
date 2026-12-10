import { advanceExpiryMonths, DAY_MS, expiryWallTime, normalizeExpiryZone } from '../../shared/expiry-schedule.js';

// This rule describes when the panel advances a date. It is independent of the
// price/billing-cycle display and never authorizes payment.
const MODES = new Set(['manual', 'days', 'months']);
const MAX_INTERVAL = { days: 36500, months: 1200 };
const UPPER = Date.UTC(9999,11,31,23,59,59);
function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(value+'T00:00:00Z');
  return ms >= 0 && ms <= UPPER && new Date(ms).toISOString().slice(0,10) === value ? ms : null;
}
function config(value) {
  if (!value || !MODES.has(value.mode)) return null;
  if (value.mode === 'manual') return {mode:'manual'};
  const {mode, interval} = value;
  const zone = normalizeExpiryZone(value.zone || 'UTC');
  const day = mode === 'months' ? value.day ?? null : null;
  if (!Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL[mode] || !zone ||
      (day !== null && (!Number.isInteger(day) || day < 1 || day > 31))) return null;
  return {mode,interval,zone,day};
}

export function parseRenewalSchedule(raw) {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (value?.v !== 1) return null;
    const rule = config(value);
    if (!rule) return null;
    if (rule.mode === 'manual') return {v:1,...rule};
    const date = parseDate(value.anchor_date);
    if (date === null) return null;
    const anchor = value.anchor_ms ?? null;
    if (anchor !== null && (anchor % 1000 !== 0 || expiryWallTime(anchor,rule.zone).slice(0,10) !== value.anchor_date)) return null;
    return {v:1,...rule,anchor_date:value.anchor_date,anchor_ms:anchor};
  } catch { return null; }
}

export function makeRenewalSchedule(input, expiry, previousExpiry = {}, previousRaw = null, {backup = false} = {}) {
  if (input === null || input?.mode === 'legacy') return null;
  if (input === undefined && !previousRaw) return null;
  const previous = parseRenewalSchedule(previousRaw);
  const imported = backup ? parseRenewalSchedule(input) : null;
  if (backup && imported && (imported.mode === 'manual' ||
      ((expiry.expire_at_ms == null) === (imported.anchor_ms === null) &&
       (imported.anchor_ms === null || imported.zone === expiry.expire_timezone) &&
       imported.anchor_date <= expiry.expire_date))) return JSON.stringify(imported);
  let supplied = input === undefined ? previous : input;
  if (typeof supplied === 'string' && backup) {
    try { supplied = JSON.parse(supplied); } catch { return false; }
  }
  const rule = config(supplied);
  if (!rule) return false;
  if (rule.mode === 'manual') return JSON.stringify({v:1,...rule});
  if (parseDate(expiry.expire_date) === null) return false;
  if (expiry.expire_at_ms != null) rule.zone = expiry.expire_timezone;
  const sameTime = expiry.expire_date === previousExpiry.expire_date &&
    (expiry.expire_at_ms ?? null) === (previousExpiry.expire_at_ms ?? null) &&
    (expiry.expire_timezone ?? null) === (previousExpiry.expire_timezone ?? null);
  if (sameTime && previous && Object.keys(rule).every(k=>previous[k] === rule[k])) return JSON.stringify(previous);
  return JSON.stringify({v:1,...rule,anchor_date:expiry.expire_date,anchor_ms:expiry.expire_at_ms ?? null});
}

function candidate(rule, steps) {
  const exact = rule.anchor_ms !== null;
  let result;
  if (rule.mode === 'days') {
    result = (exact ? rule.anchor_ms : parseDate(rule.anchor_date)) + steps * rule.interval * DAY_MS;
  } else if (exact) {
    result = advanceExpiryMonths(rule.anchor_ms,rule.zone,steps*rule.interval,rule.day);
  } else {
    const start = new Date(parseDate(rule.anchor_date));
    const monthIndex = start.getUTCMonth() + steps * rule.interval;
    const year = start.getUTCFullYear() + Math.floor(monthIndex/12);
    const month = monthIndex % 12;
    const day = Math.min(rule.day ?? start.getUTCDate(), new Date(Date.UTC(year,month+1,0)).getUTCDate());
    result = Date.UTC(year,month,day);
  }
  return Number.isSafeInteger(result) && result <= UPPER && result >= 0 ? result : null;
}

export function nextRenewal(server, raw, now = Date.now()) {
  const rule = parseRenewalSchedule(raw);
  if (!rule || rule.mode === 'manual' || !Number.isSafeInteger(now)) return null;
  const exact = rule.anchor_ms !== null;
  const current = exact ? server.expire_at_ms : parseDate(server.expire_date);
  const time = exact ? now : parseDate(expiryWallTime(now,rule.zone).slice(0,10));
  if (!Number.isSafeInteger(current) || !Number.isSafeInteger(time) || current > time) return null;
  // Find the first future cycle from the original anchor. An outage covering
  // several cycles only writes once, and a clamped February never resets the day.
  let lo = 0, hi = 1;
  while ((candidate(rule,hi) ?? Infinity) <= time) hi *= 2;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo+hi)/2);
    if ((candidate(rule,mid) ?? Infinity) <= time) lo = mid;
    else hi = mid;
  }
  const next = candidate(rule,hi);
  if (next === null) return null;
  const date = exact ? expiryWallTime(next,rule.zone).slice(0,10) : new Date(next).toISOString().slice(0,10);
  return date ? {expire_date:date,expire_at_ms:exact ? next : null} : null;
}
