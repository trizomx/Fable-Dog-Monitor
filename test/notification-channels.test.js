import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import * as modules from 'node:module';
import tls from 'node:tls';
import { Duplex } from 'node:stream';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { ensureEventLog } from '../src/features/publicNotices/events.js';
import { generateToken } from '../src/middleware/auth.js';
import { clearSiteSettingsCache, loadSiteSettings, IMPORTABLE_SITE_FIELDS } from '../src/utils/settings.js';
import { normalizeNotificationDelivery, notificationDeliveryDraft } from '../src/shared/notification-channels.js';
import { buildResourceAlertNotificationPayloads, sendNotification, hasNotificationTarget } from '../src/services/notification.js';

const telegram = { id: 'one', name: 'Team', type: 'builtin', tg_bot_token: 'fixture-telegram-key', tg_chat_id: '42' };
const webhook = { id: 'two', name: 'Hook', type: 'webhook', notification_webhook_url: 'https://fixture.invalid/relay' };
const config = { channels: [telegram, webhook], routes: { offline: ['one', 'two', 'one'], expiry: ['two'], traffic: [], resource: ['one'] } };

test('legacy restores only its previously active target; explicit empty and unknown targets never fall back', () => {
  const legacy = { tg_bot_token: 'fixture-token', notification_webhook_enabled: true, notification_webhook_url: 'https://fixture.invalid/legacy' };
  const draft = notificationDeliveryDraft(legacy, 'Existing');
  assert.equal(draft.channels.length, 1);
  assert.equal(draft.channels[0].type, 'webhook');
  assert.deepEqual(draft.routes.expiry, ['legacy']);
  assert.equal(hasNotificationTarget(legacy, 'offline'), true);
  assert.equal(hasNotificationTarget({ ...legacy, notification_delivery: { channels: [], routes: {} } }, 'offline'), false);
  assert.equal(normalizeNotificationDelivery({ ...config, routes: { offline: ['unknown'] } }), null);
  assert.equal(normalizeNotificationDelivery({ ...config, channels: [telegram, telegram] }), null);
  assert.equal(IMPORTABLE_SITE_FIELDS.includes('notification_delivery'), false);
});

test('alert dispatch sends exactly once to each selected channel, and not to other categories', async t => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response('{}');
  });
  const settings = { tg_bot_token: 'must-not-be-used', notification_delivery: config };
  assert.equal(await sendNotification(settings, 'check', { category: 'offline', event: 'Offline' }), undefined);
  assert.deepEqual(sent.map(item => new URL(item.url).hostname).sort(), ['api.telegram.org', 'fixture.invalid']);
  assert.ok(sent.every(item => !item.url.includes('must-not-be-used')));
  assert.equal(sent.find(item => item.url.includes('telegram')).body.chat_id, '42');
  sent.length = 0;
  await sendNotification(settings, 'check', { category: 'expiry' });
  assert.deepEqual(sent.map(item => item.url), ['https://fixture.invalid/relay']);
  await sendNotification(settings, 'check', { category: 'traffic' });
  assert.equal(sent.length, 1);
});

test('a failed provider does not block another provider or disclose its endpoint', async t => {
  const delivered = [];
  t.mock.method(globalThis, 'fetch', async url => { delivered.push(String(url)); return new Response('{}'); });
  const bad = { ...webhook, notification_webhook_url: 'https://secret.invalid/key', notification_webhook_body: 'invalid JSON' };
  const settings = { notification_delivery: { ...config, channels: [telegram, bad] } };
  const error = await sendNotification(settings, 'check', { category: 'offline' });
  assert.equal(error, 'Notification delivery failed for 1/2 channels');
  assert.equal(delivered.length, 1);
  assert.equal(new URL(delivered[0]).hostname, 'api.telegram.org');
});

