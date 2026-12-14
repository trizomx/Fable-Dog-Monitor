import { validMonitorInterval } from '../../shared/monitorTiming.js';

export const MONITOR_AGENT_PATH = '/update/monitors';
export const MONITOR_SCHEMA = 1;
export const MONITOR_TRACE_CAPABILITY_HEADER = 'X-Monitor-NextTrace';
export const MONITOR_TRACE_KINDS = Object.freeze(['nexttrace_tcp', 'nexttrace_icmp', 'nexttrace_udp']);
export const MONITOR_LEASE_SECONDS = 300;
export const MAX_MONITOR_TASKS = 128;
export const MAX_NODES_PER_TASK = 64;
export const MAX_TASKS_PER_NODE = 12;
export const MAX_RESULT_AGE_MS = 10 * 60_000;
export const MAX_RESULT_BYTES = 16_384;
export const MONITOR_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const RESULT_CODES = new Set([
  'ok', 'dns', 'blocked', 'timeout', 'connect', 'http_status', 'icmp_unavailable',
  'icmp_no_reply', 'tls', 'invalid_target', 'trace_unavailable', 'trace_no_destination'
]);

export class MonitorInputError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.status = status;
  }
}

function publicLiteral(host) {
  // The Worker performs static validation only. The executor separately
  // resolves and pins every address, including DNS names, before connecting.
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)?.slice(1).map(Number);
  if (v4) {
    const [a,b,c] = v4;
    return a > 0 && a < 224 && a !== 10 && a !== 127 &&
      !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
      !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168) &&
      !(a === 192 && b === 0 && (c === 0 || c === 2)) &&
      !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
      !(a === 203 && b === 0 && c === 113);
  }
  if (host.includes(':')) {
    // Permit global IPv6 unicast literals only, not mapped/NAT64, ULA,
    // loopback, link-local, multicast, or documentation space.
    return /^[23][0-9a-f]{3}:/i.test(host) && !/^2001:db8:/i.test(host);
  }
  return host.length <= 253 && host.includes('.') &&
    !/\.(localhost|local|internal|home\.arpa)$/i.test(host) &&
    host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function canonicalHost(value) {
  const raw = value.replace(/^\[|\]$/g, '');
  if (!raw || /[\s\\/\\?#@%]/.test(raw)) return '';
  try {
    const host = new URL(`http://${raw.includes(':') ? `[${raw}]` : raw}/`).hostname
      .replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    return publicLiteral(host) ? host : '';
  } catch {
    return '';
  }
}

export function normalizeMonitorTarget(kind, raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || value.length > 512 || /[\u0000-\u0020\u007f\\]/.test(value)) return '';
  if (kind === 'icmp' || kind === 'nexttrace_icmp') return canonicalHost(value);
  if (kind === 'nexttrace_tcp' || kind === 'nexttrace_udp') {
    const host = canonicalHost(value);
    const port = kind === 'nexttrace_tcp' ? 443 : 33494;
    if (host) return `${host.includes(':') ? `[${host}]` : host}:${port}`;
  }
  if (kind !== 'tcp' && kind !== 'nexttrace_tcp' && kind !== 'nexttrace_udp') return '';
  const pair = value.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/);
  if (!pair) return '';
  const host = canonicalHost(pair[1] || pair[2]);
  const port = Number(pair[3]);
  return host && port > 0 && port <= 65535 ? `${host.includes(':') ? `[${host}]` : host}:${port}` : '';
}

