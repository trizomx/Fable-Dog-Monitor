import { ensureAgentUninstall, UNINSTALL_ACTIVE } from '../agentUninstall/store.js'
import { getAuthenticatedToken } from '../../middleware/auth.js'
import { FABLE_AGENT_RELEASE_VERSION, isFableAgentReleaseVersion } from '../../shared/fableAgentRelease.js'

export const AGENT_UPGRADE_PATH = '/update/agent-upgrade'
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const VERSION = /^v?(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})([c-z])$/i
const OPT_IN_MIN = '1.1.5h'
const JOB_LIFETIME = 15 * 60_000
const CAPABILITY_LIFETIME = 4 * 60_000
const knownSchemas = new WeakMap()
const contentIsJson = request => /^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')
const reply = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store', ...headers } })
const error = (code, status = 400) => reply({ error: code, code: status }, status)

function normalize(version) {
  return typeof version === 'string' && VERSION.test(version) ? version.toLowerCase().replace(/^v/, '') : ''
}
function compareVersions(a, b) {
  const parts = version => {
    const [, major, minor, patch, revision] = VERSION.exec(version)
    return [+major, +minor, +patch, revision.charCodeAt(0)]
  }
  const bParts = parts(b)
  return parts(a).map((part, i) => part - bParts[i]).find(Boolean) || 0
}
function supports(version) {
  return !!version && isFableAgentReleaseVersion(version) && compareVersions(version, OPT_IN_MIN) >= 0
}
export function ensure(db) {
  if (!knownSchemas.has(db)) {
    const pending = db.prepare(`CREATE TABLE IF NOT EXISTS fable_agent_upgrade (
      node_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
      active_version TEXT NOT NULL, seen_at INTEGER NOT NULL,
      job_id TEXT UNIQUE, target_version TEXT, requested_at INTEGER,
      expires_at INTEGER, state TEXT, updated_at INTEGER
    ) WITHOUT ROWID`).run().catch(e => { knownSchemas.delete(db); throw e })
    knownSchemas.set(db, pending)
  }
  return knownSchemas.get(db)
}

const rowFor = (db, id) => db.prepare('SELECT * FROM fable_agent_upgrade WHERE node_id=?').bind(id).first()
const shape = (row, now, target) => {
  const current = normalize(row?.active_version)
  const ready = supports(current) && row.seen_at > now - CAPABILITY_LIFETIME
  const state = row?.expires_at <= now && ['queued', 'running'].includes(row?.state) ? 'expired' : row?.state
  return {
    ready, current_version: current, target_version: target,
    can_queue: !!(ready && target && compareVersions(target, current) > 0 && !['queued', 'running'].includes(state)),
    job: row?.job_id ? {
      id: row.job_id, target_version: row.target_version, expires_at: row.expires_at, state, updated_at: row.updated_at,
    } : null
  }
}

async function sameSiteOrAdminBearer(request, env, sys) {
  const origin = request.headers.get('Origin')
  if (!origin || origin === new URL(request.url).origin) return true
  // Multi-site admin UI may use a bearer for a configured different owner site.
  // Never allow a cross-origin upgrade mutation with ambient cookies alone.
  const bearer = request.headers.get('Authorization')
  if (!bearer) return false
  const url = new URL(request.url)
  url.search = ''
  return !!await getAuthenticatedToken(new Request(url, { headers: { Authorization: bearer } }), env, sys)
}

export function createAgentUpgradeAdminActions(targetVersion = FABLE_AGENT_RELEASE_VERSION) {
  const target = normalize(targetVersion)
  const guard = handler => async args => {
    try {
      if (typeof args.data?.id !== 'string' || !UUID.test(args.data.id)) return error('agentUpgradeInvalidNode')
      return await handler(args, args.data.id)
    } catch {
      console.warn('[Agent Upgrade] job store unavailable')
      return error('agentUpgradeUnavailable', 503)
    }
  }
  return {
    agentUpgradeStatus: guard(async ({ env }, id) => {
      await ensure(env.DB)
      return reply(shape(await rowFor(env.DB, id), Date.now(), target))
    }),
    agentUpgradeQueue: guard(async ({ request, env, sys }, id) => {
      if (!contentIsJson(request) || !await sameSiteOrAdminBearer(request, env, sys)) {
        return error('agentUpgradeForbidden', 403)
      }
      const db = env.DB
      await ensure(db)
      await ensureAgentUninstall(db)
      const now = Date.now()
      const row = await rowFor(db, id)
      const current = shape(row, now, target)
      if (!current.ready) return error('agentUpgradeNotReady', 409)
      if (['queued', 'running'].includes(current.job?.state)) return reply(current)
      if (!current.can_queue) return error('agentUpgradeNoNewerVersion', 409)
      const job = crypto.randomUUID()
      // Compare-and-set: concurrent clicks cannot mint two active jobs, and
      // a capability/version change between the read and write invalidates it.
      await db.prepare(`UPDATE fable_agent_upgrade SET job_id=?,target_version=?,requested_at=?,expires_at=?,
        state='queued',updated_at=?
        WHERE node_id=? AND active_version=? AND seen_at>? AND
          (job_id IS NULL OR state NOT IN ('queued','running') OR expires_at<=?)
          AND NOT EXISTS (SELECT 1 FROM fable_agent_uninstall WHERE node_id=? AND ${UNINSTALL_ACTIVE})`)
        .bind(job, target, now, now + JOB_LIFETIME, now, id, row.active_version, now - CAPABILITY_LIFETIME, now, id, now).run()
      const status = shape(await rowFor(db, id), now, target)
      return ['queued', 'running'].includes(status.job?.state) ? reply(status) : error('agentUpgradeNotReady', 409)
    })
  }
}

