import { normalizeTrafficResetSchedule, normalizeTrafficRecurrence } from '../shared/traffic-reset-schedule.js';
import { optIntoRenewalScan } from '../features/renewal/store.js';
import { makeRenewalSchedule } from '../features/renewal/schedule.js';
import { expiryWallTime, normalizeExpiryZone, parseExpiryWallTime } from '../shared/expiry-schedule.js';
import { collectDateNotices } from '../features/publicNotices/events.js';
import { discardAlertScope } from '../features/publicNotices/alerts.js';
import { OFFLINE_HISTORY_BATCH_LIMIT } from '../shared/offline-history-settings.js';
import { publicNoticeAdminActions } from '../features/publicNotices/handlers.js';
import { normalizeNotificationDelivery, notificationDeliveryDraft, withNotificationChannel, NOTIFICATION_CATEGORIES } from '../shared/notification-channels.js';
import { migrationAdminActions } from '../features/agentMigration/handlers.js';
import { agentUpgradeAdminActions } from '../features/agentUpgrade/handlers.js';
import { monitorAdminActions } from '../features/monitoring/handlers.js';
import { buildAuthCookie, buildClearAuthCookie, buildUaCookie, buildClearUaCookie, checkAuth, simpleAuthResponse, validateCredentials, generateToken, hasAppPasswordAccess } from '../middleware/auth.js';
import { getLatestMetricsForAllServers } from '../database/schema.js';
import { getAllServers, clearServersListCache } from '../utils/cache.js';
import { isValidThemeOptions, isWssReportConfigured, isWssReportEnabled, normalizeBooleanSetting, normalizeBillingNoticeOverrides, normalizeDefaultLanguage, normalizeDisplayMode, normalizeExpireNotificationTime, normalizeExpireReminder, normalizeFrontendWsTimeoutMinutes, normalizeLongHistoryPoints, normalizeNotificationLanguage, normalizeNotificationTemplate, normalizeNotificationTimezone, normalizeNotificationWebhookBody, normalizeNotificationWebhookFormat, normalizeNotificationWebhookHeaders, normalizeNotificationWebhookMethod, normalizePreferredTheme, normalizeResourceAlertRules, normalizeResourceAlertRule, RESOURCE_ALERT_RULES_MAX, normalizeTgNotify, normalizeWssReportHours, saveSiteOptions, saveAppearanceOptions, saveThemeOptions, validateAppPassword, validateUserAgent, SITE_FIELDS, APPEARANCE_FIELDS, IMPORTABLE_SITE_FIELDS, IMPORTABLE_APPEARANCE_FIELDS, loadSiteSettings, loadAppearanceOptions } from '../utils/settings.js';
import { mergeMetricsIntoServer } from '../utils/metrics.js';
import { normalizePctOrNull } from '../utils/traffic.js';
import { verifyTurnstileToken, hashPassword } from '../utils/common.js';
import { AppError, createSuccessResponse, createBadRequestResponse, createUnauthorizedResponse, createErrorResponse } from '../utils/errors.js';
import { ensureServerExpiryColumns, ensureTrafficResetColumns, addServerColumns } from '../database/updateDatabase.js';
import { clearResourceAlertState, isSmtpNotificationTarget, isValidSmtpNotificationToken, sendNotification } from '../services/notification.js';
import { getNotificationMessages } from '../services/notificationMessages.js';
import { HISTORY_PARTITION_PICK_SQL, insertServerWithPartition } from '../database/indexOptimization.js';
import { isValidTrafficCorrection, normalizeConnectionMode, normalizePingMode, normalizeWssReportInterval, validateAgentConfigInput, validatePingNode, validateNetworkInterfaces } from '../utils/agentConfig.js';
import { scheduleAgentConfigChanged, scheduleAgentReportModeChanged } from '../utils/agentConfigNotify.js';
import { detectBillingCycle, detectCurrencySymbol, normalizeBillingCycle, normalizeCurrency, normalizePrice, renewExpireDateIfNeeded } from '../utils/serverBilling.js';
import { THEME_PREVIEW_AUTH_TTL_SECONDS } from '../utils/config.js';
import { handleGetPlugins, handleInstallPlugin, handleInstallStorePlugin, handleSetPluginVersion, handleSetImportedPlugin, handleRemovePlugin } from '../plugins/store/index.js';
import { handleGetPluginCatalog } from '../plugins/store/catalog.js';
import { handleSetAdvancedHistory } from '../plugins/advancedHistory/index.js';
import { handleSetKomariCompat } from '../plugins/komariCompat/lifecycle.js';
import { beginTotpLogin, finishTotpLogin, handleTotpAction } from '../features/totp/handlers.js';
import { handlePasskeyAction } from './passkey.js';

const PING_NODE_FIELDS = ['custom_ct', 'custom_cu', 'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4'];
const THEME_PREVIEW_AUTH_COOKIE = 'cfsm_theme_preview_auth';
const DURABLE_OBJECTS_WEBSOCKET_MESSAGE_BILLING_RATIO = 20;

// 导入服务器：分区号在同一条 INSERT 内分配，优先沿用文件里的 history_partition_id（若空闲），
// 否则取最小空闲值。与新增共用同一套表达式，避免与并发新增撞号。
const IMPORT_SERVER_SQL = `
  WITH pref(p) AS (SELECT ?),
  next AS (
    SELECT ${HISTORY_PARTITION_PICK_SQL} AS pid
    FROM pref
  )
  INSERT INTO servers (id, name, server_group, region, tags, note, price, billing_cycle, auto_renewal,
    currency, expire_date, expire_at_ms, expire_timezone, renewal_schedule,
    traffic_limit, traffic_calc_type, "interface", reset_day, traffic_reset_time, traffic_reset_timezone, traffic_reset_recurrence, collect_interval, report_interval, wss_report_interval, connection_mode, ping_mode,
    auto_update, custom_ct, custom_cu, custom_cm, custom_bd, node_1, node_2, node_3, node_4, rx_correction, tx_correction,
    offline_notify_disabled, is_hidden, sort_order, history_partition_id, timestamp, traffic_alert_percent)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, pid, ?, ?
  FROM next
  WHERE pid IS NOT NULL
`;

function toUsageNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function isDurableObjectsHibernationInvocationType(value) {
  const type = String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!type) return false;
  return type.includes('hibernation') || (type.includes('websocket') && type.includes('message'));
}

function normalizeBooleanFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true' ? '1' : '0';
}

function normalizeServerRegion(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
}

function normalizeServerBillingData(data = {}, legacyAdvance = true) {
  const billingCycle = normalizeBillingCycle(data.billing_cycle || detectBillingCycle(data.price));
  const autoRenewal = normalizeBooleanFlag(data.auto_renewal);

  let exact;
  if (data.expire_mode === 'precise') {
    exact = parseExpiryWallTime(data.expire_at_local, data.expire_timezone, data.expire_disambiguation);
    if (!exact) return null;
  } else if (data.expire_at_ms != null && data.expire_mode !== 'date') {
    const zone = normalizeExpiryZone(data.expire_timezone);
    const wall = expiryWallTime(data.expire_at_ms, zone);
    if (!wall || data.expire_at_ms % 1000 !== 0) return null;
    exact = {expire_at_ms:data.expire_at_ms,expire_timezone:zone,expire_date:wall.slice(0,10)};
  }
  return {
    price: normalizePrice(data.price),
    billing_cycle: billingCycle,
    auto_renewal: autoRenewal,
    currency: normalizeCurrency(data.currency || detectCurrencySymbol(data.price) || '¥'),
    ...(exact || {
      expire_date: renewExpireDateIfNeeded(data.expire_date || '', billingCycle, legacyAdvance && autoRenewal).expire_date,
      expire_at_ms:null, expire_timezone:null
    }),
    precise: Boolean(exact)
  };
}

function isValidUUID(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

function isValidName(name) {
  return name && typeof name === 'string' && name.trim().length > 0 && name.length <= 100;
}

function isMissingColumnError(error) {
  const message = error?.message || String(error);
  return /no such column|has no column/i.test(message);
}

async function handleServerMutationError(db, error, fallbackMessage) {
  if (isMissingColumnError(error)) {
    console.warn('检测到数据库字段缺失，尝试添加缺失字段...');
    await addServerColumns(db);
    return createBadRequestResponse('dbColumnsAdded');
  }

  const errMsg = error?.message || String(error);
  return createBadRequestResponse(errMsg || fallbackMessage);
}

function sanitizeCspDomains(input) {
  if (!input || typeof input !== 'string') return '';
  return input
    .split(',')
    .map(s => s.trim())
    .map(normalizeCspOrigin)
    .filter(Boolean)
    .filter((domain, index, arr) => arr.indexOf(domain) === index)
    .join(',');
}

function normalizeCspOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw || /[\s;"']/.test(raw)) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return '';
    if (url.username || url.password || url.search || url.hash) return '';
    if (url.pathname && url.pathname !== '/') return '';
    return url.origin;
  } catch (_) {
    return '';
  }
}

function normalizePingNodeFields(source, fields = PING_NODE_FIELDS) {
  const values = {};
  for (const field of fields) {
    if (source?.[field] === undefined) continue;
    const result = validatePingNode(source[field]);
    if (!result.valid) {
      return { valid: false, field };
    }
    // Keep the disabled-node sentinel as text so D1 does not coerce it to 0.0 in TEXT columns.
    values[field] = source[field] === 0 || source[field] === '0' ? '0' : result.value;
  }
  return { valid: true, values };
}

function normalizeImportedPingNodeValue(value) {
  return value === null || value === undefined ? '' : value;
}

