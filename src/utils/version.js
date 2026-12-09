import { readStableAgentTag, UPSTREAM_AGENT_RELEASE_URL } from '../shared/adminVersion.js';

const REMOTE_VERSION_URL = 'https://raw.githubusercontent.com/huilang-me/CF-Server-Monitor/refs/heads/main/version.json';
const REMOTE_VERSION_TTL = 10 * 60 * 1000;
const REMOTE_VERSION_FAILURE_TTL = 30 * 1000;
const REMOTE_VERSION_FETCH_TIMEOUT_MS = 2000;

const blankCheck = () => ({ version: '', attemptedAt: null, checkedAt: null, failed: false, pending: null });
const worker = blankCheck();
const agent = blankCheck();

function refresh(check, url, headers, parse) {
  if (check.pending) return check.pending;
  const ttl = check.failed ? REMOTE_VERSION_FAILURE_TTL : REMOTE_VERSION_TTL;
  if (check.attemptedAt !== null && Date.now() - check.attemptedAt < ttl) return;
  check.pending = (async () => {
    try {
      const response = await fetchWithTimeout(url, { headers });
      const version = response.ok ? parse(await response.json()) : '';
      if (!version) throw new Error('Version not present');
      check.version = version;
      check.checkedAt = Date.now();
      check.failed = false;
    } catch (_) {
      // Preserve the last confirmed value but never label it as a fresh check.
      check.failed = true;
    } finally {
      check.attemptedAt = Date.now();
      check.pending = null;
    }
  })();
  return check.pending;
}

export async function getRemoteVersion() {
  await Promise.all([
    refresh(worker, REMOTE_VERSION_URL, { Accept: 'application/json' }, data => typeof data?.workers === 'string' ? data.workers.trim() : ''),
    refresh(agent, UPSTREAM_AGENT_RELEASE_URL, { Accept: 'application/vnd.github+json', 'User-Agent': 'CF-Server-Monitor' }, readStableAgentTag)
  ]);
  if (!worker.version && !agent.version) return null;
  return { workers: worker.version, agent: agent.version };
}

export function getUpstreamVersionChecks() {
  const summarize = ({ version, checkedAt, failed }) => ({
    version: version || null,
    status: !version ? 'unavailable' : failed ? 'stale' : 'fresh',
    last_success_at: checkedAt === null ? null : new Date(checkedAt).toISOString()
  });
  return { workers: summarize(worker), agent: summarize(agent) };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = REMOTE_VERSION_FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}