export const agentUpgradeAdminActions = createAgentUpgradeAdminActions()

async function authorized(request, secret) {
  const value = request.headers.get('Authorization')
  if (!secret || secret.length > 4096 || !value || value.length > 4103 || !/^bearer /i.test(value)) return false
  const enc = new TextEncoder()
  const [a,b] = await Promise.all([value.slice(7), secret].map(async s =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))))
  return a.reduce((mask, byte, i) => mask | (byte ^ b[i]), 0) === 0
}

async function readAck(request) {
  if (!contentIsJson(request) || !request.body) return null
  const reader = request.body.getReader()
  let size = 0
  const decode = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 512) { void reader.cancel().catch(() => {}); return null }
      text += decode.decode(value, { stream: true })
    }
    return JSON.parse(text + decode.decode())
  } catch { return null }
  finally { reader.releaseLock() }
}

export async function handleAgentUpgrade(request, env, now = Date.now()) {
  try {
    if (!['GET', 'POST'].includes(request.method)) {
      return reply({ error: 'agentUpgradeMethod', code: 405 }, 405, { Allow: 'GET, POST' })
    }
    if (new URL(request.url).search) return error('agentUpgradeInvalidRequest')
    if (!await authorized(request, env.API_SECRET)) return error('agentUpgradeUnauthorized', 401)
    const id = request.headers.get('X-Server-ID')
    const version = normalize(request.headers.get('X-Agent-Version'))
    if (!id || !UUID.test(id)) return error('agentUpgradeInvalidNode')
    if (!supports(version) || request.headers.get('X-Agent-Upgrade-Enabled') !== '1') {
      return error('agentUpgradeNotEnabled', 403)
    }
    const db = env.DB
    await ensure(db)
    if (request.method === 'GET') {
      // Never create a node, and a high-frequency repeat from one node does
      // not need a D1 write on every request.
      await db.prepare(`INSERT INTO fable_agent_upgrade(node_id,active_version,seen_at)
        SELECT id,?,? FROM servers WHERE id=?
        ON CONFLICT(node_id) DO UPDATE SET active_version=excluded.active_version,seen_at=excluded.seen_at
        WHERE active_version<>excluded.active_version OR seen_at<=?`)
        .bind(version, now, id, now - 2 * 60_000).run()
      const row = await rowFor(db, id)
      if (!row) return error('agentUpgradeUnknownNode', 404)
      const job = row.expires_at > now && ['queued', 'running'].includes(row.state) ? {
        id: row.job_id, target_version: row.target_version, expires_at: row.expires_at, state: row.state,
      } : null
      return reply({ schema: 1, job })
    }

    const data = await readAck(request)
    if (!data || data.schema !== 1 || typeof data.id !== 'string' || !UUID.test(data.id) ||
      !['running', 'succeeded', 'failed', 'unsupported'].includes(data.state)) return error('agentUpgradeInvalidReceipt')
    const row = await rowFor(db, id)
    if (!row || row.job_id !== data.id || !normalize(row.target_version)) return error('agentUpgradeUnknownJob', 404)
    if (row.expires_at <= now) return error('agentUpgradeExpired', 409)
    if (data.state === 'succeeded' ? version !== row.target_version :
      data.state === 'running' && compareVersions(version, row.target_version) >= 0) return error('agentUpgradeVersionMismatch', 409)
    if (row.state === data.state) return reply({ schema: 1, accepted: true })
    const valid = data.state === 'running' ? row.state === 'queued' :
      data.state === 'unsupported' || data.state === 'failed' ? ['queued', 'running'].includes(row.state) : row.state === 'running'
    if (!valid) return error('agentUpgradeInvalidTransition', 409)
    const updated = await db.prepare(`UPDATE fable_agent_upgrade SET state=?,updated_at=?,active_version=?,seen_at=?
      WHERE node_id=? AND job_id=? AND state=? AND expires_at>?`)
      .bind(data.state, now, version, now, id, data.id, row.state, now).run()
    if (!updated.meta?.changes && (await rowFor(db, id))?.state !== data.state) return error('agentUpgradeInvalidTransition', 409)
    return reply({ schema: 1, accepted: true })
  } catch {
    console.warn('[Agent Upgrade] endpoint unavailable')
    return error('agentUpgradeUnavailable', 503)
  }
}