function normalizeNetworkInterfaceField(value) {
  const result = validateNetworkInterfaces(value);
  if (!result.valid) {
    return { valid: false, value: '' };
  }
  return { valid: true, value: result.value };
}

function hasAppearanceInput(settings) {
  if (settings.appearance_options !== undefined) return true;
  return APPEARANCE_FIELDS
    .filter(field => field !== 'theme_options')
    .some(field => settings[field] !== undefined);
}

function extractBearerToken(request) {
  const authHeader = request.headers.get('Authorization') || '';
  const parts = authHeader.trim().split(/\s+/);
  return parts[0] === 'Bearer' && parts[1] ? parts[1] : '';
}

function buildThemePreviewUrl(request, themeUrl) {
  const previewUrl = new URL('/', request.url);
  previewUrl.searchParams.set('theme_url', themeUrl);
  return previewUrl.toString();
}

function buildThemePreviewAuthCookie(request, token) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${THEME_PREVIEW_AUTH_COOKIE}=${encodeURIComponent(token)}; Max-Age=${THEME_PREVIEW_AUTH_TTL_SECONDS}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

function buildClearThemePreviewAuthCookie(request) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${THEME_PREVIEW_AUTH_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

function createSuccessResponseWithCookies(data, cookies = []) {
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
  for (const cookie of cookies) {
    if (cookie) headers.append('Set-Cookie', cookie);
  }
  return new Response(JSON.stringify(data), { status: 200, headers });
}

function normalizeThemeUrl(value) {
  if (value === undefined) return undefined;
  const raw = String(value || '').trim();
  if (!raw) return '';

  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return null;
    if (url.hostname !== 'github.com') return null;
    if (url.username || url.password || url.search || url.hash) return null;

    const parts = url.pathname.split('/').filter(Boolean);
    const ref = parts[3];
    if (
      parts.length < 4 ||
      parts[2] !== 'tree' ||
      !/^[A-Za-z0-9._-]+$/.test(parts[0]) ||
      !/^[A-Za-z0-9._-]+$/.test(parts[1]) ||
      !/^[A-Za-z0-9._-]+$/.test(ref) ||
      parts.some(part => part === '.' || part === '..' || /[%\\]/.test(part))
    ) {
      return null;
    }

    return `https://github.com/${parts.join('/')}`;
  } catch (_) {
    return null;
  }
}

function getThemeRawIndexUrl(themeUrl) {
  const normalized = normalizeThemeUrl(themeUrl);
  if (!normalized) return '';

  const url = new URL(normalized);
  const parts = url.pathname.split('/').filter(Boolean);
  const owner = parts[0];
  const repo = parts[1];
  const ref = parts[3];
  const themePath = [owner, repo, ref, ...parts.slice(4)]
    .map(part => encodeURIComponent(part))
    .join('/');
  return `https://raw.githubusercontent.com/${themePath}/index.html`;
}

async function validateThemeUrlAvailable(themeUrl) {
  if (!themeUrl) return true;

  const rawIndexUrl = getThemeRawIndexUrl(themeUrl);
  if (!rawIndexUrl) return false;

  try {
    const res = await fetch(rawIndexUrl, {
      method: 'GET',
      headers: { 'User-Agent': 'CFSM-Theme-Validate' }
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

async function deleteServer(db, id) {
  try {
    const stmt1 = db.prepare(`PRAGMA foreign_key_list(metrics_history)`);
    const result1 = await stmt1.all();
    if (result1.results.length > 0) {
      await db.prepare('DELETE FROM metrics_history WHERE server_id = ?').bind(id).run();
    }

    const stmt2 = db.prepare(`PRAGMA foreign_key_list(metrics_history_old)`);
    const result2 = await stmt2.all();
    if (result2.results.length > 0) {
      await db.prepare('DELETE FROM metrics_history_old WHERE server_id = ?').bind(id).run();
    }

    await db.prepare('DELETE FROM servers WHERE id = ?').bind(id).run();
  } catch (err) {
    throw err;
  }
}

function getUtcTodayRange() {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const end = new Date(start.getTime() + 86400000 - 1);
  return {
    date: start.toISOString().slice(0, 10),
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
    startTime: start.toISOString(),
    endTime: end.toISOString()
  };
}

function getUtcYesterdayRange() {
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(todayStart.getTime() - 86400000);
  const end = new Date(todayStart.getTime() - 1);
  return {
    date: start.toISOString().slice(0, 10),
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
    startTime: start.toISOString(),
    endTime: end.toISOString()
  };
}

async function cloudflareGraphql(query, variables, token) {
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ query, variables })
  });
  const data = await response.json();
  if (!response.ok || data.errors) {
    const message = data.errors && data.errors.length > 0 ? data.errors.map(e => e.message).join('; ') : 'Cloudflare GraphQL request failed';
    throw new Error(message);
  }
  return data.data;
}

function estimateDurableObjectsWebSocketBillableRequests(messages) {
  const count = toUsageNumber(messages);
  if (count <= 0) return 0;
  return Math.ceil(count / DURABLE_OBJECTS_WEBSOCKET_MESSAGE_BILLING_RATIO);
}

export function estimateDurableObjectsBillableRequests(breakdown = {}) {
  if (breakdown === null || typeof breakdown !== 'object') {
    return estimateDurableObjectsWebSocketBillableRequests(breakdown);
  }

  const httpRequests = toUsageNumber(breakdown.httpRequests);
  const hibernationWakeups = toUsageNumber(breakdown.hibernationWakeups);
  const inboundWebSocketMessages = toUsageNumber(breakdown.inboundWebSocketMessages);

  return Math.ceil(httpRequests) +
    Math.ceil(hibernationWakeups) +
    estimateDurableObjectsWebSocketBillableRequests(inboundWebSocketMessages);
}

export function summarizeDurableObjectsUsage(invocationGroups = [], periodicGroups = []) {
  const summary = {
    httpRequests: 0,
    hibernationWakeups: 0,
    inboundWebSocketMessages: 0,
    outboundWebSocketMessages: 0,
    rawRequests: 0,
    billableRequests: 0
  };

  for (const group of invocationGroups || []) {
    const requests = toUsageNumber(group?.sum?.requests);
    summary.rawRequests += requests;
    if (isDurableObjectsHibernationInvocationType(group?.dimensions?.type)) {
      summary.hibernationWakeups += requests;
    } else {
      summary.httpRequests += requests;
    }
  }

  for (const group of periodicGroups || []) {
    summary.inboundWebSocketMessages += toUsageNumber(group?.sum?.inboundWebsocketMsgCount);
    summary.outboundWebSocketMessages += toUsageNumber(group?.sum?.outboundWebsocketMsgCount);
  }

  summary.billableRequests = estimateDurableObjectsBillableRequests(summary);
  return summary;
}

async function fetchCloudflareUsage(token, accountId, range) {
  const query = `query CloudflareUsage($accountTag: string!, $start: Date, $end: Date, $startTime: Time!, $endTime: Time!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        d1AnalyticsAdaptiveGroups(
          limit: 10000
          filter: { date_geq: $start, date_leq: $end }
        ) {
          sum { rowsRead rowsWritten }
          dimensions { databaseId }
        }
        workersInvocationsAdaptive(
          limit: 10000
          filter: { datetime_geq: $startTime, datetime_leq: $endTime }
        ) {
          sum { requests }
        }
        durableObjectsInvocationsAdaptiveGroups(
          limit: 10000
          filter: { date_geq: $start, date_leq: $end }
        ) {
          sum { requests }
          dimensions { type }
        }
        durableObjectsPeriodicGroups(
          limit: 10000
          filter: { date_geq: $start, date_leq: $end }
        ) {
          sum { duration inboundWebsocketMsgCount outboundWebsocketMsgCount }
        }
      }
    }
  }`;
  const data = await cloudflareGraphql(query, {
    accountTag: accountId,
    start: range.start,
    end: range.end,
    startTime: range.startTime,
    endTime: range.endTime
  }, token);
  const account = data.viewer?.accounts?.[0] || {};
  const groups = account.d1AnalyticsAdaptiveGroups || [];
  const usage = groups.reduce((total, group) => {
    total.rowsRead += Number(group.sum?.rowsRead || 0);
    total.rowsWritten += Number(group.sum?.rowsWritten || 0);
    return total;
  }, { rowsRead: 0, rowsWritten: 0 });
  const workersRequests = (account.workersInvocationsAdaptive || []).reduce((total, group) => {
    return total + Number(group.sum?.requests || 0);
  }, 0);
  const durableObjectsUsage = summarizeDurableObjectsUsage(
    account.durableObjectsInvocationsAdaptiveGroups || [],
    account.durableObjectsPeriodicGroups || []
  );
  const durableObjectsDuration = (account.durableObjectsPeriodicGroups || []).reduce((total, group) => {
    return total + Number(group.sum?.duration || 0);
  }, 0);
  return {
    rowsRead: usage.rowsRead,
    rowsWritten: usage.rowsWritten,
    workersRequests,
    durableObjectsRequests: durableObjectsUsage.billableRequests,
    durableObjectsHttpRequests: durableObjectsUsage.httpRequests,
    durableObjectsHibernationWakeups: durableObjectsUsage.hibernationWakeups,
    durableObjectsInboundWebSocketMessages: durableObjectsUsage.inboundWebSocketMessages,
    durableObjectsOutboundWebSocketMessages: durableObjectsUsage.outboundWebSocketMessages,
    durableObjectsRawRequests: durableObjectsUsage.rawRequests,
    durableObjectsRequestsEstimated: true,
    durableObjectsRequestBillingRatio: DURABLE_OBJECTS_WEBSOCKET_MESSAGE_BILLING_RATIO,
    durableObjectsDuration,
    databaseCount: groups.length
  };
}

