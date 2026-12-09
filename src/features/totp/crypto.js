// RFC 4226 / RFC 6238, interoperable authenticator defaults: SHA-1, 6 digits, 30 seconds.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const enc = new TextEncoder();
const random = n => crypto.getRandomValues(new Uint8Array(n));
export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
export const randomId = () => hex(random(24));
export const digest = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value))));
function base32(bytes) {
  let value = 0, bits = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { bits -= 5; out += alphabet[(value >>> bits) & 31]; }
  }
  return bits ? out + alphabet[(value << (5 - bits)) & 31] : out;
}
export const newSecret = () => base32(random(20));
export const recoveryCode = () => base32(random(10)).match(/.{4}/g).join('-');
function readBase32(secret) {
  let value = 0, bits = 0;
  const bytes = [];
  for (const ch of secret) {
    const n = alphabet.indexOf(ch);
    if (n < 0) throw Error('Invalid TOTP seed');
    value = (value << 5) | n; bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); }
  }
  return Uint8Array.from(bytes);
}
export async function codeAt(secret, step) {
  const key = await crypto.subtle.importKey('raw', readBase32(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(step));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter));
  const off = mac[mac.length - 1] & 15;
  return String((new DataView(mac.buffer).getUint32(off) & 0x7fffffff) % 1000000).padStart(6, '0');
}
export async function matchStep(secret, code, now = Date.now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return -1;
  const current = Math.floor(now / 30000);
  const steps = [current + 1, current, current - 1].filter(s => s >= 0);
  const codes = await Promise.all(steps.map(step => codeAt(secret, step)));
  for (let j = 0; j < codes.length; j++) {
    let diff = 0;
    for (let i = 0; i < 6; i++) diff |= code.charCodeAt(i) ^ codes[j].charCodeAt(i);
    if (!diff) return steps[j];
  }
  return -1;
}
const toB64 = bytes => btoa(String.fromCharCode(...bytes));
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function keyFor(env, dedicated) {
  const source = dedicated ? env.TOTP_ENCRYPTION_KEY : env.API_SECRET;
  if (!source || (dedicated && source.length < 32)) throw Error('TOTP storage key unavailable');
  const material = await crypto.subtle.importKey('raw', enc.encode(source), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('Fable Dog Monitor'), info: enc.encode('totp-storage-v1') }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function seal(env, secret) {
  const dedicated = Boolean(env.TOTP_ENCRYPTION_KEY);
  const key = await keyFor(env, dedicated), iv = random(12);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(secret));
  return [dedicated ? 'v1d' : 'v1a', toB64(iv), toB64(new Uint8Array(cipher))].join('.');
}
export async function unseal(env, value) {
  const [version, iv, ciphertext] = value.split('.');
  if (!['v1a', 'v1d'].includes(version)) throw Error('Unknown TOTP seed format');
  const key = await keyFor(env, version === 'v1d');
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ciphertext)));
}
