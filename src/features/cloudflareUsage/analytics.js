const DURABLE_OBJECTS_WEBSOCKET_MESSAGE_BILLING_RATIO = 20;

function toUsageNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function isDurableObjectsHibernationInvocationType(value) {
  const type = String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!type) return false;
  return type.includes('hibernation') || (type.includes('websocket') && type.includes('message'));
}

export function getUtcTodayRange(at = Date.now()) {
  const now = new Date(at);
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

function getUtcYesterdayRange(at = Date.now()) {
  const now = new Date(at);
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
    signal: AbortSignal.timeout(10000),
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

// Optional title lookup. An Analytics Read token can query durations even if it
// cannot list Worker namespaces; namespace IDs remain available in that case.
async function loadNamespaceNames(token, accountId) {
  if (!/^[a-f0-9]{32}$/i.test(accountId)) return new Map();
  try {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/durable_objects/namespaces`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return new Map();
    const data = await response.json();
    if (data?.success !== true || !Array.isArray(data.result)) return new Map();
    return new Map(data.result.slice(0, 1000).flatMap(row => {
      const name = [row?.class, row?.name].find(value => typeof value === 'string' && value.trim())?.trim().slice(0, 160);
      return typeof row?.id === 'string' && name ? [[row.id, name]] : [];
    }));
  } catch {
    return new Map();
  }
}

const NAMESPACE_ROW_LIMIT = 250;

function summarizeNamespaceDuration(groups, total) {
  if (!Array.isArray(groups)) return null;
  const totals = new Map();
  let partial = groups.length >= NAMESPACE_ROW_LIMIT;
  for (const row of groups.slice(0, NAMESPACE_ROW_LIMIT)) {
    const id = row?.dimensions?.namespaceId;
    const raw = row?.sum?.duration;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
        (typeof raw !== 'number' && !(typeof raw === 'string' && raw.trim())) ||
        !Number.isFinite(Number(raw)) || Number(raw) < 0) {
      partial = true;
      continue;
    }
    const duration = (totals.get(id) || 0) + Number(raw);
    if (!Number.isFinite(duration)) {
      partial = true;
      continue;
    }
    totals.set(id, duration);
  }
  const rows = [...totals].map(([id, duration]) => ({ id, duration }))
    .sort((a, b) => b.duration - a.duration || a.id.localeCompare(b.id));
  const listed = rows.reduce((sum, row) => sum + row.duration, 0);
  return { rows, partial: partial || Math.abs(listed - total) > 0.01 };
}

export async function fetchCloudflareUsage(token, accountId, range, { includeNamespaceDuration = false } = {}) {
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
        ${includeNamespaceDuration ? `
        doDurationByNamespace: durableObjectsPeriodicGroups(
          limit: ${NAMESPACE_ROW_LIMIT}
          filter: { date_geq: $start, date_leq: $end }
        ) {
          dimensions { namespaceId }
          sum { duration }
        }` : ''}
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
  const account = data?.viewer?.accounts?.[0];
  if (!account) throw new Error('Cloudflare account analytics unavailable');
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
    ...(includeNamespaceDuration ? {
      doDurationBreakdown: summarizeNamespaceDuration(account.doDurationByNamespace, durableObjectsDuration),
    } : {}),
    databaseCount: groups.length
  };
}

export async function getD1DailyUsage(token, accountId, now = Date.now()) {
  if (!token) throw new Error('cloudflareTokenRequired');
  if (!accountId) throw new Error('cloudflareAccountIdRequired');

  const todayRange = getUtcTodayRange(now);
  const yesterdayRange = getUtcYesterdayRange(now);

  const read = range => fetchCloudflareUsage(token, accountId, range, { includeNamespaceDuration: true })
    // Some account tiers may reject namespace breakdowns. Keep the original
    // manual totals working even if the optional GraphQL selection fails.
    .catch(() => fetchCloudflareUsage(token, accountId, range));
  const [todayUsage, yesterdayUsage, names] = await Promise.all([
    read(todayRange), read(yesterdayRange), loadNamespaceNames(token, accountId)
  ]);
  const breakdown = usage => {
    if (!usage.doDurationBreakdown) return {};
    const { rows, partial } = usage.doDurationBreakdown;
    return { doDurationBreakdown: {
      observedAt: now,
      partial,
      rows: rows.map(row => names.has(row.id) ? { ...row, name: names.get(row.id) } : row),
    } };
  };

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
    durableObjectsDuration: yesterdayUsage.durableObjectsDuration,
    ...breakdown(yesterdayUsage)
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
      durableObjectsDuration: todayUsage.durableObjectsDuration,
      ...breakdown(todayUsage)
    },
    yesterday
  };
}
