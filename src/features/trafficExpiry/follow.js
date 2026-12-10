import { normalizeExpiryZone, resolveExpiryWallTime } from '../../shared/expiry-schedule.js';
import { parseRenewalSchedule } from '../renewal/schedule.js';

export const isExpiryTrafficMode = row => row?.traffic_reset_recurrence === 'expiry';
export const validExpiryTrafficRevision = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
export const newExpiryTrafficRevision = () => crypto.randomUUID().replace(/-/g, '');
export function expiryTrafficZone(row) {
  const renewal = parseRenewalSchedule(row?.renewal_schedule);
  return normalizeExpiryZone(row?.expire_timezone)
    || (renewal?.resume || renewal)?.zone
    || normalizeExpiryZone(row?.traffic_expiry_zone)
    || 'UTC';
}

export function expiryTrafficBoundary(row) {
  const exact = row?.expire_at_ms;
  if (Number.isSafeInteger(exact) && exact > 0) return exact;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row?.expire_date ?? '')) return null;
  return resolveExpiryWallTime(row.expire_date + 'T00:00:00', expiryTrafficZone(row));
}

export function expiryTrafficDirective(row, now = Date.now()) {
  if (!isExpiryTrafficMode(row) || !validExpiryTrafficRevision(row.traffic_expiry_revision)) return null;
  const current = expiryTrafficBoundary(row);
  const stored = Number(row.traffic_expiry_due_ms);
  const due = Math.max(stored > 0 && stored <= now ? stored : 0, current && current <= now ? current : 0);
  return `e1|${row.traffic_expiry_revision}|${Math.floor((current && current > now ? current : 0)/1000)}|${Math.floor(due/1000)}`;
}

// Never authorize an irreversible reset from cached server detail.
export async function refreshExpiryTrafficConfig(db, server, capable) {
  if (!capable || !isExpiryTrafficMode(server)) return server;
  const primary = (typeof db.withSession === 'function' ? db.withSession('first-primary') : null) || db;
  try {
    return await primary.prepare('SELECT * FROM servers WHERE id = ?').bind(server.id).first();
  } catch {
    return null; // Retain the Agent's previous config on a transient error.
  }
}
