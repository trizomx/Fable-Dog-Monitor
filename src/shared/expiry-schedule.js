// Keep the original date-only contract. A precise expiry is an instant plus the provider's time zone.
export const DAY_MS = 86400000;
const WALL = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?$/;
const formatters = new Map();

export function normalizeExpiryZone(value) {
  if (typeof value !== 'string' || !/^(UTC|[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value.trim()) || value.length > 64) return null;
  try { return new Intl.DateTimeFormat('en', {timeZone: value.trim()}).resolvedOptions().timeZone; }
  catch { return null; }
}

export function expiryWallTime(ms, timeZone) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms >= 253402300800000 || !timeZone) return '';
  try {
    if (!formatters.has(timeZone)) {
      if (formatters.size >= 64) formatters.clear();
      formatters.set(timeZone, new Intl.DateTimeFormat('en-CA', {
        timeZone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
      }));
    }
    const x = Object.fromEntries(formatters.get(timeZone).formatToParts(ms).map(p => [p.type,p.value]));
    return `${x.year.padStart(4,'0')}-${x.month}-${x.day}T${x.hour}:${x.minute}:${x.second}`;
  } catch { return ''; }
}

function wallSerial(value) {
  const parts = typeof value === 'string' && WALL.exec(value);
  if (!parts || +parts[1] < 1970) return NaN;
  const [,y,m,d,h,min,secs='00'] = parts;
  const ts = Date.parse(`${y}-${m}-${d}T${h}:${min}:${secs}Z`);
  if (!Number.isFinite(ts) || new Date(ts).toISOString().slice(0,19) !== `${y}-${m}-${d}T${h}:${min}:${secs}`) return NaN;
  return ts;
}

function wallCandidates(value, timeZone) {
  const target = wallSerial(value);
  if (!Number.isFinite(target)) return {matches:[], after:[]};
  const normalized = new Date(target).toISOString().slice(0,19);
  const offsets = new Set();
  for (const difference of [-2,-1,0,1,2]) {
    const sample = target + difference * DAY_MS;
    const local = wallSerial(expiryWallTime(sample,timeZone));
    if (Number.isFinite(local)) offsets.add(local-sample);
  }
  const candidates = [...offsets].map(offset=>target-offset).sort((a,b)=>a-b);
  const matches = candidates.filter(ms=>expiryWallTime(ms,timeZone)===normalized);
  const after = candidates.filter(ms=>expiryWallTime(ms,timeZone)>normalized);
  return {matches,after};
}

export function parseExpiryWallTime(value, zone, choice) {
  const timeZone = normalizeExpiryZone(zone);
  if (!timeZone) return null;
  const {matches} = wallCandidates(value,timeZone);
  if (matches.length === 0 || (matches.length > 1 && choice!=='earlier' && choice!=='later')) return null;
  const milliseconds = choice==='later' ? matches.at(-1) : matches[0];
  return {expire_at_ms:milliseconds,expire_timezone:timeZone,expire_date:expiryWallTime(milliseconds,timeZone).slice(0,10)};
}

export function expiryWallDisambiguation(ms,timeZone) {
  const {matches} = wallCandidates(expiryWallTime(ms,timeZone),timeZone);
  return matches.length > 1 && ms === matches.at(-1) ? 'later' : 'earlier';
}

export function resolveExpiryWallTime(wall, timeZone) {
  const {matches, after} = wallCandidates(wall,timeZone);
  // When clocks jump forward, use the later corresponding instant; a repeated hour uses the first occurrence.
  return matches[0] ?? after[0] ?? null;
}

export function shiftExpiryDays(ms, timeZone, days) {
  if (days === 0) return ms;
  const wall = wallSerial(expiryWallTime(ms,timeZone));
  if (!Number.isFinite(wall)) return null;
  const target = wall + days*DAY_MS;
  if (target < 0 || target >= 253402300800000) return null;
  return resolveExpiryWallTime(new Date(target).toISOString().slice(0,19),timeZone);
}

export function advanceExpiryMonths(ms,timeZone,months,anchorDay = null) {
  const wall = expiryWallTime(ms,timeZone);
  if (!wall) return null;
  let year = Number(wall.slice(0,4));
  const next = Number(wall.slice(5,7)) - 1 + months;
  year += Math.floor(next/12);
  const month = next%12+1;
  if (year>9999) return null;
  const day = Math.min(anchorDay ?? Number(wall.slice(8,10)),new Date(Date.UTC(year,month,0)).getUTCDate());
  return resolveExpiryWallTime(`${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}T${wall.slice(11)}`,timeZone);
}

export function formatServerExpiry(server) {
  const wall = expiryWallTime(server?.expire_at_ms,server?.expire_timezone);
  return wall ? `${wall.replace('T',' ')} (${server.expire_timezone})` : String(server?.expire_date || '');
}

// Notification display only: preserve the provider's wall clock without its suffix.
export function formatNoticeExpiry(date, milliseconds, timeZone) {
  const wall = expiryWallTime(milliseconds, timeZone);
  if (wall) return wall.replace('T', ' ');
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date} 00:00:00` : '';
}
