// Independent flag: reading/writing this row never rewrites site options or metric history.
// No isolate-local cache: a completed toggle also applies before serving cached metric data.
import { MAX_HISTORY_HOURS } from '../../database/historySampling.js';
import { checkAuth, hasAppPasswordAccess, simpleAuthResponse } from '../../middleware/auth.js';
import { getServerDetail } from '../../utils/cache.js';
import { getRealtimeStateForServers } from '../../handlers/dashboard.js';
import { createSuccessResponse, createBadRequestResponse, createNotFoundResponse, createUnauthorizedResponse, createErrorResponse } from '../../utils/errors.js';
import { getOnlineHistory } from './onlineHistory.js';
import { getHistoryInstallation, setHistoryEnabled } from './lifecycle.js';

const RUNTIMES = Object.freeze({
  '0.1.0': Object.freeze({ onlineDays: Object.freeze([1, 7, 30]), maxHours: 720, getOnlineHistory })
});
const BASE = '0.1.0';
const NO_STORE = { 'Cache-Control': 'private, no-store' };

function historyRuntime(version) {
  return Object.hasOwn(RUNTIMES, version) ? RUNTIMES[version] : null;
}
export const hasHistoryRuntime = version => Boolean(historyRuntime(version));

async function getEnabledRuntime(db) {
  const { enabled, version } = await getHistoryInstallation(db);
  return enabled ? historyRuntime(version) : null;
}

export function historyCapabilities(enabled, version = BASE) {
  const runtime = enabled ? historyRuntime(version) : null;
  return {
    enabled: Boolean(runtime),
    online_history_days: runtime ? [...runtime.onlineDays] : [],
    metric_history_max_hours: runtime?.maxHours ?? 168
  };
}

export async function getAdvancedHistoryCapabilities(db) {
  const { enabled, version } = await getHistoryInstallation(db);
  return historyCapabilities(enabled, version);
}

export async function handleSetAdvancedHistory({ env, data }) {
  if (typeof data.enabled !== 'boolean') return createBadRequestResponse('enabled must be a boolean');
  if (!await setHistoryEnabled(env.DB, data.enabled)) return createNotFoundResponse('pluginNotInstalled');
  return createSuccessResponse({ advanced_history: await getAdvancedHistoryCapabilities(env.DB) }, NO_STORE);
}

function unavailable() {
  return new Response(JSON.stringify({ error: 'Advanced history plugin disabled', code: 404 }), {
    status: 404, headers: { 'Content-Type': 'application/json', ...NO_STORE }
  });
}

// Extension point called only for non-core history periods, before data/cache access.
export async function checkExtendedMetricHistory(db, hours, isLoggedIn) {
  if (hours !== MAX_HISTORY_HOURS) return createBadRequestResponse('Invalid hours parameter');
  if ((await getEnabledRuntime(db))?.maxHours !== hours) return unavailable();
  return isLoggedIn ? null : createUnauthorizedResponse();
}

export async function handleServerOnlineHistoryAPI(request, env, sys) {
  const runtime = await getEnabledRuntime(env.DB);
  if (!runtime) return unavailable();
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const days = Number(searchParams.get('days') ?? 1);
  if (!id) return createBadRequestResponse('Missing ID');
  if (!runtime.onlineDays.includes(days)) return createBadRequestResponse('Invalid days parameter');

  const isLoggedIn = await checkAuth(request, env, sys);
  const canViewPrivate = isLoggedIn || hasAppPasswordAccess(request, sys);
  if (sys.is_public !== 'true' && !canViewPrivate) return simpleAuthResponse();

  const server = await getServerDetail(env.DB, id, canViewPrivate);
  if (!server) return createNotFoundResponse('Server not found');
  if ((days > 1 && !canViewPrivate) || (days === 30 && !isLoggedIn)) {
    return createUnauthorizedResponse();
  }

  try {
    const { latestReportUpdates } = await getRealtimeStateForServers(env, [id]);
    const timestamps = latestReportUpdates.flatMap(update => update.samples.map(sample => Number(sample.ts)));
    return createSuccessResponse(await runtime.getOnlineHistory(env.DB, server, days, Date.now(), timestamps), {
      'Cache-Control': 'private, no-store'
    });
  } catch (error) {
    return createErrorResponse(error);
  }
}