test('resource rules can override the shared channels without leaking another rule’s content', async t => {
  const deliveries = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    deliveries.push([new URL(url).hostname, init.body]);
    return new Response('{}');
  });
  const settings = { notification_delivery: config };
  const alert = nodes => nodes.map(([name, ids]) => ({
    server: { name },
    rule: ids === undefined ? {} : { notificationChannelIds: ids },
    alert: { metrics: [{ key: 'cpu', threshold: 80, triggerValue: 95, current: 95 }] }
  }));
  const payloads = buildResourceAlertNotificationPayloads(alert([
    ['inherits-default', undefined], ['hook-only', ['two']], ['both-destinations', ['one', 'two']], ['muted-node', []]
  ]), [], settings);
  await Promise.all(payloads.map(payload => sendNotification(settings, payload.msg, payload.context)));
  assert.equal(deliveries.length, 2);
  const tg = deliveries.find(x => x[0] === 'api.telegram.org')[1];
  const hook = deliveries.find(x => x[0] === 'fixture.invalid')[1];
  assert.match(tg, /inherits-default/);
  assert.doesNotMatch(tg, /hook-only|muted-node/);
  assert.match(hook, /hook-only/);
  assert.doesNotMatch(hook, /inherits-default|muted-node/);
  assert.match(tg, /both-destinations/);
  assert.match(hook, /both-destinations/);
  assert.equal(hasNotificationTarget({ notification_delivery: { ...config, routes: {} },
    resource_alert_rules: [{ notificationChannelIds: ['two'] }] }, 'resource'), true);
});

async function adminFixture(t) {
  const mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("fixture"); } }', d1Databases: ['DB'] });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  await DB.prepare('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)').run();
  await DB.prepare('CREATE TABLE servers (id TEXT PRIMARY KEY)').run();
  await DB.prepare("INSERT INTO settings VALUES ('site_options', ?)").bind(JSON.stringify({
    jwt_secret: 'a'.repeat(32), password: 'local-hashed-password', tg_bot_token: 'legacy-fixture-key'
  })).run();
  clearSiteSettingsCache();
  const env = { DB, API_SECRET: 'synthetic-test-secret' };
  const token = await generateToken(env, await loadSiteSettings(DB));
  const context = { waitUntil() {} };
  return {
    DB,
    public: path => worker.fetch(new Request('https://local.invalid' + path), env, context),
    admin: (body, authenticate = true) => worker.fetch(new Request('https://local.invalid/admin/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(authenticate ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body)
    }), env, context)
  };
}

test('admin saves routes to D1 atomically, rejects invalid routes and keeps credentials out of public config and backups', async t => {
  const f = await adminFixture(t);
  const save = settings => f.admin({ action: 'save_settings', settings });
  assert.equal((await f.admin({ action: 'send_test_notification', notification_channel: webhook }, false)).status, 401);
  assert.equal((await f.admin({ action: 'get_settings' }, false)).status, 401);
  const saved = await save({ notification_delivery: config, tg_notify: '5' });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await save({ notification_delivery: { ...config, routes: { expiry: ['missing'] } } })).status, 400);
  assert.equal((await save({ resource_alert_rules: [{ id: 'bad', notificationChannelIds: ['missing'] }] })).status, 400);
  const ruleSaved = await save({ resource_alert_rules: [{ id: 'existing', notificationChannelIds: ['two'] }] });
  assert.equal(ruleSaved.status, 200, await ruleSaved.clone().text());
  const data = (await (await f.admin({ action: 'get_settings' })).json()).settings;
  assert.deepEqual(data.notification_delivery, normalizeNotificationDelivery(config));
  assert.deepEqual(data.resource_alert_rules[0].notificationChannelIds, ['two']);
  for (const resp of [await f.public('/api/config'), await f.admin({ action: 'export_servers' })]) {
    assert.equal(resp.status, 200, await resp.clone().text());
    const raw = await resp.text();
    assert.doesNotMatch(raw, /fixture-telegram-key|fixture\.invalid\/relay|notification_delivery/);
  }
});