async function getD1DailyUsage(token, accountId) {
  if (!token) throw new Error('cloudflareTokenRequired');
  if (!accountId) throw new Error('cloudflareAccountIdRequired');

  const todayRange = getUtcTodayRange();
  const yesterdayRange = getUtcYesterdayRange();

  const [todayUsage, yesterdayUsage] = await Promise.all([
    fetchCloudflareUsage(token, accountId, todayRange),
    fetchCloudflareUsage(token, accountId, yesterdayRange)
  ]);

  const yesterday = {
    rowsRead: yesterdayUsage.rowsRead,
    rowsWritten: yesterdayUsage.rowsWritten,
    workersRequests: yesterdayUsage.workersRequests,
    durableObjectsRequests: yesterdayUsage.durableObjectsRequests,
    durableObjectsHttpRequests: yesterdayUsage.durableObjectsHttpRequests,
    durableObjectsHibernationWakeups: yesterdayUsage.durableObjectsHibernationWakeups,
    durableObjectsInboundWebSocketMessages: yesterdayUsage.durableObjectsInboundWebSocketMessages,
    durableObjectsOutboundWebSocketMessages: yesterdayUsage.durableObjectsOutboundWebSocketMessages,
    durableObjectsRawRequests: yesterdayUsage.durableObjectsRawRequests,
    durableObjectsRequestsEstimated: yesterdayUsage.durableObjectsRequestsEstimated,
    durableObjectsRequestBillingRatio: yesterdayUsage.durableObjectsRequestBillingRatio,
    durableObjectsDuration: yesterdayUsage.durableObjectsDuration
  };

  return {
    today: {
      rowsRead: todayUsage.rowsRead,
      rowsWritten: todayUsage.rowsWritten,
      workersRequests: todayUsage.workersRequests,
      durableObjectsRequests: todayUsage.durableObjectsRequests,
      durableObjectsHttpRequests: todayUsage.durableObjectsHttpRequests,
      durableObjectsHibernationWakeups: todayUsage.durableObjectsHibernationWakeups,
      durableObjectsInboundWebSocketMessages: todayUsage.durableObjectsInboundWebSocketMessages,
      durableObjectsOutboundWebSocketMessages: todayUsage.durableObjectsOutboundWebSocketMessages,
      durableObjectsRawRequests: todayUsage.durableObjectsRawRequests,
      durableObjectsRequestsEstimated: todayUsage.durableObjectsRequestsEstimated,
      durableObjectsRequestBillingRatio: todayUsage.durableObjectsRequestBillingRatio,
      durableObjectsDuration: todayUsage.durableObjectsDuration
    },
    yesterday
  };
}

async function handleLoginAction({ request, env, sys, data }) {
  const { username, password } = data;

  if (!username || !password) {
    return createBadRequestResponse('missingCredentials');
  }

  const turnstileEnabled = sys && (sys.turnstile_enabled === 'true' || sys.turnstile_enabled === true);
  const turnstileLoginEnabled = sys && (sys.turnstile_login_enabled === 'true' || sys.turnstile_login_enabled === true);
  const turnstileSecretKey = sys && sys.turnstile_secret_key || '';

  // 携带正确 App 访问口令的第三方客户端（iOS 小组件、脚本等）可跳过人机验证，
  // 但仍需通过下方的用户名/口令校验，App 口令只放宽 Turnstile，不替代登录凭据。
  const appPasswordBypassesTurnstile = hasAppPasswordAccess(request, sys);

  if ((turnstileEnabled || turnstileLoginEnabled) && !appPasswordBypassesTurnstile) {
    const turnstileToken = request.headers.get('X-Turnstile-Token');
    const isTurnstileVerified = await verifyTurnstileToken(turnstileToken, turnstileSecretKey);

    if (!isTurnstileVerified) {
      return createErrorResponse(new AppError('verificationFailed', 403));
    }
  }

  const credentialResult = await validateCredentials(username, password, env, sys);

  if (!credentialResult.valid) {
    return createUnauthorizedResponse('invalidCredentials');
  }

  if (credentialResult.needsPasswordUpgrade) {
    try {
      const upgradedPasswordHash = await hashPassword(password);
      await saveSiteOptions(env.DB, { password: upgradedPasswordHash });
      if (sys) {
        sys.password = upgradedPasswordHash;
      }
    } catch (e) {
      console.error('Password hash upgrade failed:', e);
    }
  }

  const challenge = await beginTotpLogin({ env, sys });
  if (challenge) return challenge;
  return issuePasswordSession(request, env, sys);
}

async function issuePasswordSession(request, env, sys) {
  try {
    const token = await generateToken(env, sys);
    return createSuccessResponseWithCookies({
      success: true,
      token: token,
      message: 'loginSuccessful'
    }, [
      buildAuthCookie(request, token),
      buildUaCookie(request, sys?.ua)
    ]);
  } catch (e) {
    return createErrorResponse(e);
  }
}

function handleLogoutAction({ request }) {
  return createSuccessResponseWithCookies({
    success: true
  }, [
    buildClearAuthCookie(request),
    buildClearUaCookie(request),
    buildClearThemePreviewAuthCookie(request)
  ]);
}

function handleClearThemePreviewAuthAction({ request }) {
  return createSuccessResponseWithCookies({
    success: true
  }, [
    buildClearThemePreviewAuthCookie(request)
  ]);
}

const PUBLIC_ADMIN_ACTION_HANDLERS = {
  login: handleLoginAction,
  totp_login_verify: context => finishTotpLogin(context, () => issuePasswordSession(context.request, context.env, context.sys)),
  passkey_login_options: handlePasskeyAction,
  passkey_login_verify: handlePasskeyAction,
  logout: handleLogoutAction,
  clear_theme_preview_auth: handleClearThemePreviewAuthAction
};

export function sanitizeAdminSettings(fullSettings = {}) {
  const { jwt_secret, password, ...safeSettings } = fullSettings || {};
  return {
    ...safeSettings,
    password_configured: Boolean(String(password || '').trim())
  };
}

async function handleGetSettingsAction({ env, sys, loadFullSettings }) {
  const fullSettings = loadFullSettings ? await loadFullSettings() : sys;
  return createSuccessResponse({
    success: true,
    settings: sanitizeAdminSettings(fullSettings),
    api_secret: env.API_SECRET
  });
}

async function handleStartThemePreviewAction({ request, data }) {
  const normalizedThemeUrl = normalizeThemeUrl(data.theme_url);
  if (!normalizedThemeUrl) {
    return createBadRequestResponse('invalidThemeUrl');
  }
  if (!await validateThemeUrlAvailable(normalizedThemeUrl)) {
    return createBadRequestResponse('invalidThemeUrl');
  }

  const token = extractBearerToken(request);
  if (!token) {
    return simpleAuthResponse();
  }

  return createSuccessResponse({
    success: true,
    preview_url: buildThemePreviewUrl(request, normalizedThemeUrl)
  }, {
    'Set-Cookie': buildThemePreviewAuthCookie(request, token)
  });
}

async function handleSaveThemeOptionsAction({ env, sys, data }) {
  const themeOptions = data.theme_options ?? data.settings?.theme_options;
  if (!isValidThemeOptions(themeOptions)) {
    return createBadRequestResponse('invalidThemeOptionsFormat');
  }

  await saveThemeOptions(env.DB, themeOptions);
  if (sys) {
    sys.theme_options = themeOptions;
  }

  return createSuccessResponse({
    success: true,
    theme_options: themeOptions,
    message: 'updateSuccess'
  });
}

async function handleListAction({ env, data }) {
  // 管理后台「刷新缓存」会带 refresh: true，跳过本 isolate 的 120 秒列表缓存直接读 D1
  if (data?.refresh === true) {
    clearServersListCache();
  }

  const servers = await getAllServers(env.DB);
  const latestMetricsMap = await getLatestMetricsForAllServers(env.DB);

  const now = Date.now();
  const ONLINE_THRESHOLD = 300000;
  const stats = {
    total: servers.length,
    online: 0,
    offline: 0,
    total_cpu: 0,
    total_net_in: 0,
    total_net_out: 0,
    avg_cpu: 0
  };

  const serversWithStatus = servers.map(server => {
    const latestMetrics = latestMetricsMap.get(server.id);
    const item = { ...server, region_override: server.region || '' };
    let isOnline = false;

    if (latestMetrics) {
      isOnline = (now - latestMetrics.timestamp) < ONLINE_THRESHOLD;
      mergeMetricsIntoServer(item, latestMetrics);
    } else {
      item.last_updated = 0;
      item.is_online = false;
      item.cpu_cores = 0;
      item.cpu_info = '';
      item.arch = '';
      item.os = '';
      item.agent_version = '';
      item.ip_v4 = '0';
      item.ip_v6 = '0';
      item.boot_time = '';
    }

    item.is_online = isOnline;
    if (!item.region) item.region = server.region || '';
    delete item.bandwidth;

    if (isOnline) {
      stats.online++;
      stats.total_cpu += parseFloat(item.cpu) || 0;
      stats.total_net_in += parseFloat(item.net_in_speed) || 0;
      stats.total_net_out += parseFloat(item.net_out_speed) || 0;
    } else {
      stats.offline++;
    }

    return item;
  });

  if (stats.online > 0) {
    stats.avg_cpu = (stats.total_cpu / stats.online).toFixed(2);
  }

  return createSuccessResponse({
    success: true,
    servers: serversWithStatus,
    stats
  });
}