function integer(value, minimum, maximum) {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

export function normalizeMonitorTask(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new MonitorInputError('monitorInvalidTask');
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw new MonitorInputError('monitorInvalidName');
  const { kind, interval_seconds, timeout_seconds, enabled } = input;
  if (kind !== 'tcp' && kind !== 'icmp' && !MONITOR_TRACE_KINDS.includes(kind)) throw new MonitorInputError('monitorInvalidKind');
  const target = normalizeMonitorTarget(kind, input.target);
  if (!target) throw new MonitorInputError('monitorInvalidTarget');
  if (!validMonitorInterval(interval_seconds) || !integer(timeout_seconds, 1, MONITOR_TRACE_KINDS.includes(kind) ? 45 : 10) || typeof enabled !== 'boolean') {
    throw new MonitorInputError('monitorInvalidTiming');
  }
  const node_mode = input.node_mode ?? 'selected';
  const picked = input.node_ids ?? (node_mode === 'selected' ? null : []);
  if (!['selected', 'all', 'exclude'].includes(node_mode) || !Array.isArray(picked) ||
      (node_mode === 'selected' && !picked.length) || (node_mode === 'all' && picked.length) ||
      picked.length > MAX_NODES_PER_TASK ||
      !picked.every(id => typeof id === 'string' && MONITOR_ID.test(id))) {
    throw new MonitorInputError('monitorInvalidNodes');
  }
  const node_ids = [...new Set(picked)];
  const sort_order = input.sort_order ?? null;
  if (sort_order !== null && !integer(sort_order, -1_000_000, 1_000_000)) throw new MonitorInputError('monitorInvalidDisplay');
  // Older clients may still send visibility/notification fields. Those settings
  // are deliberately ignored in this latency-only release.
  let id = null;
  let revision = null;
  if (input.id !== undefined && input.id !== null) {
    if (typeof input.id !== 'string' || !MONITOR_ID.test(input.id) || !integer(input.revision, 1, 2 ** 31 - 1)) {
      throw new MonitorInputError('monitorInvalidRevision');
    }
    id = input.id;
    revision = input.revision;
  }
  return { id, revision, name, kind, target, interval_seconds, timeout_seconds, enabled, node_ids, node_mode, sort_order };
}

export function normalizeMonitorReorder(ids, expected) {
  const valid = list => Array.isArray(list) && list.length > 1 && list.length <= MAX_MONITOR_TASKS &&
    list.every(id => typeof id === 'string' && MONITOR_ID.test(id)) && new Set(list).size === list.length;
  if (!valid(ids) || !valid(expected) || ids.length !== expected.length) throw new MonitorInputError('monitorInvalidDisplay');
  const members = new Set(expected);
  if (!ids.every(id => members.has(id))) throw new MonitorInputError('monitorInvalidDisplay');
  return { ids, expected };
}

export function normalizeMonitorRemoval(id, revision) {
  if (typeof id !== 'string' || !MONITOR_ID.test(id) || !integer(revision, 1, 2 ** 31 - 1)) {
    throw new MonitorInputError('monitorInvalidRevision');
  }
  return { id, revision };
}

export function normalizeMonitorHistory(id, days, node = null) {
  if (typeof id !== 'string' || !MONITOR_ID.test(id) || ![1, 7, 30].includes(days) ||
      (node !== null && (typeof node !== 'string' || !MONITOR_ID.test(node)))) {
    throw new MonitorInputError('monitorInvalidHistory');
  }
  return { id, days, node };
}

export async function readMonitorResultBatch(request, replay = false) {
  const limit = replay ? 65_536 : MAX_RESULT_BYTES;
  const declared = request.headers.get('Content-Length');
  if (declared && Number(declared) > limit) throw new MonitorInputError('monitorPayloadTooLarge', 413);
  if (!request.body) throw new MonitorInputError('monitorInvalidResults');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        try { await reader.cancel(); } catch { /* no further read */ }
        throw new MonitorInputError('monitorPayloadTooLarge', 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } catch (error) {
    if (error instanceof MonitorInputError) throw error;
    throw new MonitorInputError('monitorInvalidResults');
  } finally {
    reader.releaseLock();
  }
  let input;
  try { input = JSON.parse(text); } catch { throw new MonitorInputError('monitorInvalidResults'); }
  return parseMonitorResultBatch(input, replay);
}

export function parseMonitorResultBatch(input, replay = false) {
  if (input?.schema !== MONITOR_SCHEMA || !Array.isArray(input.results) ||
    input.results.length < 1 || input.results.length > MAX_TASKS_PER_NODE * (replay ? 10 : 1)) {
    throw new MonitorInputError('monitorInvalidResults');
  }
  const ids = new Set();
  return input.results.map(result => {
    if (!result || typeof result !== 'object') throw new MonitorInputError('monitorInvalidResults');
    const { id, revision, checked_at, ok, latency_ms, code } = result;
    const identity = replay ? [id,revision,checked_at].join(':') : id;
    if (typeof id !== 'string' || !MONITOR_ID.test(id) || ids.has(identity) || !integer(revision, 1, 2 ** 31 - 1) ||
        !integer(checked_at, 1, Number.MAX_SAFE_INTEGER) || typeof ok !== 'boolean' ||
        !RESULT_CODES.has(code) || ok !== (code === 'ok') ||
        !(latency_ms === null || (typeof latency_ms === 'number' && Number.isFinite(latency_ms) &&
          latency_ms >= 0 && latency_ms <= 10_000)) || (ok && latency_ms === null)) {
      throw new MonitorInputError('monitorInvalidResults');
    }
    const { packets_sent = null, packets_lost = null } = result;
    if (packets_sent !== null || packets_lost !== null) {
      if (!integer(packets_sent, 1, 64) || !integer(packets_lost, 0, packets_sent) ||
        (ok ? packets_lost >= packets_sent : packets_lost !== packets_sent || !['icmp_no_reply','timeout'].includes(code))) {
        throw new MonitorInputError('monitorInvalidResults');
      }
    }
    ids.add(identity);
    // Limit replay to one historical 5-minute window per batch.
    if (replay && Math.floor(checked_at/300_000)!==Math.floor(input.results[0].checked_at/300_000)) {
      throw new MonitorInputError('monitorInvalidResults');
    }
    // Keep parsing compatible with schema-1 Agents that include cert expiry.
    // It is never stored, returned, or used to schedule certificate checks.
    return { id, revision, checked_at, ok, latency_ms, code, packets_sent, packets_lost };
  });
}