test('notification cards save separately and concurrent card saves merge without overwriting other drafts', async t => {
  const f = await adminFixture(t);
  const save = card => f.admin({ action: 'save_notification_card', ...card });
  assert.equal((await f.admin({ action: 'save_notification_card', kind: 'channel', channel: telegram }, false)).status, 401);
  const results = await Promise.all([
    save({ kind: 'channel', channel: { ...telegram, notification_template: 'FIRST {{message}}',
      notification_language: 'en', notification_timezone: 'America/Los_Angeles' } }),
    save({ kind: 'channel', channel: { ...webhook, notification_template: 'SECOND {{message}}',
      notification_language: 'zh', notification_timezone: 'Asia/Shanghai' } })
  ]);
  for (const result of results) assert.equal(result.status, 200, await result.clone().text());
  assert.equal((await save({ kind: 'channel', channel: { ...telegram, notification_timezone: 'Bad/Zone' } })).status, 400);
  const expiry = await save({ kind: 'category', category: 'expiry', ids: ['two'], value: 7, hour: 9, timezone: 'Europe/London' });
  assert.equal(expiry.status, 200, await expiry.clone().text());
  const resource = await save({ kind: 'resource-rule', rule: { id: 'cpu', name: 'CPU', threshold: 75, notificationChannelIds: ['one'] } });
  assert.equal(resource.status, 200, await resource.clone().text());
  let settings = (await (await f.admin({ action: 'get_settings' })).json()).settings;
  assert.equal(settings.expire_notification_timezone, 'Europe/London');
  assert.equal(settings.expire_reminder, '7');
  assert.equal(settings.notification_delivery.channels.find(channel => channel.id === 'one').notification_timezone, 'America/Los_Angeles');
  assert.equal(settings.notification_delivery.channels.find(channel => channel.id === 'two').notification_template, 'SECOND {{message}}');
  assert.deepEqual(settings.notification_delivery.routes.offline, ['legacy']);
  assert.deepEqual(settings.notification_delivery.routes.expiry, ['two']);
  assert.deepEqual(settings.resource_alert_rules[0].notificationChannelIds, ['one']);
  assert.equal((await save({ kind: 'delete-channel', id: 'one' })).status, 200);
  settings = (await (await f.admin({ action: 'get_settings' })).json()).settings;
  assert.equal(settings.notification_delivery.channels.some(channel => channel.id === 'one'), false);
  assert.deepEqual(settings.resource_alert_rules[0].notificationChannelIds, []);
});

test('two SMTP channels receive one alert each over TLS; the admin test targets only the chosen mailbox', async t => {
  if (!modules.registerHooks) return t.skip('Node 22.15+ needed for the local cloudflare:sockets adapter');
  const dir = await mkdtemp(join(tmpdir(), 'fable-smtp-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key'), '-out',
      join(dir, 'cert'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  } catch (error) {
    if (error.code === 'ENOENT') return t.skip('openssl is required for the local TLS fixture');
    throw error;
  }
  const cert = await readFile(join(dir, 'cert'));
  const received = [];
  const sockets = new Set();
  const server = tls.createServer({ cert, key: await readFile(join(dir, 'key')) }, socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    socket.setTimeout(3000, () => socket.destroy());
    socket.write('220 local fixture\r\n');
    let pending = '', data = null, auth = 0;
    const recipients = [];
    socket.on('data', text => {
      pending += text;
      let end;
      while ((end = pending.indexOf('\r\n')) !== -1) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const reply = value => socket.write(value + '\r\n');
        if (data !== null) {
          if (line === '.') {
            received.push({ recipients: [...recipients], data: data.join('\r\n') });
            data = null; reply('250 accepted');
          } else data.push(line);
        } else if (line.startsWith('EHLO ')) reply('250 local fixture');
        else if (line === 'AUTH LOGIN') { auth = 1; reply('334 username'); }
        else if (auth === 1) { auth = 2; reply('334 password'); }
        else if (auth === 2) { auth = 0; reply('235 authenticated'); }
        else if (line.startsWith('RCPT TO:')) { recipients.push(line.slice('RCPT TO:'.length)); reply('250 OK'); }
        else if (line.startsWith('MAIL FROM:')) reply('250 OK');
        else if (line === 'DATA') { data = []; reply('354 end with dot'); }
        else if (line === 'QUIT') { socket.end('221 bye\r\n'); }
        else reply('500 unsupported command');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  const port = server.address().port;
  // Run the installed cloudflare-smtp client unchanged; adapt only the Cloudflare
  // socket API to a real TLS socket with an explicit loopback-only destination.
  const symbol = Symbol.for('fable.local.smtp.socket');
  globalThis[symbol] = ({ hostname, port: actualPort }, { secureTransport }) => {
    assert.equal(hostname, 'localhost');
    assert.equal(actualPort, port);
    assert.equal(secureTransport, 'on');
    const socket = tls.connect({ host: '127.0.0.1', port, servername: 'localhost', ca: cert, rejectUnauthorized: true });
    socket.setTimeout(4000, () => socket.destroy(new Error('Fixture TLS timeout')));
    const duplex = Duplex.toWeb(socket);
    return { readable: duplex.readable, writable: duplex.writable, close: () => socket.destroy() };
  };
  const hook = modules.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier !== 'cloudflare:sockets') return nextResolve(specifier, context);
      return { url: 'data:text/javascript,' + encodeURIComponent("export const connect = globalThis[Symbol.for('fable.local.smtp.socket')];"), shortCircuit: true };
    }
  });
  t.after(() => { hook.deregister(); delete globalThis[symbol]; });
  t.mock.method(Date, 'now', () => Date.UTC(2026, 0, 9, 12, 35, 2));
  const channels = ['alpha', 'beta'].map(id => ({
    id, name: id, type: 'smtp',
    notification_template: `${id.toUpperCase()} {{message}} @ {{time}}`,
    notification_timezone: id === 'alpha' ? 'Asia/Shanghai' : 'America/Los_Angeles',
    tg_bot_token: `smtp://sender%40example.invalid:fixture-password@localhost:${port}?secure=tls&to=${id}%40example.invalid`
  }));
  const settings = { notification_language: 'en', notification_delivery: { channels, routes: { offline: ['alpha', 'beta'] } } };
  assert.equal(await sendNotification(settings, 'fixture alarm message', { category: 'offline', event: 'Offline' }), undefined);
  assert.deepEqual(received.flatMap(m => m.recipients).sort(), ['<alpha@example.invalid>', '<beta@example.invalid>']);
  assert.match(received.find(mail => mail.recipients.includes('<alpha@example.invalid>')).data, /ALPHA fixture alarm message @ 2026\/1\/9 20:35:02/);
  assert.match(received.find(mail => mail.recipients.includes('<beta@example.invalid>')).data, /BETA fixture alarm message @ 2026\/1\/9 04:35:02/);
  const f = await adminFixture(t);
  const resp = await f.admin({ action: 'send_test_notification', notification_channel: channels[1], notification_language: 'en' });
  assert.equal(resp.status, 200, await resp.clone().text());
  assert.deepEqual(received[2]?.recipients, ['<beta@example.invalid>']);
  assert.match(received[2].data, /BETA /);
  assert.equal(received.length, 3);
});


