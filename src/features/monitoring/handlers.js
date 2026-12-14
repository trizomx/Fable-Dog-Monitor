import { packedContext, packedCutover, packedEnd, stubFor } from './packed.js';
import { MONITOR_INTERVAL_CAPABILITY_HEADER } from '../../shared/monitorTiming.js';
import { checkExtendedMetricHistory } from '../../plugins/advancedHistory/index.js';
import { checkAuth, hasAppPasswordAccess } from '../../middleware/auth.js';
import {
  MONITOR_ID, MONITOR_SCHEMA, MONITOR_LEASE_SECONDS, MONITOR_TRACE_CAPABILITY_HEADER, MonitorInputError,
  normalizeMonitorTask, normalizeMonitorRemoval, normalizeMonitorReorder, normalizeMonitorHistory, readMonitorResultBatch, parseMonitorResultBatch
} from './protocol.js';
import {
  listMonitorTasks, saveMonitorTask, removeMonitorTask, reorderMonitorTasks, isKnownMonitorNode,
  listMonitorPlan, storeMonitorResults, readMonitorHistory, readNodeLatency
} from './store.js';

function completeJSON(value, status = 200, headers = {}) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store', ...headers } });
}

function failure(error) {
  if (error instanceof MonitorInputError) return completeJSON({ error: error.message, code: error.status }, error.status);
  // Do not log credentials, configured targets, or request bodies.
  console.warn('[Monitoring] data store unavailable');
  return completeJSON({ error: 'monitorUnavailable', code: 503 }, 503);
}

function adminAction(callback) {
  return async ({ env, data, sys }) => {
    try { return completeJSON(await callback(env.DB, data, sys, env)); }
    catch (error) { return failure(error); }
  };
}

// Register only in the existing authenticated admin-action table; there is no
// visitor/browser reporting endpoint or automatic node creation.
export const monitorAdminActions = {
  monitorList: adminAction(async (db,data,sys,env) => ({ tasks: await listMonitorTasks(db,packedContext(env)) })),
  monitorSave: adminAction(async (db, data) => ({ task: await saveMonitorTask(db, normalizeMonitorTask(data.task), Date.now()) })),
  monitorReorder: adminAction(async (db, data) => {
    const order = normalizeMonitorReorder(data.ids, data.expected);
    await reorderMonitorTasks(db, order);
    return { ids: order.ids };
  }),
  monitorHistory: adminAction((db, data, sys, env) => readMonitorHistory(db, normalizeMonitorHistory(data.id, data.days, data.node_id ?? null), Date.now(), packedContext(env))),
  monitorRemove: adminAction(async (db, data) => {
    const { id, revision } = normalizeMonitorRemoval(data.id, data.revision);
    await removeMonitorTask(db, id, revision, Date.now());
    return { removed: true };
  })
};

export const MONITOR_LATENCY_PATH = '/api/monitor/latency';
const LATENCY_HOURS = new Set([0.167, 0.5, 1, 6, 12, 24, 48, 96, 168, 720]);

export async function handleMonitorLatency(request, env, sys) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const hours = Number(searchParams.get('hours') ?? 24);
    if (!id || !MONITOR_ID.test(id) || !LATENCY_HOURS.has(hours)) throw new MonitorInputError('monitorInvalidHistory');
    const isLoggedIn = await checkAuth(request, env, sys);
    const canViewPrivate = isLoggedIn || hasAppPasswordAccess(request, sys);
    if (hours === 720) {
      const denied = await checkExtendedMetricHistory(env.DB, hours, isLoggedIn);
      if (denied) return denied;
    }
    if ((sys.is_public !== 'true' || hours > 24) && !canViewPrivate) {
      return completeJSON({ error: 'Unauthorized', code: 401 }, 401);
    }
    return completeJSON(await readNodeLatency(env.DB, id, hours, canViewPrivate, Date.now(), packedContext(env)));
  } catch (error) { return failure(error); }
}

async function agentAuthorized(header, secret) {
  if (typeof secret !== 'string' || !secret || !header || header.slice(0, 7).toLowerCase() !== 'bearer ') return false;
  const given = header.slice(7);
  if (!given || given.length > 4096 || secret.length > 4096) return false;
  const encoder = new TextEncoder();
  const digests = await Promise.all([given, secret].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))));
  const a = new Uint8Array(digests[0]);
  const b = new Uint8Array(digests[1]);
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a[i] ^ b[i];
  return different === 0;
}

