import { readStableAgentTag, UPSTREAM_AGENT_RELEASE_URL } from '../shared/adminVersion.js';

const REMOTE_VERSION_URL = 'https://raw.githubusercontent.com/huilang-me/CF-Server-Monitor/refs/heads/main/version.json';
const AGENT_LATEST_RELEASE_PAGE = 'https://github.com/huilang-me/cfsm-agent/releases/latest';
const AGENT_RELEASE_TAG_PREFIX = '/huilang-me/cfsm-agent/releases/tag/';
const REMOTE_VERSION_TTL = 10 * 60 * 1000;
const REMOTE_VERSION_FAILURE_TTL = 30 * 1000;
const PANEL_TIMEOUT_MS = 2000;
const AGENT_TIMEOUT_MS = 6000;
const AGENT_FALLBACK_DELAY_MS = 750;
const USER_AGENT = 'Fable-Dog-Monitor';

const blankCheck = () => ({ version: '', attemptedAt: null, checkedAt: null, failed: false, pending: null });
const worker = blankCheck();
const agent = blankCheck();

function refresh(check, lookup) {
  if (check.pending) return check.pending;
  const ttl = check.failed ? REMOTE_VERSION_FAILURE_TTL : REMOTE_VERSION_TTL;
  if (check.attemptedAt !== null && Date.now() - check.attemptedAt < ttl) return;
  check.pending = (async () => {
    try {
      const version = await lookup();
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

async function withinBudget(timeoutMs, lookup) {
  const controller = new AbortController();
  let timeout;
  try {
    return await Promise.race([
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Version check timed out')), timeoutMs);
      }),
      lookup(controller.signal)
    ]);
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

function checkPanelVersion() {
  return withinBudget(PANEL_TIMEOUT_MS, async signal => {
    const response = await fetch(REMOTE_VERSION_URL, { headers: { Accept: 'application/json' }, signal });
    if (!response.ok) return '';
    const data = await response.json();
    return typeof data?.workers === 'string' ? data.workers.trim() : '';
  });
}

async function readAgentReleaseApi(signal) {
  const response = await fetch(UPSTREAM_AGENT_RELEASE_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': USER_AGENT },
    redirect: 'error', signal
  });
  if (!response.ok) throw new Error('Release API not available');
  const release = await response.json();
  const version = release?.draft === false && release?.prerelease === false ? readStableAgentTag(release) : '';
  if (!version) throw new Error('Stable Agent release not present');
  return version;
}

async function readAgentReleaseRedirect(signal) {
  // Use only GitHub's official /latest decision, not HTML text, a tag list, a
  // checked-in version, a redirected third-party URL, or the local fork version.
  const response = await fetch(AGENT_LATEST_RELEASE_PAGE, {
    headers: { Accept: 'text/html', 'User-Agent': USER_AGENT },
    redirect: 'manual', signal
  });
  const location = response.headers.get('Location');
  if (![301, 302, 303, 307, 308].includes(response.status) || !location) throw new Error('Release redirect not present');
  const target = new URL(location, AGENT_LATEST_RELEASE_PAGE);
  if (target.origin !== 'https://github.com' || target.username || target.password ||
      target.search || target.hash || !target.pathname.startsWith(AGENT_RELEASE_TAG_PREFIX)) {
    throw new Error('Unexpected release redirect');
  }
  const version = readStableAgentTag({ tag_name: target.pathname.slice(AGENT_RELEASE_TAG_PREFIX.length) });
  if (!version) throw new Error('Stable Agent release redirect not present');
  return version;
}

function checkAgentVersion() {
  return withinBudget(AGENT_TIMEOUT_MS, signal => {
    let startFallback;
    const fallback = new Promise((resolve, reject) => {
      const cancel = () => {
        clearTimeout(timer);
        reject(new Error('Release check finished'));
      };
      startFallback = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        startFallback = () => {};
        if (signal.aborted) { cancel(); return; }
        resolve(readAgentReleaseRedirect(signal));
      };
      const timer = setTimeout(startFallback, AGENT_FALLBACK_DELAY_MS);
      signal.addEventListener('abort', cancel, { once: true });
    });
    const api = readAgentReleaseApi(signal).catch(error => {
      startFallback();
      throw error;
    });
    return Promise.any([api, fallback]);
  });
}

export async function getRemoteVersion() {
  await Promise.all([
    refresh(worker, checkPanelVersion),
    refresh(agent, checkAgentVersion)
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
