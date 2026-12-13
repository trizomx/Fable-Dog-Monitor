import { hasPublishedSubscriptionCards, publicSubscriptionCards } from './subscriptionQuota.js';
import { publicTrafficPools } from './trafficPool.js';
import { parseComposition, parseLatencyColor, getLinkHealth } from './composition.js';
import { serviceLinkOptions } from '../../features/monitoring/store.js';
import { SERVICE_LINKS_PACKAGE } from './package.js';
import { getKomariCompat } from '../komariCompat/lifecycle.js';
import { getKomariPackage } from "../komariCompat/package.js";
import { requestIsAllowed } from '../komariCompat/allowlist.js';
import { createBadRequestResponse, createNotFoundResponse, createSuccessResponse } from '../../utils/errors.js';

const KEY = 'plugin:service-links:policy';
const NO_STORE = { 'Cache-Control': 'private, no-store' };
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const MAX_CARDS = 24;

export function parseServiceLinks(value) {
  if (!Array.isArray(value) || value.length > MAX_CARDS) return null;
  const seen = new Set();
  const cards = [];
  for (const card of value) {
    const name = typeof card?.name === 'string' ? card.name.trim() : '';
    const id = card?.nodeId;
    if (typeof id !== 'string' || !UUID.test(id) || seen.has(id.toLowerCase()) || name.length > 60
      || /[\x00-\x1f\x7f]/.test(name)) return null;
    seen.add(id.toLowerCase());
    const composition=parseComposition(card), color=parseLatencyColor(card.latencyColor);
    if (!composition||!color) return null;
    cards.push({nodeId:id,name,...composition,...color});
  }
  return cards;
}

export async function getServiceLinks(db) {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY).first();
  if (!row) return null;
  try {
    const { version, enabled, cards, showChecks } = JSON.parse(row.value);
    const normalized = parseServiceLinks(cards);
    return version === SERVICE_LINKS_PACKAGE.version && typeof enabled === 'boolean' && normalized
      ? { version, enabled, cards: normalized, ...(showChecks===true?{showChecks}:{}) } : null;
  } catch { return null; }
}

export const serviceLinksEntry = policy => ({ ...SERVICE_LINKS_PACKAGE, ...policy, source: 'built_in', removable: true });

export async function installServiceLinks(db) {
  const policy = { version: SERVICE_LINKS_PACKAGE.version, enabled: false, cards: [] };
  const { meta } = await db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING')
    .bind(KEY, JSON.stringify(policy)).run();
  return meta.changes ? serviceLinksEntry(policy) : null;
}

export async function removeServiceLinks(db) {
  const { meta } = await db.prepare('DELETE FROM settings WHERE key = ?').bind(KEY).run();
  return Boolean(meta.changes);
}

export async function handleSetServiceLinks({ env, data }) {
  const { enabled, cards, showChecks } = data;
  const normalized = cards === undefined ? null : parseServiceLinks(cards);
  if ((enabled === undefined && cards === undefined && showChecks === undefined) || (enabled !== undefined && typeof enabled !== 'boolean')
    || (cards !== undefined && !normalized) || (showChecks !== undefined && typeof showChecks !== 'boolean')) return createBadRequestResponse('pluginInvalidState');
  const pairs = [], values = [];
  if (enabled !== undefined) {
    pairs.push("'$.enabled', json(?)");
    values.push(JSON.stringify(enabled));
  }
  if (showChecks !== undefined) {
    pairs.push("'$.showChecks', json(?)");
    values.push(JSON.stringify(showChecks));
  }
  if (normalized?.some(card => card.checks?.length)) {
    const allowed = new Set((await serviceLinkOptions(env.DB)).map(row=>row.nodeId+':'+row.taskId));
    if (normalized.some(card => card.checks?.some(c=>!allowed.has(c.nodeId+':'+c.taskId))))
      return createBadRequestResponse('pluginInvalidState');
  }
  if (normalized) {
    pairs.push("'$.cards', json(?)");
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY).first();
    const previous = row ? JSON.parse(row.value) : {};
    const legacy = new Map((previous.cards || []).map(c=>[c.nodeId,c]));
    values.push(JSON.stringify(normalized.map(card=>{
      const old=legacy.get(card.nodeId);
      const sub=previous.urlSubscriptions?.[old?.subscriptionId];
      return old?.subscriptionId&&sub&&!Object.hasOwn(sub,'card') ?
        {...card,subscriptionId:old.subscriptionId,estimateNodes:old.estimateNodes,estimateDirection:old.estimateDirection,
         estimateMultiplier:old.estimateMultiplier,showSubscriptionDetails:old.showSubscriptionDetails} : card;
    })));
  }
  const { meta } = await env.DB.prepare(`UPDATE settings SET value = json_set(value, ${pairs.join(', ')}) WHERE key = ?`)
    .bind(...values, KEY).run();
  return meta.changes ? createSuccessResponse({ id: SERVICE_LINKS_PACKAGE.id }, NO_STORE)
    : createNotFoundResponse('pluginNotInstalled');
}

