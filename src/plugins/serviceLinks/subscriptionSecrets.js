const deny = () => new Error('subscriptionUnavailable')
const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { fatal: true })
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const unb64 = str => Uint8Array.from(atob(str), char => char.charCodeAt(0))
const aad = id => enc.encode('fable/service-links/subscription/v1/' + id)

export function subscriptionKey(env) {
  const key = env.FABLE_LINK_SUBSCRIPTION_KEY
  return typeof key === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(key) ? unb64(key) : null
}

export async function sealSubscription(env, id, url) {
  const raw = subscriptionKey(env)
  if (!raw) throw deny()
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(id) }, key, enc.encode(url.href))
  return ['v1', b64(iv), b64(cipher)].join('.')
}

export async function openSubscription(env, id, secret) {
  const raw = subscriptionKey(env)
  if (!raw || typeof secret !== 'string' || secret.length > 15000) throw deny()
  const [version, nonce, encoded, ...extra] = secret.split('.')
  if (version !== 'v1' || !nonce || !encoded || extra.length) throw deny()
  const iv = unb64(nonce)
  if (iv.length !== 12) throw deny()
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt'])
  return dec.decode(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad(id) }, key, unb64(encoded)
  ))
}
