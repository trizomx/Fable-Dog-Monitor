import { clearServerMetricsHistoryCache } from '../utils/cache.js';
import { OFFLINE_HISTORY_MAX_AGE_MS, OFFLINE_HISTORY_MAX_BATCH,
  OFFLINE_HISTORY_METRICS, persistOfflineHistory } from '../database/offlineHistory.js';

const MAX_BYTES = 48_000;
const MAX_FUTURE_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEYS = new Set(OFFLINE_HISTORY_METRICS);

function reply(status, value) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readBoundedJSON(request) {
  if (Number(request.headers.get('Content-Length') || 0) > MAX_BYTES) throw new RangeError();
  if (!request.body) throw new SyntaxError();
  const reader = request.body.getReader();
  let length = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BYTES) {
        await reader.cancel();
        throw new RangeError();
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(body));
}

export async function handleOfflineHistory(request, env, now = Date.now()) {
  let data;
  try {
    data = await readBoundedJSON(request);
  } catch (error) {
    return reply(error instanceof RangeError ? 413 : 400, { error: 'Invalid history body' });
  }
  // Same credential source as the Agent transport. No auto-discovery here.
  if (!env.API_SECRET || typeof data?.secret !== 'string' || data.secret !== env.API_SECRET) {
    return reply(401, { error: 'Invalid credentials' });
  }
  if (data.version !== 1 || typeof data.id !== 'string' || !UUID.test(data.id) ||
      !Array.isArray(data.samples) || data.samples.length < 1 ||
      data.samples.length > OFFLINE_HISTORY_MAX_BATCH) {
    return reply(400, { error: 'Invalid replay envelope' });
  }
  const seen = new Set();
  const samples = [];
  for (const sample of data.samples) {
    const ts = sample?.ts;
    if (!Number.isSafeInteger(ts) || ts <= 0 || ts > now + MAX_FUTURE_MS || seen.has(ts) ||
        !sample.metrics || typeof sample.metrics !== 'object' || Array.isArray(sample.metrics)) {
      return reply(400, { error: 'Invalid replay sample' });
    }
    const metrics = {};
    for (const [key, value] of Object.entries(sample.metrics)) {
      if (!KEYS.has(key)) continue; // No identities, credentials, addresses or commands.
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
        return reply(400, { error: 'Invalid replay metric' });
      }
      metrics[key] = value;
    }
    if (!Object.keys(metrics).length) return reply(400, { error: 'Empty replay sample' });
    seen.add(ts);
    // Expired rows must not be acknowledged as persisted. The Agent prunes
    // using the same window before retrying and retains recent samples.
    if (ts < now - OFFLINE_HISTORY_MAX_AGE_MS) {
      return reply(422, { error: 'Replay sample expired', oldest_ms: now - OFFLINE_HISTORY_MAX_AGE_MS });
    }
    samples.push({ ts, metrics });
  }
  try {
    const server = await env.DB.prepare('SELECT id FROM servers WHERE id = ?').bind(data.id).first();
    if (!server) return reply(404, { error: 'Server not found' });
    const accepted = await persistOfflineHistory(env.DB, server.id, samples);
    if (accepted.length) clearServerMetricsHistoryCache(server.id);
    return reply(200, { version: 1, accepted });
  } catch (error) {
    console.warn('[Replay] Durable write failed:', error?.message || error);
    return reply(503, { error: 'Replay persistence unavailable' });
  }
}
