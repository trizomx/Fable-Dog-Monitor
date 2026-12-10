import {
  advanceExpiryMonths, expiryWallDisambiguation, expiryWallTime,
  normalizeExpiryZone, resolveExpiryWallTime, shiftExpiryDays
} from '../../shared/expiry-schedule.js'

export function manualRenewalPreset(expiry, mode, fallbackZone = 'UTC') {
  if (mode !== 'month' && mode !== 'days') return null
  const exact = Number.isSafeInteger(expiry?.expire_at_ms) && expiry.expire_at_ms > 0
  const zone = normalizeExpiryZone(exact ? expiry.expire_timezone : fallbackZone)
  if (!zone) return null
  if (!exact && !/^\d{4}-\d{2}-\d{2}$/.test(expiry?.expire_date ?? '')) return null
  const base = exact ? expiry.expire_at_ms : resolveExpiryWallTime(expiry.expire_date + 'T00:00:00', zone)
  if (base == null) return null
  const target = mode === 'month' ? advanceExpiryMonths(base, zone, 1) : shiftExpiryDays(base, zone, 30)
  const wall = expiryWallTime(target, zone)
  if (!wall) return null
  return {date:wall.slice(0,10),clock:wall.slice(11),zone,choice:expiryWallDisambiguation(target,zone)}
}
