import { packedContext } from '../../features/monitoring/packed.js';
import { getHistoryIdRange, getServerHistoryInfo } from '../../database/indexOptimization.js';
import { checkAuth, hasAppPasswordAccess } from '../../middleware/auth.js';
import { loadSiteSettings } from '../../utils/settings.js';
import { requestIsAllowed } from './allowlist.js';
import { getServiceLinks, projectServiceLinks } from '../serviceLinks/index.js';
import { getKomariCompat } from './lifecycle.js';
import { projectKomariNode } from './runtime-0.1.0.js';

export { projectKomariNode } from './runtime-0.1.0.js';
const RUNTIMES = Object.freeze({ '0.1.0': projectKomariNode });
export const hasKomariRuntime = version => Object.hasOwn(RUNTIMES, version);

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const NO_STORE = {
  'Cache-Control': 'private, no-store',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { ...NO_STORE, ...headers } });
}
const reject = (status, message, headers) => json({ status: 'error', message }, status, headers);

async function getKomariNodes(db, sys, project) {
  // Read current visibility on the primary. The dashboard's cached inventory
  // may still contain nodes that have just been made private or removed.
  const { results } = await db.prepare(`
    SELECT id, name, server_group, region, tags, price, billing_cycle, currency,
           expire_date, auto_renewal, traffic_limit, traffic_calc_type, sort_order,
           history_partition_id, timestamp
      FROM servers WHERE is_hidden = '0' ORDER BY sort_order ASC, id ASC
  `).all();
  const valid = results.filter(row => UUID.test(row.id));
  const latest = new Map();
  // D1 limits a statement to 100 bindings. A bounded set of correlated
  // primary-key seeks avoids one SQL statement per node.
  const batchSize = 32;
  for (let offset = 0; offset < valid.length; offset += batchSize) {
    const chunk = valid.slice(offset, offset + batchSize);
    const ranges = [];
    for (const server of chunk) {
      const { partitionId, startTimestamp } = await getServerHistoryInfo(db, server.id, server);
      if (!partitionId) continue;
      try {
        const { startId, endId } = getHistoryIdRange(partitionId, startTimestamp > 0 ? startTimestamp : null);
        ranges.push([server.id, startId, endId]);
      } catch { /* invalid legacy partition boundary: leave metrics unknown */ }
    }
    if (ranges.length) {
      const { results: metrics } = await db.prepare(`
        WITH nodes(server_id, start_id, end_id) AS (VALUES ${ranges.map(() => '(?, ?, ?)').join(',')})
        SELECT nodes.server_id, m.cpu_info, m.cpu_cores, m.arch, m.os, m.kernel_version,
               m.gpu_info, m.region, m.ram_total, m.swap_total, m.disk_total
          FROM nodes
          JOIN metrics_history AS m ON m.id = (
            SELECT id FROM metrics_history
             WHERE id BETWEEN nodes.start_id AND nodes.end_id AND server_id = nodes.server_id
             ORDER BY id DESC LIMIT 1
          )
      `).bind(...ranges.flat()).all();
      for (const row of metrics) latest.set(row.server_id, row);
    }
  }
  return valid.map(server => project(server, latest.get(server.id), sys));
}

export async function handleKomariNodes(request, env, isTurnstileVerified) {
  // Host policy and node visibility must not fall back to stale public state.
  try {
    const db = typeof env.DB.withSession === 'function' ? env.DB.withSession('first-primary') : env.DB;
    const policy = await getKomariCompat(db);
    const project = policy && hasKomariRuntime(policy.version) ? RUNTIMES[policy.version] : null;
    if (!policy?.enabled || !project) return reject(404, 'Not found');
    if (request.method !== 'GET') return reject(405, 'Method not allowed', { Allow: 'GET' });
    if (!policy.allowAnyIp && !requestIsAllowed(request, policy.ranges)) return reject(403, 'Forbidden');

    const sys = await loadSiteSettings(env.DB, { requireFresh: true });
    const hasAppAccess = hasAppPasswordAccess(request, sys);
    if (sys.is_public !== 'true' && !hasAppAccess && !await checkAuth(request, env, sys)) {
      return reject(401, 'Unauthorized');
    }
    if (sys.turnstile_enabled === 'true' && !hasAppAccess && !await isTurnstileVerified(request, env, sys)) {
      return reject(403, 'Turnstile verification required');
    }
    const params = new URL(request.url).searchParams;
    if (params.get('view') === 'service-links') {
      const links = await getServiceLinks(db);
      if (!links?.enabled) return reject(404, 'Not found');
      return json({ status: 'success', message: '', data: await projectServiceLinks(db, links.cards, sys, project, {packed:packedContext(env), includeHealth:['1','2'].includes(params.get('checks')), presentation:params.get('checks')==='2', showChecks:links.showChecks===true, includePools:params.get('pools')==='1', includeSubscriptions:params.get('subscriptions')==='1'}) });
    }
    return json({ status: 'success', message: '', data: await getKomariNodes(db, sys, project) });
  } catch {
    return reject(503, 'Komari compatibility unavailable');
  }
}
