import { isIP } from 'node:net';
import { KOMARI_MAX_ALLOWLIST } from './package.js';

function addressPart(value) {
  return value.split('.').reduce((total, part) => (total << 8n) + BigInt(part), 0n);
}

function parseAddress(value) {
  if (typeof value !== 'string' || value.length > 45 || value.includes('%')) return null;
  const family = isIP(value);
  if (family === 4) return { family, size: 32, value: addressPart(value) };
  if (family !== 6) return null;
  if (value.includes('.')) {
    const colon = value.lastIndexOf(':');
    const tail = addressPart(value.slice(colon + 1));
    value = value.slice(0, colon + 1) + (tail >> 16n).toString(16) + ':' + (tail & 65535n).toString(16);
  }
  const [head, tail] = value.split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const words = tail === undefined ? start : [...start, ...Array(8 - start.length - end.length).fill('0'), ...end];
  return { family, size: 128, value: words.reduce((total, word) => (total << 16n) + BigInt('0x' + word), 0n) };
}

function parseNetwork(entry) {
  const [ip, prefix, surplus] = entry.split('/');
  const address = parseAddress(ip);
  if (!address || surplus !== undefined || (prefix !== undefined && !/^[1-9]\d{0,2}$/.test(prefix))) return null;
  const size = prefix === undefined ? address.size : Number(prefix);
  if (size > address.size) return null;
  const shift = BigInt(address.size - size);
  return { family: address.family, shift, prefix: address.value >> shift };
}

export function parseAllowlist(values) {
  if (!Array.isArray(values) || values.length > KOMARI_MAX_ALLOWLIST) return null;
  const output = new Map();
  for (const item of values) {
    if (typeof item !== 'string' || item.length > 50) return null;
    const entry = item.trim().toLowerCase();
    const range = parseNetwork(entry);
    if (!range) return null;
    const key = [range.family, range.shift, range.prefix].join(':');
    if (!output.has(key)) output.set(key, { entry, ...range });
  }
  return [...output.values()];
}

export function requestIsAllowed(request, ranges) {
  // Only ordinary HTTPS ingress on the trusted Cloudflare edge. Reject the
  // documented subrequest header and the dedicated cross-zone Worker address.
  // X-Real-IP/X-Forwarded-For are deliberately not consulted.
  if (!request.cf?.colo || request.headers.has('CF-Worker') || request.headers.has('CF-EW-Via')) return false;
  const source = parseAddress(request.headers.get('CF-Connecting-IP') || '');
  if (!source || (source.family === 6 && source.value === parseAddress('2a06:98c0:3600::103').value)) return false;
  return ranges.some(range => range.family === source.family && (source.value >> range.shift) === range.prefix);
}