async function handleD1UsageAction({ data, sys }) {
  const hasCloudflareToken = Object.prototype.hasOwnProperty.call(data, 'cloudflare_token');
  const hasCloudflareAccountId = Object.prototype.hasOwnProperty.call(data, 'cloudflare_account_id');
  const cloudflareToken = hasCloudflareToken ? data.cloudflare_token : (sys?.cloudflare_token || '');
  const cloudflareAccountId = hasCloudflareAccountId ? data.cloudflare_account_id : (sys?.cloudflare_account_id || '');

  try {
    const usage = await getD1DailyUsage(String(cloudflareToken || '').trim(), String(cloudflareAccountId || '').trim());
    return createSuccessResponse({
      success: true,
      usage,
      message: 'd1UsageQueried'
    });
  } catch (e) {
    return createBadRequestResponse(e.message);
  }
}

async function handleSendTestNotificationAction({ data }) {
  const isChannelTest = Object.hasOwn(data, 'notification_channel');
  if (isChannelTest) {
    const config = normalizeNotificationDelivery({ channels: [data.notification_channel], routes: {} });
    if (!config || (config.channels[0].type === 'smtp' && !isValidSmtpNotificationToken(config.channels[0].tg_bot_token))) {
      return createBadRequestResponse('invalidNotificationChannel');
    }
    if (config.channels[0].notification_timezone !== undefined && !validateNotificationCardTimezone(config.channels[0].notification_timezone)) {
      return createBadRequestResponse('invalidNotificationTimezone');
    }
    data = withNotificationChannel(data, config.channels[0]);
  }
  const {
    tg_bot_token,
    tg_chat_id,
    notification_webhook_enabled,
    notification_webhook_url,
    notification_webhook_method,
    notification_webhook_format,
    notification_webhook_headers,
    notification_webhook_body,
    notification_template,
    notification_timezone,
    notification_language,
    expire_notification_time
  } = data;
  const webhookEnabled = normalizeBooleanSetting(notification_webhook_enabled) === 'true';
  if (webhookEnabled) {
    if (!notification_webhook_url || String(notification_webhook_url).trim().length === 0) {
      return createBadRequestResponse('notificationWebhookUrlRequired');
    }
  } else if (isSmtpNotificationTarget(tg_bot_token)) {
    // SMTP 邮件渠道（smtp:// 前缀）视为有效的内置通知目标
  } else if (!tg_bot_token || tg_bot_token.trim().length === 0) {
    return createBadRequestResponse('tgBotTokenRequired');
  }
  try {
    const notificationLanguage = normalizeNotificationLanguage(notification_language);
    const messages = getNotificationMessages({ notification_language: notificationLanguage });
    const result = await sendNotification({
      tg_bot_token,
      tg_chat_id: tg_chat_id || '',
      notification_webhook_enabled: normalizeBooleanSetting(notification_webhook_enabled),
      notification_webhook_url: notification_webhook_url || '',
      notification_webhook_method: normalizeNotificationWebhookMethod(notification_webhook_method),
      notification_webhook_format: normalizeNotificationWebhookFormat(notification_webhook_format),
      notification_webhook_headers: normalizeNotificationWebhookHeaders(notification_webhook_headers),
      notification_webhook_body: normalizeNotificationWebhookBody(notification_webhook_body),
      notification_template: normalizeNotificationTemplate(notification_template),
      notification_timezone: normalizeNotificationTimezone(notification_timezone),
      notification_language: notificationLanguage,
      expire_notification_time: normalizeExpireNotificationTime(expire_notification_time)
    }, messages.testMessage, {
      event: messages.events.test,
      emoji: '✅',
      clients: ['CF Server Monitor'],
      count: 1,
      message: messages.testMessage
    });
    if(result) {
      if (isChannelTest) return createBadRequestResponse('testNotificationFailed');
      console.warn('Test notification failed:', result);
      // 附带具体失败原因，前端 i18n 未命中时会原样展示（不含密码等敏感信息）
      return createBadRequestResponse(`testNotificationFailed: ${result}`);
    }
    return createSuccessResponse({ success: true, message: 'testNotificationSent' });
  } catch (e) {
    return createBadRequestResponse(isChannelTest ? 'testNotificationFailed' : `testNotificationFailed: ${e?.message || e}`);
  }
}

function validateNotificationCardTimezone(value) {
  try {
    if (typeof value !== 'string' || !value.trim() || value.length > 64) return false;
    new Intl.DateTimeFormat('en', { timeZone: value.trim() }).format(0);
    return true;
  } catch {
    return false;
  }
}

async function handleSaveNotificationCard({ env, data }) {
  const { kind, category, channel, id, rule, ids, value, hour, timezone } = data;
  const invalid = () => { throw new Error('invalidNotificationChannel'); };
  if (!['channel', 'delete-channel', 'category', 'resource-rule', 'delete-resource-rule', 'billing-rule', 'delete-alert-category'].includes(kind)) {
    return createBadRequestResponse('invalidNotificationChannel');
  }
  try {
    let revoked;
    if (kind === 'billing-rule') {
      if (!/^\d{1,3}$/.test(String(value ?? '')) || normalizeExpireReminder(value) !== String(Number(value))) invalid();
      const updates = {billing_notice_days:normalizeExpireReminder(value)};
      if (data.overrides !== undefined) {
        if (!data.overrides || typeof data.overrides !== 'object' || Array.isArray(data.overrides)) invalid();
        const overrides = normalizeBillingNoticeOverrides(data.overrides);
        if (Object.keys(overrides).length !== Object.keys(data.overrides).length) invalid();
        updates.billing_notice_overrides = overrides;
      }
      await saveSiteOptions(env.DB, updates);
      try { await collectDateNotices(env.DB, await loadSiteSettings(env.DB)); } catch { /* scheduled retry */ }
      return createSuccessResponse({success:true,message:'saveSuccess'});
    }
    await saveSiteOptions(env.DB, previous => {
      revoked = null; // saveSiteOptions may retry this callback after a concurrent save
      const delivery = notificationDeliveryDraft(previous, normalizeNotificationLanguage(previous.notification_language) === 'zh' ? '原有渠道' : 'Default channel');
      const resources = normalizeResourceAlertRules(previous.resource_alert_rules);
      const previousRule = kind === 'resource-rule' && resources.find(item => item.id === rule?.id);
      const updates = {};
      if (kind === 'channel') {
        const normalized = normalizeNotificationDelivery({ channels: [channel], routes: {} })?.channels[0];
        if (!normalized || (normalized.type === 'smtp' && !isValidSmtpNotificationToken(normalized.tg_bot_token))) invalid();
        if (normalized.notification_timezone !== undefined && !validateNotificationCardTimezone(normalized.notification_timezone)) {
          throw new Error('invalidNotificationTimezone');
        }
        normalized.notification_timezone = normalizeNotificationTimezone(normalized.notification_timezone ?? previous.notification_timezone);
        normalized.notification_language = normalizeNotificationLanguage(normalized.notification_language ?? previous.notification_language);
        normalized.notification_template = normalizeNotificationTemplate(normalized.notification_template ?? previous.notification_template);
        const index = delivery.channels.findIndex(item => item.id === normalized.id);
        if (index >= 0) delivery.channels[index] = normalized;
        else delivery.channels.push(normalized);
      } else if (kind === 'delete-channel') {
        if (typeof id !== 'string') invalid();
        delivery.channels = delivery.channels.filter(item => item.id !== id);
        for (const key of Object.keys(delivery.routes)) delivery.routes[key] = delivery.routes[key].filter(item => item !== id);
        for (const item of resources) {
          if (item.notificationChannelIds) item.notificationChannelIds = item.notificationChannelIds.filter(target => target !== id);
        }
        updates.resource_alert_rules = resources;
      } else if (kind === 'category') {
        if (!NOTIFICATION_CATEGORIES.includes(category) || !Array.isArray(ids)) invalid();
        delivery.routes[category] = ids;
        if (category === 'offline') updates.tg_notify = normalizeTgNotify(value);
        if (category === 'traffic') updates.traffic_alert_threshold = value;
        if (category === 'expiry') {
          if (!validateNotificationCardTimezone(timezone)) throw new Error('invalidNotificationTimezone');
          updates.expire_reminder = normalizeExpireReminder(value);
          updates.expire_notification_time = normalizeExpireNotificationTime(hour);
          updates.expire_notification_timezone = normalizeNotificationTimezone(timezone);
        }
      } else if (kind === 'delete-alert-category') {
        if (!['offline', 'expiry', 'traffic', 'billing'].includes(category)) invalid();
        delete delivery.routes[category];
        const scopes = delivery.publicAlerts || {};
        revoked = scopes[category];
        delete scopes[category];
        delivery.publicAlerts = scopes;
        if (category === 'offline') updates.tg_notify = '0';
        if (category === 'expiry') updates.expire_reminder = '0';
        if (category === 'traffic') updates.traffic_alert_threshold = '0';
        if (category === 'billing') {
          updates.billing_notice_days = '0';
          updates.billing_notice_overrides = {};
        }
      } else if (kind === 'resource-rule') {
        const normalized = normalizeResourceAlertRule(rule);
        if (!normalized || !rule?.id) invalid();
        const index = resources.findIndex(item => item.id === normalized.id);
        if (index >= 0) resources[index] = normalized;
        else {
          if (resources.length >= RESOURCE_ALERT_RULES_MAX) invalid();
          resources.push(normalized);
        }
        updates.resource_alert_rules = resources;
      } else if (kind === 'delete-resource-rule') {
        if (typeof id !== 'string') invalid();
        updates.resource_alert_rules = resources.filter(item => item.id !== id);
      }

      if (['category', 'resource-rule', 'delete-resource-rule'].includes(kind)) {
        const key = kind === 'category' ? category : 'resource:' + (kind === 'delete-resource-rule' ? id : rule.id);
        const scopes = delivery.publicAlerts || {};
        const old = scopes[key];
        const requested = kind === 'delete-resource-rule' ? false : data.showPublicNotice;
        if (requested !== undefined && typeof requested !== 'boolean') invalid();
        if (key !== 'resource') {
          // If the actual trigger changes, an old active episode is not evidence for the new rule.
          const fingerprint = v => v && JSON.stringify([v.metric, v.threshold, v.mode, v.intervalMinutes, [...v.servers].sort()]);
          const changed = kind === 'resource-rule'
            ? fingerprint(resources.find(x => x.id === rule.id)) !== fingerprint(previousRule)
            : kind === 'category' && (category === 'offline' ? String(previous.tg_notify) !== String(updates.tg_notify)
                : category === 'traffic' && String(previous.traffic_alert_threshold) !== String(value));
          if (old && (requested === false || changed)) { revoked = old; delete scopes[key]; }
          if (!scopes[key] && (requested === true || (requested === undefined && old && changed))) {
            scopes[key] = crypto.randomUUID().replaceAll('-', '');
          }
          delivery.publicAlerts = scopes;
        }
      }
      const next = normalizeNotificationDelivery(delivery);
      if (!next) invalid();
      const savedIds = new Set(next.channels.map(item => item.id));
      if ((updates.resource_alert_rules || resources).some(item => item.notificationChannelIds?.some(id => !savedIds.has(id)))) invalid();
      updates.notification_delivery = next;
      return updates;
    });
    if (revoked) await discardAlertScope(env.DB, revoked);
    if (kind === 'category' && category === 'expiry') {
      try { await collectDateNotices(env.DB, await loadSiteSettings(env.DB)); } catch { /* scheduled retry */ }
    }
    return createSuccessResponse({ success: true, message: 'saveSuccess' });
  } catch (error) {
    if (['invalidNotificationChannel', 'invalidNotificationTimezone', 'settingsWriteConflict'].includes(error?.message)) {
      return createBadRequestResponse(error.message);
    }
    console.error('[Notification] Failed to save a notification card:', error?.name);
    return createBadRequestResponse('operationFailed');
  }
}