// Capability contains no node IDs or configuration. Check the same trusted IP
// policy as the data request, and hide on older / partially configured Workers.
export async function canShowServiceLinks(db, request) {
  try {
    const primary = typeof db.withSession === 'function' ? db.withSession('first-primary') : db;
    const links = await getServiceLinks(primary);
    if (!links?.enabled || (!links.cards.length && !await hasPublishedSubscriptionCards(primary))) return false;
    const compat = await getKomariCompat(primary);
    return compat?.enabled === true && Boolean(getKomariPackage(compat.version))
      && (compat.allowAnyIp || requestIsAllowed(request, compat.ranges));
  } catch { return false; }
}

export async function projectServiceLinks(db, cards, settings, project, options = {}) {
  const source=options.packed?.env?.DB??db;
  const fresh=()=>options.packed&&typeof source.withSession==='function'?source.withSession('first-primary'):db;
  const getSubscriptions=()=>options.includeSubscriptions?publicSubscriptionCards(fresh(),settings):[];
  if (!cards.length) return getSubscriptions();
  const { results } = await db.prepare(`
    SELECT id, name, traffic_limit, traffic_calc_type FROM servers
    WHERE is_hidden = '0' AND id IN (${cards.map(() => '?').join(',')})
  `).bind(...cards.map(card => card.nodeId)).all();
  const rows = new Map(results.map(row => [row.id, row]));
  const eligibleCards = cards.filter(c => rows.has(c.nodeId));
  const getPools=current=>options.includePools&&settings.show_tf==='true'?publicTrafficPools(fresh(),current):new Map();
  const getHealth=()=>options.includeHealth?getLinkHealth(db,eligibleCards,Date.now(),options):new Map();
  let health,pools,subscriptions;
  if (options.packed && options.includeHealth) {
    // Snapshot IO is the longest external await. Do not project private
    // subscription membership or pooled values from an earlier read.
    health=await getHealth();
    if (eligibleCards.length) {
      const {results: current}=await fresh().prepare(`SELECT id FROM servers WHERE is_hidden='0' AND id IN (SELECT value FROM json_each(?))`)
        .bind(JSON.stringify(eligibleCards.map(c=>c.nodeId))).all();
      const publicNow=new Set(current.map(x=>x.id));
      for (const id of rows.keys()) if (!publicNow.has(id)) rows.delete(id);
    }
    [pools,subscriptions]=await Promise.all([getPools(eligibleCards.filter(c=>rows.has(c.nodeId))),getSubscriptions()]);
  } else {
    [health,pools,subscriptions]=await Promise.all([getHealth(),getPools(eligibleCards),getSubscriptions()]);
  }
  return [...cards.flatMap(({ nodeId, name }) => {
    const row = rows.get(nodeId);
    if (!row) return [];
    const { uuid, name: nodeName, traffic_limit, traffic_limit_type } = project(row, undefined, settings);
    return [{ name: name || nodeName, ...(health.has(nodeId) ? { [options.presentation?'presentation':'health']:health.get(nodeId) } : {}), ...(pools.has(nodeId) ? { pool:pools.get(nodeId) } : {}), node: { uuid, name: nodeName, traffic_limit, traffic_limit_type } }];
  }),...subscriptions];
}

export async function handleGetServiceLinkNodes({ env }) {
  const { results } = await env.DB.prepare(
    "SELECT id, name FROM servers WHERE is_hidden = '0' ORDER BY sort_order ASC, id ASC"
  ).all();
  return createSuccessResponse({ nodes: results.filter(row => UUID.test(row.id)), tasks: await serviceLinkOptions(env.DB) }, NO_STORE);
}