test('deleting a built-in alert disables only its trigger and keeps sent history and channels', async t => {
  const f = await adminFixture(t);
  const deleteAlert = (category, authenticate = true) => f.admin({
    action: 'save_notification_card', kind: 'delete-alert-category', category
  }, authenticate);
  const normalized = normalizeNotificationDelivery(config);
  const settings = {
    notification_delivery: { ...normalized, channels:normalized.channels.map(channel=>({...channel,
      notification_timezone:"Asia/Tokyo", notification_language:"en", notification_template:"custom {{message}}"})), publicAlerts: {
      offline: 'a'.repeat(32), expiry: 'b'.repeat(32), traffic: 'c'.repeat(32)
    }},
    tg_notify:'5', expire_reminder:'7', traffic_alert_threshold:'80',
    billing_notice_days:'7', billing_notice_overrides:{ node1:3 }
  };
  const raw = await f.DB.prepare("SELECT value FROM settings WHERE key='site_options'").first();
  await f.DB.prepare("UPDATE settings SET value=? WHERE key='site_options'")
    .bind(JSON.stringify({...JSON.parse(raw.value), ...settings})).run();
  clearSiteSettingsCache();
  const before = await loadSiteSettings(f.DB);
  await ensureEventLog(f.DB);
  await f.DB.prepare(`INSERT INTO fable_notice_events
    (id,server_id,kind,phase,occurred_at) VALUES ('sample','node1','billing','notice',123)`).run();
  assert.equal((await deleteAlert('billing', false)).status, 401);
  assert.equal((await deleteAlert('resource')).status, 400);
  for (const category of ['billing','expiry','offline','traffic','traffic']) {
    const response = await deleteAlert(category);
    assert.equal(response.status,200,await response.clone().text());
    const site = await loadSiteSettings(f.DB);
    assert.deepEqual(site.notification_delivery.channels,before.notification_delivery.channels);
    assert.equal(Object.hasOwn(site.notification_delivery.routes,category),false);
    assert.equal(Object.hasOwn(site.notification_delivery.publicAlerts || {},category),false);
    assert.deepEqual(site.notification_delivery.routes.resource,['one']);
    if (category==='billing') {
      assert.equal(Number(site.billing_notice_days),0);
      assert.deepEqual(site.billing_notice_overrides,{});
      assert.equal(site.expire_reminder,'7');
      assert.deepEqual(site.notification_delivery.routes.expiry,['two']);
    }
  }
  const site = await loadSiteSettings(f.DB);
  assert.deepEqual([site.tg_notify,site.expire_reminder,site.traffic_alert_threshold].map(Number),[0,0,0]);
  assert.equal((await f.DB.prepare("SELECT count(*) AS count FROM fable_notice_events WHERE id='sample'").first()).count,1);
});