async function handleSetOfflineHistory({ request, env, ctx, data }) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) {
    return createBadRequestResponse('invalidOfflineHistorySelection');
  }
  const { ids, enabled } = data;
  if (typeof enabled !== 'boolean' || !Array.isArray(ids) ||
      !ids.length || ids.length > OFFLINE_HISTORY_BATCH_LIMIT ||
      ids.some(id => typeof id !== 'string' || !isValidUUID(id))) {
    return createBadRequestResponse('invalidOfflineHistorySelection');
  }

  const uniqueIds = [...new Set(ids)];
  const slots = uniqueIds.map(() => '?').join(',');
  let results;
  try {
    // All-or-nothing if a selected node was removed since the dialog opened.
    ({ results } = await env.DB.prepare(
      `UPDATE servers SET offline_history = ? WHERE id IN (${slots})
       AND (SELECT COUNT(*) FROM servers WHERE id IN (${slots})) = ? RETURNING id`
    ).bind(Number(enabled), ...uniqueIds, ...uniqueIds, uniqueIds.length).all());
  } catch (error) {
    if (isMissingColumnError(error)) {
      await addServerColumns(env.DB);
      return createBadRequestResponse('dbColumnsAdded');
    }
    throw error;
  }

  if (results.length !== uniqueIds.length) return createBadRequestResponse('offlineHistoryNodesChanged');
  clearServersListCache();
  for (const { id } of results) scheduleAgentConfigChanged(env, ctx, id);
  return createSuccessResponse({ enabled, updated: results.length });
}

const AUTHENTICATED_ADMIN_ACTION_HANDLERS = {
  ...monitorAdminActions,
  ...publicNoticeAdminActions,
  ...agentUpgradeAdminActions,
  ...migrationAdminActions,
  set_offline_history: handleSetOfflineHistory,
  totp_status: handleTotpAction,
  totp_setup: handleTotpAction,
  totp_confirm: handleTotpAction,
  totp_reset: handleTotpAction,
  totp_delete: handleTotpAction,
  passkey_list: handlePasskeyAction,
  passkey_register_options: handlePasskeyAction,
  passkey_register_verify: handlePasskeyAction,
  passkey_delete: handlePasskeyAction,
  get_settings: handleGetSettingsAction,
  get_plugins: handleGetPlugins,
  get_plugin_catalog: handleGetPluginCatalog,
  install_plugin: handleInstallPlugin,
  install_store_plugin: handleInstallStorePlugin,
  set_plugin_version: handleSetPluginVersion,
  set_imported_plugin: handleSetImportedPlugin,
  remove_plugin: handleRemovePlugin,
  set_advanced_history: handleSetAdvancedHistory,
  set_komari_compat: handleSetKomariCompat,
  start_theme_preview: handleStartThemePreviewAction,
  save_theme_options: handleSaveThemeOptionsAction,
  list: handleListAction,
  d1_usage: handleD1UsageAction,
  save_notification_card: handleSaveNotificationCard,
  send_test_notification: handleSendTestNotificationAction
};

// 导出时只取与部署无关的站点/外观字段，避免把凭据和环境绑定配置写进备份文件。
function pickExportableSettings(siteSettings = {}, appearanceSettings = {}) {
  const site = {};
  for (const field of IMPORTABLE_SITE_FIELDS) {
    if (siteSettings[field] !== undefined) site[field] = siteSettings[field];
  }
  const appearance = {};
  for (const field of IMPORTABLE_APPEARANCE_FIELDS) {
    if (appearanceSettings[field] !== undefined) appearance[field] = appearanceSettings[field];
  }
  return { site, appearance };
}

function pickImportableFields(source, allowedFields) {
  const picked = {};
  const ignoredFields = [];
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return { picked, ignoredFields };
  }
  for (const [field, value] of Object.entries(source)) {
    if (allowedFields.includes(field)) picked[field] = value;
    else ignoredFields.push(field);
  }
  return { picked, ignoredFields };
}

// 导入设置时只写白名单字段，并按现有保存流程做归一化，避免旧备份把新站点的凭据、
// Turnstile、UA、告警规则等环境相关配置一起覆盖掉。
async function applyImportedSettings({ env, sys, settings }) {
  const siteSource = settings && typeof settings === 'object' ? settings.site : null;
  const appearanceSource = settings && typeof settings === 'object' ? settings.appearance : null;
  const site = pickImportableFields(siteSource, IMPORTABLE_SITE_FIELDS);
  const appearance = pickImportableFields(appearanceSource, IMPORTABLE_APPEARANCE_FIELDS);

  // 主题配置必须是对象，否则整份外观设置会写坏，直接丢弃该字段。
  if (appearance.picked.theme_options !== undefined && !isValidThemeOptions(appearance.picked.theme_options)) {
    delete appearance.picked.theme_options;
    appearance.ignoredFields.push('theme_options');
  }

  // 主题地址必须是合法的 GitHub tree 地址，非法值直接丢弃，避免写进库里再被前端忽略。
  if ('theme_url' in site.picked) {
    const normalizedThemeUrl = normalizeThemeUrl(site.picked.theme_url);
    if (normalizedThemeUrl === null) {
      delete site.picked.theme_url;
      site.ignoredFields.push('theme_url');
    } else {
      site.picked.theme_url = normalizedThemeUrl;
    }
  }

  const siteFields = Object.keys(site.picked);
  const appearanceFields = Object.keys(appearance.picked);
  const ignoredFields = [...new Set([...site.ignoredFields, ...appearance.ignoredFields])];

  if (siteFields.length === 0 && appearanceFields.length === 0) {
    return { imported: false, site: 0, appearance: 0, ignoredFields };
  }

  if (siteFields.length > 0) {
    await saveSiteOptions(env.DB, site.picked);
  }
  if (appearanceFields.length > 0) {
    await saveAppearanceOptions(env.DB, appearance.picked);
  }
  if (sys) {
    Object.assign(sys, appearance.picked, site.picked);
  }

  return {
    imported: true,
    site: siteFields.length,
    appearance: appearanceFields.length,
    ignoredFields
  };
}

