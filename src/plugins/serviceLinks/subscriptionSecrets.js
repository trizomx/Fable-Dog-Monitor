const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = str => Uint8Array.from(atob(str), char => char.charCodeAt(0));
const aad = (id, field) => enc.encode('fable/service-links/subscription/v2/' + id + '/' + field);
async function keyFor(env) {
  if (typeof env.API_SECRET !== 'string' || !env.API_SECRET) throw new Error('subscriptionUnavailable');
  const material = await crypto.subtle.importKey('raw', enc.encode(env.API_SECRET), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: enc.encode('Fable Dog Monitor'), info: enc.encode('link-subscription-storage-v2')
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function sealSubscription(env, id, url, field = 'url') {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(id, field) }, await keyFor(env), enc.encode(url.href));
  return ['v2', b64(iv), b64(cipher)].join('.');
}

export async function openSubscription(env, id, secret, field = 'url') {
  if (typeof secret !== 'string' || secret.length > 10000) throw new Error('subscriptionUnavailable');
  const [version, nonce, encoded, ...extra] = secret.split('.');
  if (version !== 'v2' || !nonce || !encoded || extra.length) throw new Error('subscriptionUnavailable');
  const iv = unb64(nonce);
  if (iv.length !== 12) throw new Error('subscriptionUnavailable');
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(id, field) }, await keyFor(env), unb64(encoded)));
}