// A normal authenticated metrics report may carry one live monitoring batch
// and one paced historical block. Both use the node's existing Buffer call.
export const MONITOR_REPLAY_ACK_HEADER = 'X-Monitor-Replay-Ack';
export const MONITOR_LIVE_ACK_HEADER = 'X-Monitor-Live-Ack';
const inlineID = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
const INLINE_MONITOR_BYTES = 16_384;
export const HTTP_INLINE_MONITOR_BUDGET_MS = 2_000;
const HTTP_INLINE_MONITOR_MAX_INFLIGHT = 64;
// HTTP Workers get at most 30s of waitUntil after the response/disconnect.
// Hold an abandoned marker longer than that grace period, then allow future
// reports to recover if the isolate survives cancellation of the old request.
export const HTTP_INLINE_MONITOR_LEASE_MS = 60_000;
const httpInlineInFlight = new Map();

// Only the optional HTTP lane gets admission control and a deadline for the
// whole operation, not just its last RPC. D1 has no independently cancellable
// statement API. After timeout, suppress further report I/O and any ACK, and
// keep the slot until the outstanding promise settles (not until the timer
// returns). A timeout must not open another queue of hung work for this node.
export async function persistHttpInlineMonitorReport(env, node, input, backlog, historyCheck, remainingMs = HTTP_INLINE_MONITOR_BUDGET_MS, ctx = null) {
  const budget = Math.min(HTTP_INLINE_MONITOR_BUDGET_MS, Math.floor(remainingMs));
  const now = Date.now();
  if (!(budget > 0) || !input || !MONITOR_ID.test(node) || !packedContext(env, now)) return null;
  for (const [id, lease] of httpInlineInFlight) {
    if (lease.expiresAt <= now) httpInlineInFlight.delete(id);
  }
  if (httpInlineInFlight.has(node) || httpInlineInFlight.size >= HTTP_INLINE_MONITOR_MAX_INFLIGHT) return null;
  const lease = {expiresAt:now+HTTP_INLINE_MONITOR_LEASE_MS};
  httpInlineInFlight.set(node, lease);
  const deadline = performance.now() + budget;
  let expired = false;
  const checkActive = () => {
    if (expired || performance.now() >= deadline || httpInlineInFlight.get(node) !== lease) {
      throw new Error('optional HTTP monitoring deadline exceeded');
    }
  };
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => {
      expired = true;
      resolve(null);
    }, budget);
  });
  const work = persistInlineMonitorReport(env, node, input, backlog, historyCheck, now, checkActive)
    .finally(() => {
      if (httpInlineInFlight.get(node) === lease) httpInlineInFlight.delete(node);
    });
  try {
    // Keep only this one admitted I/O chain alive to finish cleanup. No
    // deferred retry is scheduled. The lease also covers runtime cancellation
    // if the chain never reaches its finally block.
    try { ctx?.waitUntil?.(work); } catch {}
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function inlineMonitorEvents(input, replay) {
  if (!inlineID(input?.id)
      || new TextEncoder().encode(JSON.stringify(input)).byteLength > INLINE_MONITOR_BYTES) return null;
  try { return parseMonitorResultBatch(input, replay); }
  catch { return null; }
}

function inlineMonitorAck(events, receipt, id) {
  if (!events || !Array.isArray(receipt?.accepted) || !Array.isArray(receipt?.rejected)) return null;
  const idOf = ({id, revision, checked_at}) => id + ':' + revision + ':' + checked_at;
  const outstanding = new Set(events.map(idOf));
  for (const result of [...receipt.accepted, ...receipt.rejected]) {
    if (!outstanding.delete(idOf(result))) return null;
  }
  return outstanding.size === 0 ? id : null;
}

export async function persistInlineMonitorReport(env, node, input, backlog, historyCheck, now = Date.now(), checkActive = null) {
  if (!input || !MONITOR_ID.test(node) || !packedContext(env, now)) return null;
  try {
    checkActive?.();
    const live = inlineMonitorEvents(input, false);
    if (!live || !await isKnownMonitorNode(env.DB, node)) return null;
    checkActive?.();
    const cutover = packedCutover(env), until = packedEnd(env);
    const packedSample = sample => sample.checked_at >= cutover && (!until || sample.checked_at < until);
    const packedLive = live.filter(packedSample), legacyLive = live.filter(sample=>!packedSample(sample));
    const history = !until || now < until ? inlineMonitorEvents(backlog, true) : null;
    const replayId = history ? backlog.id : inlineID(historyCheck) ? historyCheck : null;
    // A report can cross a storage cutover even when its configured Agent
    // lease is still valid. Use the same sample-time split as the old route.
    const legacy = legacyLive.length
      ? await storeMonitorResults(env.DB,node,legacyLive,now,checkActive) : {accepted:[],rejected:[]};
    checkActive?.();
    let result = {live:legacy,historyReceipt:null};
    if (packedLive.length) {
      const response = await stubFor(env, node).fetch('https://monitor.internal/reports-inline', {
        method: 'POST', body: JSON.stringify({node,live:packedLive,history,replayId,now}),
        // Preserve the existing WSS RPC timeout. On HTTP don't abandon
        // tracking an RPC already sent just because the caller timed out.
        ...(checkActive ? {} : {signal: AbortSignal.timeout(2000)})
      });
      checkActive?.();
      if (!response.ok) return null;
      result=await response.json();
      checkActive?.();
      result.live.accepted.push(...legacy.accepted);
      result.live.rejected.push(...legacy.rejected);
    }
    const liveId = inlineMonitorAck(live, result.live, input.id);
    if (!liveId) return null;
    checkActive?.();
    return {
      liveId,
      accepted: result.live.accepted.length > 0,
      historyId: result.historyReceipt ? replayId : null,
      historyAccepted: result.historyReceipt?.accepted ?? 0,
      historyRejected: result.historyReceipt?.rejected ?? 0
    };
  } catch {
    // An optional monitoring lane may fail without rejecting live metrics.
    return null;
  }
}

export async function handleMonitorAgent(request, env, now = Date.now()) {
  try {
    if (request.method !== 'GET' && request.method !== 'POST') {
      return completeJSON({ error: 'monitorMethodNotAllowed', code: 405 }, 405, { Allow: 'GET, POST' });
    }
    if (new URL(request.url).search) throw new MonitorInputError('monitorInvalidRequest');
    if (!await agentAuthorized(request.headers.get('Authorization'), env.API_SECRET)) {
      return completeJSON({ error: 'monitorUnauthorized', code: 401 }, 401);
    }
    const node = request.headers.get('X-Server-ID');
    if (!node || !MONITOR_ID.test(node)) throw new MonitorInputError('monitorInvalidNode');
    if (!await isKnownMonitorNode(env.DB, node)) return completeJSON({ error: 'monitorNodeMissing', code: 404 }, 404);
    const packed = packedContext(env,now);
    const until = packedEnd(env);
    const acceptingReplay = packed && (!until || now<until);
    if (request.method === 'GET') {
      return completeJSON({ schema: MONITOR_SCHEMA, lease_seconds: MONITOR_LEASE_SECONDS, ...(acceptingReplay ? {history_replay:1,offline_grace_seconds:10800,replay_floor_ms:packed.from,history_inline:1} : {}), tasks: await listMonitorPlan(env.DB, node, request.headers.get(MONITOR_INTERVAL_CAPABILITY_HEADER) === '2', request.headers.get(MONITOR_TRACE_CAPABILITY_HEADER) === '1') });
    }
    const replay = request.headers.get('X-Monitor-History') === '1';
    if (replay && !acceptingReplay) throw new MonitorInputError('monitorReplayUnavailable',409);
    const data = await readMonitorResultBatch(request,replay);
    const cutoff = packedCutover(env);
    // Split by the sample time, not arrival time. A skewed-in-bound Agent can
    // send the first new-hour sample before UTC rollover and vice versa.
    const isPacked = sample => cutoff && sample.checked_at>=cutoff && (!until || sample.checked_at<until);
    const next = data.filter(sample=>replay || isPacked(sample));
    const legacy = replay ? [] : data.filter(sample=>!isPacked(sample));
    const packedResult = {accepted:[],rejected:[]};
    if (next.length) {
      const response = await stubFor(env,node).fetch('https://monitor.internal/reports',{
        method:'POST',body:JSON.stringify({node,events:next,replay,now})
      });
      if (!response.ok) throw new MonitorInputError('monitorUnavailable',503);
      Object.assign(packedResult,await response.json());
    }
    const oldResult=legacy.length ? await storeMonitorResults(env.DB,node,legacy,now) : {accepted:[],rejected:[]};
    return completeJSON({schema:MONITOR_SCHEMA,accepted:[...packedResult.accepted,...oldResult.accepted],rejected:[...packedResult.rejected,...oldResult.rejected]});
  } catch (error) {
    return failure(error);
  }
}