export async function handleAdminAPI(request, env, sys, loadFullSettings = null, ctx = null) {
  try {
    const data = await request.json();

    const publicActionHandler = PUBLIC_ADMIN_ACTION_HANDLERS[data.action];
    if (publicActionHandler) {
      return publicActionHandler({ request, env, sys, data, loadFullSettings, ctx });
    }

    if (!await checkAuth(request, env, sys)) {
      return simpleAuthResponse();
    }

    const authenticatedActionHandler = AUTHENTICATED_ADMIN_ACTION_HANDLERS[data.action];
    if (authenticatedActionHandler) {
      return authenticatedActionHandler({ request, env, sys, data, loadFullSettings, ctx });
    }

    if (data.action === 'save_settings') {
      const settings = data.settings || {};
      if (!String(sys?.password || '').trim() && !String(settings.password || '')) {
        return createBadRequestResponse('passwordRequired');
      }
      const normalizedThemeUrl = normalizeThemeUrl(settings.theme_url);
      if (normalizedThemeUrl === null) {
        return createBadRequestResponse('invalidThemeUrl');
      }
      if (normalizedThemeUrl && !await validateThemeUrlAvailable(normalizedThemeUrl)) {
        return createBadRequestResponse('invalidThemeUrl');
      }

      // 如果 turnstile_enabled 或 turnstile_login_enabled 开启，验证 turnstile_site_key 和 turnstile_secret_key 都不为空
      if (settings.turnstile_enabled === 'true' || settings.turnstile_enabled === true || settings.turnstile_login_enabled === 'true' || settings.turnstile_login_enabled === true) {
        if (!settings.turnstile_site_key || settings.turnstile_site_key.trim().length === 0) {
          return createBadRequestResponse('turnstileSiteKeyRequired');
        }
        if (!settings.turnstile_secret_key || settings.turnstile_secret_key.trim().length === 0) {
          return createBadRequestResponse('turnstileSecretKeyRequired');
        }
      }

      // 如果 tg_notify 或 expire_reminder 开启，验证 tg_bot_token 不为空
      const hasResourceAlertRulesInput = settings.resource_alert_rules !== undefined;
      const tgNotify = settings.tg_notify !== undefined
        ? normalizeTgNotify(settings.tg_notify)
        : normalizeTgNotify(sys?.tg_notify);
      const expireReminder = settings.expire_reminder !== undefined
        ? normalizeExpireReminder(settings.expire_reminder)
        : normalizeExpireReminder(sys?.expire_reminder);
      const currentResourceAlertRules = normalizeResourceAlertRules(sys?.resource_alert_rules);
      const normalizedResourceAlertRules = hasResourceAlertRulesInput
        ? normalizeResourceAlertRules(settings.resource_alert_rules)
        : currentResourceAlertRules;
      const resourceAlertEnabled = normalizedResourceAlertRules.length > 0;
      const deliverySupplied = Object.hasOwn(settings, 'notification_delivery');
      const delivery = deliverySupplied ? normalizeNotificationDelivery(settings.notification_delivery) : null;
      if (deliverySupplied && (!delivery || delivery.channels.some(channel =>
        channel.type === 'smtp' && !isValidSmtpNotificationToken(channel.tg_bot_token)))) {
        return createBadRequestResponse('invalidNotificationChannel');
      }
      const channelIds = new Set((delivery || sys?.notification_delivery)?.channels?.map(channel => channel.id) || []);
      if (normalizedResourceAlertRules.some(rule => rule.notificationChannelIds?.some(id => !channelIds.has(id)))) {
        return createBadRequestResponse('invalidNotificationChannel');
      }
      if (!deliverySupplied && sys?.notification_delivery == null && (tgNotify !== '0' || expireReminder !== '0' || resourceAlertEnabled)) {
        const webhookEnabled = settings.notification_webhook_enabled !== undefined
          ? normalizeBooleanSetting(settings.notification_webhook_enabled) === 'true'
          : normalizeBooleanSetting(sys?.notification_webhook_enabled) === 'true';
        const effectiveWebhookUrl = settings.notification_webhook_url !== undefined
          ? settings.notification_webhook_url
          : sys?.notification_webhook_url;
        const effectiveTgBotToken = settings.tg_bot_token !== undefined
          ? settings.tg_bot_token
          : sys?.tg_bot_token;
        if (webhookEnabled) {
          if (!effectiveWebhookUrl || String(effectiveWebhookUrl).trim().length === 0) {
            return createBadRequestResponse('notificationWebhookUrlRequired');
          }
        } else if (isSmtpNotificationTarget(effectiveTgBotToken)) {
          // SMTP 邮件渠道（smtp:// 前缀）视为有效的内置通知目标，允许通过告警门槛校验
        } else if (!effectiveTgBotToken || String(effectiveTgBotToken).trim().length === 0) {
          return createBadRequestResponse('tgBotTokenRequired');
        }
      }

      const pingNodes = normalizePingNodeFields(settings);
      if (!pingNodes.valid) {
        return createBadRequestResponse('invalidPingNodeFormat');
      }

      // UA 必须在任何写库动作之前校验：否则非法值会留下「外观已保存、站点设置未保存」的半成品状态。
      let normalizedUserAgent = '';
      if (settings.ua !== undefined) {
        const uaResult = validateUserAgent(settings.ua);
        if (!uaResult.valid) {
          return createBadRequestResponse('invalidUserAgent');
        }
        normalizedUserAgent = uaResult.value;
      }

      // App 口令同理：长度或字符不合法时直接拒绝，避免落库后被 normalize 静默清空。
      let normalizedAppPassword = '';
      if (settings.app_password !== undefined) {
        const appPasswordResult = validateAppPassword(settings.app_password);
        if (!appPasswordResult.valid) {
          return createBadRequestResponse('invalidAppPassword');
        }
        normalizedAppPassword = appPasswordResult.value;
      }

      if (settings.appearance_options !== undefined && (
        settings.appearance_options === null ||
        typeof settings.appearance_options !== 'object' ||
        Array.isArray(settings.appearance_options)
      )) {
        return createBadRequestResponse('invalidThemeOptionsFormat');
      }

      const shouldSaveAppearanceOptions = hasAppearanceInput(settings);
      const appearanceOptions = {};

      if (shouldSaveAppearanceOptions) {
        const nestedAppearanceOptions = settings.appearance_options || {};
        for (const field of APPEARANCE_FIELDS) {
          const value = field === 'theme_options' ? nestedAppearanceOptions.theme_options : settings[field];
          if (value !== undefined) {
            // CSP 字段格式校验：只允许 https:// 开头的域名，逗号分隔
            if (field === 'csp_static' || field === 'csp_api') {
              appearanceOptions[field] = sanitizeCspDomains(value);
            } else if (field === 'display_mode') {
              appearanceOptions[field] = normalizeDisplayMode(value);
            } else if (field === 'preferred_theme') {
              appearanceOptions[field] = normalizePreferredTheme(value);
            } else if (field === 'default_language') {
              appearanceOptions[field] = normalizeDefaultLanguage(value);
            } else if (field === 'theme_options') {
              if (!isValidThemeOptions(value)) {
                return createBadRequestResponse('invalidThemeOptionsFormat');
              }
              appearanceOptions[field] = value;
            } else {
              appearanceOptions[field] = value;
            }
          }
        }
        await saveAppearanceOptions(env.DB, appearanceOptions);
      }

      const siteOptions = {};
      for (const field of SITE_FIELDS) {
        if (field === 'renewal_schedule_enabled') continue;
        if (settings[field] !== undefined) {
          if (field === 'password') {
            if (settings[field] && settings[field].length > 0) {
              siteOptions[field] = await hashPassword(settings[field]);
            }
          } else if (PING_NODE_FIELDS.includes(field)) {
            siteOptions[field] = pingNodes.values[field];
          } else if (field === 'tg_notify') {
            siteOptions[field] = tgNotify;
          } else if (field === 'expire_reminder') {
            siteOptions[field] = expireReminder;
          } else if (field === 'long_history_points') {
            siteOptions[field] = normalizeLongHistoryPoints(settings[field]);
          } else if (field === 'frontend_ws_timeout_minutes') {
            siteOptions[field] = normalizeFrontendWsTimeoutMinutes(settings[field]);
          } else if (field === 'resource_alert_rules') {
            siteOptions[field] = normalizedResourceAlertRules;
          } else if (['wss_report_enabled', 'public_notice_enabled', 'public_notice_guest_enabled', 'public_notice_guest_shared'].includes(field)) {
            siteOptions[field] = normalizeBooleanSetting(settings[field]);
          } else if (field === 'wss_report_hours') {
            siteOptions[field] = normalizeWssReportHours(settings[field]);
          } else if (field === 'auto_discovery') {
            siteOptions[field] = normalizeBooleanSetting(settings[field]);
          } else if (field === 'show_three_net_details') {
            siteOptions[field] = normalizeBooleanSetting(settings[field]);
          } else if (field === 'notification_timezone') {
            siteOptions[field] = normalizeNotificationTimezone(settings[field]);
          } else if (field === 'notification_language') {
            siteOptions[field] = normalizeNotificationLanguage(settings[field]);
          } else if (field === 'expire_notification_time') {
            siteOptions[field] = normalizeExpireNotificationTime(settings[field]);
          } else if (field === 'notification_webhook_enabled') {
            siteOptions[field] = normalizeBooleanSetting(settings[field]);
          } else if (field === 'notification_webhook_method') {
            siteOptions[field] = normalizeNotificationWebhookMethod(settings[field]);
          } else if (field === 'notification_webhook_format') {
            siteOptions[field] = normalizeNotificationWebhookFormat(settings[field]);
          } else if (field === 'notification_webhook_headers') {
            siteOptions[field] = normalizeNotificationWebhookHeaders(settings[field]);
          } else if (field === 'notification_webhook_body') {
            siteOptions[field] = normalizeNotificationWebhookBody(settings[field]);
          } else if (field === 'notification_delivery') {
            siteOptions[field] = delivery;
          } else if (field === 'notification_template') {
            siteOptions[field] = normalizeNotificationTemplate(settings[field]);
          } else if (field === 'theme_url') {
            siteOptions[field] = normalizedThemeUrl;
          } else if (field === 'ua') {
            siteOptions[field] = normalizedUserAgent;
          } else if (field === 'app_password') {
            siteOptions[field] = normalizedAppPassword;
          } else {
            siteOptions[field] = settings[field];
          }
        }
      }
      await saveSiteOptions(env.DB, siteOptions);
      // 保存设置后非致命补列：确保 servers 表的告警相关列存在，避免启用月流量阈值后
      // 告警状态因缺列无法持久化而重复发送通知。设置已保存成功，补列失败不回滚、不报错。
      try {
        await addServerColumns(env.DB);
      } catch (e) {
        console.error('[settings-save] 保存设置后补列失败:', e);
      }
      const shouldCloseAgentWssReports = !isWssReportEnabled({ ...sys, ...siteOptions });
      // Keep existing states on rule edits so threshold increases can emit recovery notifications.
      // checkResourceAlerts prunes states for removed rules or servers on the next evaluation.
      if (hasResourceAlertRulesInput && !resourceAlertEnabled) {
        await clearResourceAlertState(env.DB);
      }
      Object.assign(sys, shouldSaveAppearanceOptions ? appearanceOptions : {}, siteOptions);
      if (shouldCloseAgentWssReports && (
        settings.wss_report_enabled !== undefined ||
        settings.wss_report_hours !== undefined
      )) {
        scheduleAgentReportModeChanged(env, ctx);
      }
      return createSuccessResponse({
        success: true,
        message: 'updateSuccess'
      });
    } 
    else if (data.action === 'add') {
      const name = data.name || 'New Server';
      if (!isValidName(name)) {
        return createBadRequestResponse('invalidServerName');
      }
      const networkInterfaces = normalizeNetworkInterfaceField(data.interface);
      if (!networkInterfaces.valid) {
        return createBadRequestResponse('invalidNetworkInterface');
      }
      
      const id = crypto.randomUUID();
      const group = data.server_group || 'Default';
      const region = normalizeServerRegion(data.region);

      try {
        // 分区号与 sort_order 在同一条 INSERT 内分配，避免并发建号算出同一个分区号。
        await insertServerWithPartition(env.DB, {
          id,
          name,
          group,
          region,
          iface: networkInterfaces.value
        });
      } catch (e) {
        return handleServerMutationError(env.DB, e, 'serverAddFailed');
      }
      
      clearServersListCache();
      
      return createSuccessResponse({ 
        success: true, 
        id: id,
        message: 'serverAdded'
      });
    } 
    else if (data.action === 'delete') {
      const { id } = data;
      if (!id || !isValidUUID(id)) {
        return createBadRequestResponse('invalidServerId');
      }
      
      await deleteServer(env.DB, id);
      
      clearServersListCache();
      
      return createSuccessResponse({ 
        success: true, 
        message: 'serverDeleted'
      });
    } 
    else if (data.action === 'save_order') {
      const { orders } = data;
      if (!orders || !Array.isArray(orders) || orders.length === 0) {
        return createBadRequestResponse('missingSortData');
      }
      
      for (let i = 0; i < orders.length; i++) {
        if (!isValidUUID(orders[i])) {
          return createBadRequestResponse('invalidSortId');
        }
      }

      await env.DB.batch(orders.map((id, i) =>
        env.DB.prepare('UPDATE servers SET sort_order = ? WHERE id = ?').bind(i, id)
      ));
      
      clearServersListCache();
      
      return createSuccessResponse({ 
        success: true, 
        message: 'sortOrderSaved'
      });
    }
    else if (data.action === 'edit') {
      const { id, name, server_group, region, tags, note, price, billing_cycle, auto_renewal, currency, expire_date, traffic_limit, traffic_calc_type, traffic_alert_percent, interface: networkInterfaceInput, reset_day, collect_interval, report_interval, wss_report_interval, connection_mode, ping_mode, auto_update, custom_ct, custom_cu, custom_cm, custom_bd, node_1, node_2, node_3, node_4, rx_correction, tx_correction, offline_notify_disabled, offline_history, is_hidden } = data;
      if (!id || !isValidUUID(id)) {
        return createBadRequestResponse('invalidServerId');
      }
      const effectiveConnectionMode = isWssReportConfigured(sys) ? connection_mode : 'http';
      const agentConfigResult = validateAgentConfigInput({
        collect_interval,
        report_interval,
        wss_report_interval,
        reset_day,
        connection_mode: effectiveConnectionMode,
        ping_mode
      });
      if (!agentConfigResult.valid) {
        return createBadRequestResponse(agentConfigResult.error);
      }
      const normalizedAgentConfig = agentConfigResult.config;
      const keepTrafficSchedule = data.traffic_reset_time === undefined && data.traffic_reset_timezone === undefined;
      const trafficSchedule = normalizeTrafficResetSchedule(reset_day,data.traffic_reset_time,data.traffic_reset_timezone);
      const recurrence = normalizeTrafficRecurrence(data.traffic_reset_recurrence);
      if (trafficSchedule === false || recurrence === false) return createBadRequestResponse('invalidTrafficResetSchedule');

      const pingNodes = normalizePingNodeFields({ custom_ct, custom_cu, custom_cm, custom_bd, node_1, node_2, node_3, node_4 });
      if (!pingNodes.valid) {
        return createBadRequestResponse('invalidPingNodeFormat');
      }
      const networkInterfaces = normalizeNetworkInterfaceField(networkInterfaceInput);
      if (!networkInterfaces.valid) {
        return createBadRequestResponse('invalidNetworkInterface');
      }
      const safeTags = String(tags || '')
        .split(',')
        .map(tag => tag.trim().replace(/[^\p{L}\p{N} ._\-]/gu, '').slice(0, 32))
        .filter(Boolean)
        .slice(0, 12)
        .join(',');
      const safeNote = String(note || '').trim().slice(0, 500);

      const toNullCorrection = (v) => {
        if (v === null || v === undefined || v === '') return null;
        return isValidTrafficCorrection(v) ? Number(v) : undefined;
      };
      const safeRx = toNullCorrection(rx_correction);
      const safeTx = toNullCorrection(tx_correction);
      if (safeRx === undefined || safeTx === undefined) {
        return createBadRequestResponse('invalidTrafficCorrection');
      }

      try {
        await ensureServerExpiryColumns(env.DB);
        await ensureTrafficResetColumns(env.DB);
        const oldExpiry = await env.DB.prepare('SELECT expire_date,expire_at_ms,expire_timezone,renewal_schedule,auto_renewal FROM servers WHERE id = ?').bind(id).first() || {};
        if (data.expected_expiry !== undefined) {
          const expected = data.expected_expiry;
          if (!expected || typeof expected !== 'object' || Array.isArray(expected) ||
              ['expire_date','expire_at_ms','expire_timezone','renewal_schedule'].some(key =>
                !Object.hasOwn(expected,key) || (expected[key] ?? null) !== (oldExpiry[key] ?? null))) {
            return createBadRequestResponse('settingsWriteConflict');
          }
        }
        const incomingRule = data.renewal_schedule;
        const legacyAdvance = incomingRule === undefined ? !oldExpiry.renewal_schedule : incomingRule === null || incomingRule?.mode === 'legacy';
        const billingData = normalizeServerBillingData(data, legacyAdvance);
        if (!billingData) return createBadRequestResponse('invalidPreciseExpiry');
        const legacyPreserve = data.expire_mode === undefined && !billingData.precise;
        const inputDate = String(expire_date || '').trim();
        const effectiveExpiry = legacyPreserve && oldExpiry.expire_date === inputDate && oldExpiry.expire_at_ms !== null && oldExpiry.expire_at_ms !== undefined ? oldExpiry : billingData;
        const schedule = makeRenewalSchedule(incomingRule,effectiveExpiry,oldExpiry,oldExpiry.renewal_schedule);
        if (schedule === false) return createBadRequestResponse('invalidRenewalSchedule');
        await optIntoRenewalScan(env.DB,schedule);
        const saved = await env.DB.prepare(`
          UPDATE servers
          SET name = ?, server_group = ?, region = ?, tags = ?, note = ?, price = ?, billing_cycle = ?, auto_renewal = ?, currency = ?,
            expire_date = CASE WHEN ? = 1 AND expire_at_ms IS NOT NULL AND expire_date = ? THEN expire_date ELSE ? END,
            expire_at_ms = CASE WHEN ? = 1 AND expire_date = ? THEN expire_at_ms ELSE ? END,
            expire_timezone = CASE WHEN ? = 1 AND expire_date = ? THEN expire_timezone ELSE ? END,
            renewal_schedule = ?,
            traffic_limit = ?, traffic_calc_type = ?, "interface" = ?, reset_day = CASE WHEN ? = 1 OR (? = 1 AND traffic_reset_recurrence IS NOT NULL) THEN 0 ELSE ? END,
            traffic_reset_time = CASE WHEN ? = 1 AND reset_day = ? THEN traffic_reset_time ELSE ? END,
            traffic_reset_timezone = CASE WHEN ? = 1 AND reset_day = ? THEN traffic_reset_timezone ELSE ? END,
            traffic_reset_recurrence = CASE WHEN ? = 1 THEN traffic_reset_recurrence ELSE ? END,
            collect_interval = ?, report_interval = ?, wss_report_interval = ?, connection_mode = ?, ping_mode = ?, auto_update = ?, custom_ct = ?, custom_cu = ?, custom_cm = ?, custom_bd = ?, node_1 = ?, node_2 = ?, node_3 = ?, node_4 = ?, rx_correction = ?, tx_correction = ?, offline_notify_disabled = ?, offline_history = COALESCE(?, offline_history), is_hidden = ?, traffic_alert_percent = ?
          WHERE id = ? AND expire_date IS ? AND expire_at_ms IS ? AND expire_timezone IS ? AND renewal_schedule IS ? AND auto_renewal IS ?
        `).bind(
          name || '',
          server_group || 'Default',
          normalizeServerRegion(region),
          safeTags,
          safeNote,
          billingData.price,
          billingData.billing_cycle,
          billingData.auto_renewal,
          billingData.currency,
          +legacyPreserve, inputDate, billingData.expire_date,
          +legacyPreserve, inputDate, billingData.expire_at_ms,
          +legacyPreserve, inputDate, billingData.expire_timezone,
          schedule,
          traffic_limit || '',
          traffic_calc_type || 'total',
          networkInterfaces.value,
          Number(!!recurrence), Number(data.traffic_reset_recurrence === undefined), normalizedAgentConfig.reset_day,
          +keepTrafficSchedule, normalizedAgentConfig.reset_day, trafficSchedule?.clock ?? null,
          +keepTrafficSchedule, normalizedAgentConfig.reset_day, trafficSchedule?.zone ?? null,
          Number(data.traffic_reset_recurrence === undefined), recurrence?.key ?? null,
          normalizedAgentConfig.collect_interval,
          normalizedAgentConfig.report_interval,
          normalizedAgentConfig.wss_report_interval,
          normalizedAgentConfig.connection_mode,
          normalizedAgentConfig.ping_mode,
          normalizeBooleanFlag(auto_update),
          pingNodes.values.custom_ct ?? null,
          pingNodes.values.custom_cu ?? null,
          pingNodes.values.custom_cm ?? null,
          pingNodes.values.custom_bd ?? null,
          pingNodes.values.node_1 ?? null,
          pingNodes.values.node_2 ?? null,
          pingNodes.values.node_3 ?? null,
          pingNodes.values.node_4 ?? null,
          safeRx,
          safeTx,
          normalizeBooleanFlag(offline_notify_disabled),
          offline_history === undefined ? null : Number(normalizeBooleanFlag(offline_history)),
          normalizeBooleanFlag(is_hidden),
          normalizePctOrNull(traffic_alert_percent),
          id, oldExpiry.expire_date ?? null, oldExpiry.expire_at_ms ?? null, oldExpiry.expire_timezone ?? null, oldExpiry.renewal_schedule ?? null, oldExpiry.auto_renewal ?? null
        ).run();
        if (saved.meta?.changes === 0 && oldExpiry.expire_date !== undefined) return createBadRequestResponse('settingsWriteConflict');
      } catch (e) {
        return handleServerMutationError(env.DB, e, 'serverUpdateFailed');
      }
      
      clearServersListCache();
      scheduleAgentConfigChanged(env, ctx, id);
      
      return createSuccessResponse({ 
        success: true, 
        message: 'serverUpdated'
      });
    }
    else if (data.action === 'batch_delete') {
      const { ids } = data;
      if (!ids || !Array.isArray(ids) || ids.length === 0) {
        return createBadRequestResponse('selectServersToDelete');
      }
      
      for (const id of ids) {
        if (!isValidUUID(id)) {
          return createBadRequestResponse('invalidServerIdInList');
        }
      }
      
      for (const id of ids) {
        await deleteServer(env.DB, id);
      }
      
      clearServersListCache();
      
      return createSuccessResponse({ 
        success: true, 
        message: 'batchDeleted'
      });
    }
    
    else if (data.action === 'export_servers') {
      try {
        // 顺序读取：settings 走缓存，真正的 D1 查询只有一次，没必要并发打同一连接。
        const servers = await env.DB.prepare('SELECT * FROM servers ORDER BY sort_order ASC').all();
        const siteSettings = await loadSiteSettings(env.DB);
        const appearanceSettings = await loadAppearanceOptions(env.DB);
        return createSuccessResponse({
          success: true,
          servers: servers.results || [],
          settings: pickExportableSettings(siteSettings, appearanceSettings),
          message: 'serversExported'
        });
      } catch (e) {
        console.error('[export_servers] 导出失败:', e);
        return createBadRequestResponse('serversExportFailed');
      }
    }
    else if (data.action === 'import_servers') {
      const { servers: importData, settings: importSettings } = data;
      const hasServers = Array.isArray(importData) && importData.length > 0;
      const hasSettings = Boolean(importSettings) && typeof importSettings === 'object' && !Array.isArray(importSettings);
      // 允许只导入设置（服务器全部重复时也仍然写入设置）
      if (!hasServers && !hasSettings) {
        return createBadRequestResponse('noServersToImport');
      }

      // 导入前先补列：INSERT 显式写入 traffic_alert_percent，缺列会导致每条导入全部跳过
      // 且不自动补列，与单个新增/编辑的行为不一致。此处先确保列存在（非致命，失败仍继续导入）。
      // 只导入设置时完全不碰服务器表。
      if (hasServers) {
        try {
          await addServerColumns(env.DB);
          await ensureServerExpiryColumns(env.DB);
          await ensureTrafficResetColumns(env.DB);
        } catch (e) {
          console.error('[import_servers] 导入前补列失败:', e);
        }
      }

      const existingServers = hasServers
        ? await env.DB.prepare('SELECT id FROM servers').all()
        : { results: [] };
      const existingIds = new Set((existingServers.results || []).map(s => s.id));

      let imported = 0;
      let skipped = 0;
      const skippedIds = [];

      for (const server of hasServers ? importData : []) {
        // 手改过的备份里可能出现 null / 字符串，先挡掉，避免 server.id 直接抛到外层变成 500
        if (!server || typeof server !== 'object' || Array.isArray(server)) {
          skipped++;
          skippedIds.push('(invalid)');
          continue;
        }

        if (!server.id || !isValidUUID(server.id)) {
          skipped++;
          skippedIds.push(server.id || '(invalid)');
          continue;
        }

        if (existingIds.has(server.id)) {
          skipped++;
          skippedIds.push(server.id);
          continue;
        }

        existingIds.add(server.id);

        const billingData = normalizeServerBillingData(server,!server.renewal_schedule);
        const schedule = billingData && makeRenewalSchedule(server.renewal_schedule,billingData,{},null,{backup:true});
        const networkInterfaces = normalizeNetworkInterfaceField(server.interface);
        const trafficSchedule = normalizeTrafficResetSchedule(server.reset_day ?? 1,server.traffic_reset_time,server.traffic_reset_timezone);
        const recurrence = normalizeTrafficRecurrence(server.traffic_reset_recurrence);
        if (!billingData || schedule === false || trafficSchedule === false || recurrence === false || !networkInterfaces.valid) {
          skipped++;
          skippedIds.push(server.id);
          continue;
        }

        try {
          await optIntoRenewalScan(env.DB,schedule);
          const result = await env.DB.prepare(IMPORT_SERVER_SQL).bind(
            Number(server.history_partition_id) || 0,
            server.id,
            server.name || '',
            server.server_group || 'Default',
            normalizeServerRegion(server.region),
            server.tags || '',
            server.note || '',
            billingData.price,
            billingData.billing_cycle,
            billingData.auto_renewal,
            billingData.currency,
            billingData.expire_date,
            billingData.expire_at_ms,
            billingData.expire_timezone,
            schedule,
            server.traffic_limit || '',
            server.traffic_calc_type || 'total',
            networkInterfaces.value,
            recurrence ? 0 : server.reset_day ?? 1,
            recurrence ? null : trafficSchedule?.clock ?? null,
            recurrence ? null : trafficSchedule?.zone ?? null,
            recurrence?.key ?? null,
            server.collect_interval ?? 0,
            server.report_interval ?? 60,
            normalizeWssReportInterval(server.wss_report_interval),
            normalizeConnectionMode(server.connection_mode) || 'auto',
            normalizePingMode(server.ping_mode) || 'tcp',
            normalizeBooleanFlag(server.auto_update),
            normalizeImportedPingNodeValue(server.custom_ct),
            normalizeImportedPingNodeValue(server.custom_cu),
            normalizeImportedPingNodeValue(server.custom_cm),
            normalizeImportedPingNodeValue(server.custom_bd),
            normalizeImportedPingNodeValue(server.node_1), normalizeImportedPingNodeValue(server.node_2),
            normalizeImportedPingNodeValue(server.node_3), normalizeImportedPingNodeValue(server.node_4),
            server.rx_correction ?? null,
            server.tx_correction ?? null,
            normalizeBooleanFlag(server.offline_notify_disabled),
            normalizeBooleanFlag(server.is_hidden),
            server.sort_order ?? 0,
            server.timestamp || Date.now(),
            normalizePctOrNull(server.traffic_alert_percent)
          ).run();
          // 分区号被并发占用或 900 个已用满时 SELECT 不返回行，按跳过处理。
          // 只在明确的 0 行写入时跳过，缺少 meta 不能当成失败。
          if (result?.meta?.changes === 0) {
            skipped++;
            skippedIds.push(server.id);
            continue;
          }
          imported++;
        } catch (e) {
          console.error('[import_servers] 导入失败:', server.id, e);
          skipped++;
          skippedIds.push(server.id);
        }
      }

      if (hasServers) {
        clearServersListCache();
      }

      const settingsResult = await applyImportedSettings({ env, sys, settings: importSettings });
      // 上报开关/时段被覆盖后通知探针切换模式，与保存设置的行为保持一致。
      // 这里用原始输入判断，必须先确认 site 是对象：字符串用 in 会直接抛 TypeError。
      const importedSite = importSettings?.site;
      const reportModeChanged = Boolean(
        importedSite &&
        typeof importedSite === 'object' &&
        !Array.isArray(importedSite) &&
        ('wss_report_enabled' in importedSite || 'wss_report_hours' in importedSite)
      );
      if (settingsResult.imported && reportModeChanged) {
        scheduleAgentReportModeChanged(env, ctx);
      }

      let message = 'noServersImported';
      if (imported > 0) message = 'serversImported';
      else if (settingsResult.imported) message = 'settingsImported';

      return createSuccessResponse({
        success: true,
        imported,
        skipped,
        skippedIds,
        settings: settingsResult,
        message
      });
    }
    
    return createBadRequestResponse('unknownAction');
    
  } catch (e) {
    console.error('Admin API 错误:', e);
    return createErrorResponse(e);
  }
}
