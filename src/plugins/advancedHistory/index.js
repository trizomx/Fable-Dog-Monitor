// Independent flag: reading/writing this row never rewrites site options or metric history.
// No isolate-local cache: a completed toggle also applies before serving cached metric data.
import { MAX_HISTORY_HOURS } from '../../database/historySampling.js';
import { checkAuth, hasAppPasswordAccess, simpleAuthResponse } from '../../middleware/auth.js';
import { getServerDetail } from '../../utils/cache.js';
import { getRealtimeStateForServers } from '../../handlers/dashboard.js';
import { createSuccessResponse, createBadRequestResponse, createNotFoundResponse, createUnauthorizedResponse, createErrorResponse } from '../../utils/errors.js';
import { getOnlineHistory } from './onlineHistory.js';

const SETTING_KEY = 'plugin:advanced_history:enabled';
const ONLINE_DAYS = [1, 7, 30];
const NO_STORE = { 'Cache-Control': 'private, no-store' };

async function isAdvancedHistoryEnabled(db) {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(SETTING_KEY).first();
  // Upgrade without a migration. Malformed existing values do not enable the feature.
  return row === null || row.value === 'true';
}

function capabilities(enabled) {
  return {
    enabled,
    online_history_days: enabled ? [...ONLINE_DAYS] : [],
    metric_history_max_hours: enabled ? MAX_HISTORY_HOURS : 168
  };
}

export async function getAdvancedHistoryCapabilities(db) {
  return capabilities(await isAdvancedHistoryEnabled(db));
}

export async function handleGetPlugins({ env }) {
  return createSuccessResponse({ advanced_history: await getAdvancedHistoryCapabilities(env.DB) }, NO_STORE);
}

export async function handleSetAdvancedHistory({ env, data }) {
  if (typeof data.enabled !== 'boolean') return createBadRequestResponse('enabled must be a boolean');
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(SETTING_KEY, String(data.enabled)).run();
  return createSuccessResponse({ advanced_history: capabilities(data.enabled) }, NO_STORE);
}

function unavailable() {
  return new Response(JSON.stringify({ error: 'Advanced history plugin disabled', code: 404 }), {
    status: 404, headers: { 'Content-Type': 'application/json', ...NO_STORE }
  });
}

// Extension point called only for non-core history periods, before data/cache access.
export async function checkExtendedMetricHistory(db, hours, isLoggedIn) {
  if (hours !== MAX_HISTORY_HOURS) return createBadRequestResponse('Invalid hours parameter');
  if (!await isAdvancedHistoryEnabled(db)) return unavailable();
  return isLoggedIn ? null : createUnauthorizedResponse();
}

export async function handleServerOnlineHistoryAPI(request, env, sys) {
  if (!await isAdvancedHistoryEnabled(env.DB)) return unavailable();
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const days = Number(searchParams.get('days') ?? 1);
  if (!id) return createBadRequestResponse('Missing ID');
  if (!ONLINE_DAYS.includes(days)) return createBadRequestResponse('Invalid days parameter');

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
    return createSuccessResponse(await getOnlineHistory(env.DB, server, days, Date.now(), timestamps), {
      'Cache-Control': 'private, no-store'
    });
  } catch (error) {
    return createErrorResponse(error);
  }
}
