export const NOTIFICATION_CATEGORIES = ['offline', 'expiry', 'traffic', 'resource', 'cloudflare'];
export const NOTIFICATION_CHANNEL_TYPES = ['builtin', 'smtp', 'webhook'];
export const MAX_NOTIFICATION_CHANNELS = 8;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isEnabled = value => value === true || value === 'true' || value === 1 || value === '1';
const isSmtp = value => /^smtp:\/\//i.test(String(value || '').trim());
const MAX_LENGTHS = {
  tg_bot_token: 32768,
  tg_chat_id: 1024,
  notification_webhook_url: 4096,
  notification_webhook_method: 8,
  notification_webhook_format: 8,
  notification_webhook_headers: 8192,
  notification_webhook_body: 16384,
  notification_timezone: 64, notification_language: 24, notification_template: 4000
};

export function normalizeRuleChannelIds(value) {
  if (!Array.isArray(value)) return undefined;
  return [...new Set(value.slice(0, MAX_NOTIFICATION_CHANNELS)
    .filter(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)))];
}

export function blankNotificationChannel(id, name, type = 'builtin') {
  return {
    id, name, type,
    tg_bot_token: '', tg_chat_id: '',
    notification_webhook_url: '', notification_webhook_method: 'POST',
    notification_webhook_format: 'json', notification_webhook_headers: '',
    notification_webhook_body: '{"title":"{{emoji}} {{event}}","content":"{{notification}}"}'
  };
}

function readChannel(value) {
  if (!isObject(value) || typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.id) ||
      typeof value.name !== 'string' || !value.name.trim() || value.name.trim().length > 64 ||
      !NOTIFICATION_CHANNEL_TYPES.includes(value.type)) return null;
  const channel = blankNotificationChannel(value.id, value.name.trim(), value.type);
  const selectedFields = value.type === 'webhook'
    ? Object.keys(MAX_LENGTHS).filter(key => key.startsWith('notification_webhook_'))
    : value.type === 'smtp' ? ['tg_bot_token'] : ['tg_bot_token', 'tg_chat_id'];
  for (const key of [...selectedFields, 'notification_timezone', 'notification_language', 'notification_template']) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'string' || value[key].length > MAX_LENGTHS[key]) return null;
    channel[key] = value[key];
  }
  channel.tg_bot_token = channel.tg_bot_token.trim();
  channel.tg_chat_id = channel.tg_chat_id.trim();
  channel.notification_webhook_url = channel.notification_webhook_url.trim();
  if (channel.type === 'webhook' && !/^https?:\/\//i.test(channel.notification_webhook_url)) return null;
  if (channel.type === 'smtp' && !isSmtp(channel.tg_bot_token)) return null;
  if (channel.type === 'builtin' && (!channel.tg_bot_token || isSmtp(channel.tg_bot_token))) return null;
  return channel;
}

// null means legacy configuration; an explicitly empty config never falls back.
export function normalizeNotificationDelivery(config) {
  if (!isObject(config) || !Array.isArray(config.channels) || !isObject(config.routes) ||
      config.channels.length > MAX_NOTIFICATION_CHANNELS) return null;
  const channels = config.channels.map(readChannel);
  if (channels.some(channel => channel === null)) return null;
  const ids = new Set(channels.map(channel => channel.id));
  if (ids.size !== channels.length) return null;
  const routes = {};
  for (const key of NOTIFICATION_CATEGORIES) {
    if (!Object.hasOwn(config.routes, key)) continue;
    const route = config.routes[key];
    if (!Array.isArray(route) || route.length > MAX_NOTIFICATION_CHANNELS || route.some(id => !ids.has(id))) return null;
    routes[key] = [...new Set(route)];
  }
  // Opaque per-rule publication scopes. Existing installations have none. Never expose them in the public feed.
  const publicAlerts = {};
  for (const [key, scope] of Object.entries(isObject(config.publicAlerts) ? config.publicAlerts : {})) {
    if (/^(offline|expiry|traffic|resource:[A-Za-z0-9._:-]{1,64})$/.test(key) &&
        typeof scope === 'string' && /^[a-f0-9]{32}$/.test(scope)) publicAlerts[key] = scope;
  }
  return { channels, routes, ...(Object.keys(publicAlerts).length ? {publicAlerts} : {}) };
}

export function notificationChannelPreferences(settings = {}) {
  return Object.fromEntries(['notification_timezone', 'notification_language', 'notification_template']
    .filter(key => typeof settings[key] === 'string' && settings[key].trim())
    .map(key => [key, settings[key]]));
}

export function notificationDeliveryDraft(settings, legacyName) {
  const preferences = notificationChannelPreferences(settings);
  if (settings.notification_delivery != null && settings.notification_delivery !== '') {
    const saved = normalizeNotificationDelivery(settings.notification_delivery);
    return saved ? {
      ...(saved.publicAlerts ? { publicAlerts: {...saved.publicAlerts} } : {}),
      routes: saved.routes,
      channels: saved.channels.map(channel => ({ ...preferences, ...channel }))
    } : { channels: [], routes: {} };
  }
  const type = isEnabled(settings.notification_webhook_enabled)
    ? 'webhook' : isSmtp(settings.tg_bot_token) ? 'smtp' : 'builtin';
  const channel = blankNotificationChannel('legacy', legacyName, type);
  for (const key of Object.keys(MAX_LENGTHS)) {
    if (typeof settings[key] === 'string') channel[key] = settings[key];
  }
  const configured = type === 'webhook' ? channel.notification_webhook_url.trim() : channel.tg_bot_token.trim();
  return {
    channels: configured ? [channel] : [],
    routes: configured ? Object.fromEntries(NOTIFICATION_CATEGORIES.filter(key => key !== 'cloudflare').map(key => [key, [channel.id]])) : {}
  };
}

export function withNotificationChannel(settings, channel) {
  const { id, name, type, ...fields } = channel;
  return { ...settings, ...fields, notification_webhook_enabled: type === 'webhook' ? 'true' : 'false' };
}
