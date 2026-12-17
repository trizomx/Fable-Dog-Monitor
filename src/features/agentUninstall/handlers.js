import { clearServerDetailCache, clearServersListCache } from '../../utils/cache.js'
import { getAuthenticatedToken } from '../../middleware/auth.js'
import { ensure as ensureAgentUpgrade } from '../agentUpgrade/handlers.js'
import { ensureAgentUninstall, prepareNodeDeletion, latestUninstallReceipt, uninstallReceipt, uninstallRow } from './store.js'

export const AGENT_UNINSTALL_PATH = '/update/agent-uninstall'
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const KEY = /^[a-f0-9]{64}$/
const QUEUE_MS = 15 * 60_000
// At most 96 readiness writes/day per paired installation; never refresh an
// unknown credential. A recent check-in is not a guarantee it is still online.
const HEARTBEAT_MS = 15 * 60_000
const READY_MS = 18 * 60_000
const enc = new TextEncoder()
const json = (request) => /^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')
const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
const error = (code, status = 400) => reply({ error: code, code: status }, status)
const sha = async (value) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value))), b => b.toString(16).padStart(2, '0')).join('')
const same = (a, b) => {
  if (!a || !b || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
const open = (row, now) => ['running','confirmed'].includes(row?.state) || (row?.state === 'queued' && row.expires_at > now)
const hasNode = (db, id, generation) =>
  db.prepare('SELECT 1 AS success FROM servers WHERE id=? AND timestamp=?').bind(id, generation).first()
const shape = (row, now) => ({
  paired: !!row,
  ready: !!row?.seen_at && row.seen_at > now - READY_MS,
  last_seen_at: row?.seen_at ?? null,
  job: row?.job_id ? { id: row.job_id, keep_data: !!row.keep_data, updated_at: row.updated_at,
    state: row.state === 'queued' && row.expires_at <= now ? 'expired' : row.state === 'confirmed' ? 'running' : row.state,
    failure: row.failure || null } : null
})

async function sameSiteOrAdmin(request, env, sys) {
  if (!json(request)) return false
  const origin = request.headers.get('Origin')
  if (!origin || origin === new URL(request.url).origin) return true
  const authorization = request.headers.get('Authorization')
  if (!authorization) return false
  return !!await getAuthenticatedToken(new Request(request.url, { headers: { Authorization: authorization } }), env, sys)
}

const guard = handler => async args => {
  try {
    const id = args.data?.id
    if (typeof id !== 'string' || !UUID.test(id)) return error('agentUninstallInvalidNode')
    await ensureAgentUninstall(args.env.DB)
    return await handler(args, id, Date.now())
  } catch {
    console.warn('[Agent Uninstall] admin store unavailable')
    return error('agentUninstallUnavailable', 503)
  }
}

export const agentUninstallAdminActions = {
  agentUninstallStatus: guard(async ({ env }, id, now) => {
    const db = env.DB
    const row = await uninstallRow(db, id)
    if (row || await db.prepare('SELECT 1 FROM servers WHERE id=?').bind(id).first()) return reply(shape(row, now))
    const receipt = await latestUninstallReceipt(db, id)
    return reply(receipt ? shape({...receipt,state:'succeeded'}, now) : shape(null,now))
  }),
  agentUninstallCancel: guard(async ({ request, env, sys, data }, id, now) => {
    if (!await sameSiteOrAdmin(request, env, sys)) return error('agentUninstallForbidden', 403)
    if (typeof data.job_id !== 'string' || !UUID.test(data.job_id)) return error('agentUninstallInvalidReceipt')
    const db = env.DB
    const cancelled = await db.prepare(`UPDATE fable_agent_uninstall SET state='cancelled',updated_at=?
      WHERE node_id=? AND job_id=? AND state='queued' AND expires_at>?`).bind(now,id,data.job_id,now).run()
    const row = await uninstallRow(db,id)
    if (cancelled.meta?.changes !== 1 && !(row?.job_id===data.job_id && row.state==='cancelled')) {
      return error('agentUninstallBusy',409)
    }
    return reply(shape(row,now))
  }),
  agentUninstallPair: guard(async ({ request, env, sys, data }, id, now) => {
    if (!await sameSiteOrAdmin(request, env, sys)) return error('agentUninstallForbidden', 403)
    if (typeof data.pair_code !== 'string' || !KEY.test(data.pair_code)) return error('agentUninstallInvalidPairCode')
    const db = env.DB
    const digest = await sha(data.pair_code)
    const usedByAnother = `SELECT key_hash FROM fable_agent_uninstall WHERE key_hash=? AND node_id<>?
      UNION ALL SELECT key_hash FROM fable_agent_uninstall_receipt WHERE key_hash=? AND finalized=1
        AND (state='succeeded' OR node_id<>?)`
    const pairingScope = [digest,id,digest,id]
    const write = await db.prepare(`INSERT INTO fable_agent_uninstall(node_id,generation,key_hash)
      SELECT id,timestamp,? FROM servers WHERE id=? AND timestamp IS NOT NULL AND NOT EXISTS (${usedByAnother})
      ON CONFLICT(node_id) DO UPDATE SET generation=excluded.generation,key_hash=excluded.key_hash,
        seen_at=NULL,job_id=NULL,keep_data=NULL,expires_at=NULL,started_at=NULL,state=NULL,updated_at=NULL,failure=NULL
      WHERE (generation<>excluded.generation OR key_hash<>excluded.key_hash)
        AND NOT (state IS 'running' OR state IS 'confirmed' OR (state IS 'queued' AND expires_at>?))`).bind(digest, id, ...pairingScope, now).run()
    if (!write.meta?.changes && await db.prepare(usedByAnother).bind(...pairingScope).first()) {
      return error('agentUninstallPairCodeInUse',409)
    }
    const row = await uninstallRow(db, id)
    if (!row || !await hasNode(db, id, row.generation)) return error('agentUninstallUnknownNode', 404)
    if (write.meta?.changes !== 1 && !same(row.key_hash, digest)) return error('agentUninstallBusy', 409)
    return reply(shape(row, now))
  }),
  agentUninstallQueue: guard(async ({ request, env, sys, data }, id, now) => {
    if (!await sameSiteOrAdmin(request, env, sys)) return error('agentUninstallForbidden', 403)
    if (typeof data.keep_data !== 'boolean' || data.confirm !== id) return error('agentUninstallConfirmation')
    const db = env.DB
    await ensureAgentUpgrade(db)
    const row = await uninstallRow(db, id)
    if (open(row, now)) {
      return !!row.keep_data === data.keep_data ? reply(shape(row, now)) : error('agentUninstallBusy', 409)
    }
    if (!row?.seen_at || row.seen_at <= now - READY_MS) return error('agentUninstallNotReady', 409)
    const queued = await db.prepare(`UPDATE fable_agent_uninstall
      SET job_id=?,keep_data=?,expires_at=?,state='queued',updated_at=?,started_at=NULL,failure=NULL
      WHERE node_id=? AND generation=? AND key_hash=? AND seen_at>?
        AND NOT (state IS 'running' OR state IS 'confirmed' OR (state IS 'queued' AND expires_at>?))
        AND EXISTS (SELECT 1 FROM servers WHERE id=? AND timestamp=?)
        AND NOT EXISTS (SELECT 1 FROM fable_agent_upgrade WHERE node_id=? AND state IN ('queued','running') AND expires_at>?)`)
      .bind(crypto.randomUUID(), +data.keep_data, now + QUEUE_MS, now, id, row.generation, row.key_hash,
        now - READY_MS, now, id, row.generation, id, now).run()
    const after = await uninstallRow(db, id)
    if (queued.meta?.changes !== 1 && (!open(after, now) || !!after.keep_data !== data.keep_data)) return error('agentUninstallBusy', 409)
    return reply(shape(after, now))
  })
}

async function readReceipt(request) {
  if (!json(request) || !request.body) return null
  const reader = request.body.getReader()
  const decode = new TextDecoder('utf-8', { fatal: true })
  let size = 0, contents = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 512) { void reader.cancel().catch(() => {}); return null }
      contents += decode.decode(value, { stream: true })
    }
    return JSON.parse(contents + decode.decode())
  } catch { return null }
  finally { reader.releaseLock() }
}

const accepted = () => reply({ schema: 1, accepted: true })

export async function handleAgentUninstall(request, env, now = Date.now()) {
  try {
    if (!['GET', 'POST'].includes(request.method)) return error('agentUninstallMethod', 405)
    if (new URL(request.url).search) return error('agentUninstallInvalidRequest')
    const node = request.headers.get('X-Server-ID')
    const key = request.headers.get('X-Agent-Uninstall-Key')
    if (!node || !UUID.test(node) || !key || !KEY.test(key)) return error('agentUninstallUnauthorized', 401)
    const db = env.DB
    await ensureAgentUninstall(db)
    const row = await uninstallRow(db, node)
    const digest = await sha(key)

    if (request.method === 'GET') {
      if (!row || !same(row.key_hash,digest)) return error('agentUninstallUnauthorized',401)
      if (!await hasNode(db, node, row.generation)) return error('agentUninstallUnknownNode', 404)
      if (!row.seen_at || row.seen_at <= now - HEARTBEAT_MS) {
        await db.prepare(`UPDATE fable_agent_uninstall SET seen_at=? WHERE node_id=? AND generation=? AND key_hash=?
          AND (seen_at IS NULL OR seen_at<=?)`).bind(now, node, row.generation, digest, now - HEARTBEAT_MS).run()
      }
      return reply({ schema: 1, job: open(row, now) ? {
        id: row.job_id, generation: row.generation, keep_data: !!row.keep_data, expires_at: row.expires_at, state: row.state === 'confirmed' ? 'running' : row.state
      } : null })
    }

    const data = await readReceipt(request)
    if (!data || data.schema !== 1 || typeof data.id !== 'string' || !UUID.test(data.id) ||
      !Number.isSafeInteger(data.generation) || data.generation < 0 || typeof data.keep_data !== 'boolean' ||
      !['running','succeeded','failed'].includes(data.state) ||
      (data.state === 'failed' && !['launch','local-cleanup','interrupted'].includes(data.failure)) ||
      (data.state !== 'failed' && data.failure != null)) return error('agentUninstallInvalidReceipt')
    const receiptMatches = receipt => receipt && same(receipt.key_hash,digest)
      && receipt.generation===data.generation && !!receipt.keep_data===data.keep_data
      && receipt.state===data.state && (receipt.failure ?? null)===(data.failure ?? null)
    if (data.state !== 'running') {
      const former = await uninstallReceipt(db, node, data.id)
      if (receiptMatches(former)) return accepted()
    }
    if (!row || !same(row.key_hash,digest)) return error('agentUninstallUnauthorized',401)
    if (row.job_id !== data.id) return error('agentUninstallUnknownJob',404)
    if (row.generation!==data.generation || !!row.keep_data!==data.keep_data) return error('agentUninstallInvalidReceipt')
    const claim = 'node_id=? AND generation=? AND key_hash=? AND job_id=?'
    const params = [node, row.generation, digest, row.job_id]
    const nodeExists = await hasNode(db,node,row.generation)
    if (!nodeExists) return error('agentUninstallUnknownNode',404)

    if (data.state === 'running') {
      if (row.state === 'running') return accepted()
      const result = await db.prepare(`UPDATE fable_agent_uninstall SET state='running',started_at=?,updated_at=?
        WHERE ${claim} AND state='queued' AND expires_at>?
        AND EXISTS (SELECT 1 FROM servers WHERE id=? AND timestamp=?)`).bind(now,now,...params,now,node,row.generation).run()
      if (result.meta?.changes === 1) return accepted()
    } else if (data.state === 'failed' && ['running','failed'].includes(row.state)) {
      const mark = db.prepare(`UPDATE fable_agent_uninstall SET state='failed',failure=?,updated_at=?
        WHERE ${claim} AND state='running'`).bind(data.failure,now,...params)
      const record = db.prepare(`INSERT INTO fable_agent_uninstall_receipt
        (job_id,node_id,generation,key_hash,keep_data,updated_at,state,failure,finalized)
        SELECT job_id,node_id,generation,key_hash,keep_data,updated_at,'failed',failure,1
        FROM fable_agent_uninstall WHERE ${claim} AND state='failed' AND failure=?
        ON CONFLICT(job_id) DO NOTHING`).bind(...params,data.failure)
      await db.batch([mark,record])
    } else if (data.state === 'succeeded' && ['running', 'confirmed'].includes(row.state)) {
      const finish = `UPDATE fable_agent_uninstall SET state='confirmed',updated_at=? WHERE ${claim}
        AND state='running' AND EXISTS (SELECT 1 FROM servers WHERE id=? AND timestamp=?)`
      // One transaction: the authenticated receipt exists before the guarded
      // node deletion. Failed D1 finalization rolls back both, permitting retry.
      const deletionGuard = `timestamp=? AND EXISTS (SELECT 1 FROM fable_agent_uninstall WHERE ${claim} AND state='confirmed')`
      // On old schema the history tables lack a timestamp matching the node
      // generation; apply the generation predicate against servers explicitly.
      const historyGuard = `EXISTS (SELECT 1 FROM servers WHERE id=? AND timestamp=?)
        AND EXISTS (SELECT 1 FROM fable_agent_uninstall WHERE ${claim} AND state='confirmed')`
      const deletes = await prepareNodeDeletion(db, node, historyGuard, [node, row.generation, ...params])
      deletes[deletes.length-1] = db.prepare(`DELETE FROM servers WHERE id=? AND (${deletionGuard})`).bind(node, row.generation, ...params)
      const keepReceipt = db.prepare(`INSERT INTO fable_agent_uninstall_receipt(job_id,node_id,generation,key_hash,keep_data,updated_at,state,failure,finalized)
        SELECT job_id,node_id,generation,key_hash,keep_data,?,'succeeded',NULL,0 FROM fable_agent_uninstall WHERE ${claim} AND state='confirmed'
        ON CONFLICT(job_id) DO NOTHING`).bind(now,...params)
      // NULL violates the NOT NULL constraint if a trigger prevented deletion.
      // This atomically rolls back even the legacy pre-delete history work.
      const finalize = db.prepare(`UPDATE fable_agent_uninstall_receipt SET
        finalized=CASE WHEN EXISTS (SELECT 1 FROM servers WHERE id=?) THEN NULL ELSE 1 END
        WHERE job_id=? AND node_id=? AND key_hash=? AND finalized=0`).bind(node,row.job_id,node,digest)
      const result = await db.batch([db.prepare(finish).bind(now, ...params, node, row.generation), keepReceipt, ...deletes, finalize])
      if (result.at(-1)?.meta?.changes === 1) {
        clearServersListCache()
        clearServerDetailCache()
        return accepted()
      }
    }
    if (data.state !== 'running') {
      if (receiptMatches(await uninstallReceipt(db,node,data.id))) return accepted()
    } else {
      const latest = await uninstallRow(db,node)
      if (latest?.job_id===data.id && same(latest.key_hash,digest) && latest.state===data.state &&
        await hasNode(db,node,row.generation)) return accepted()
    }
    return error('agentUninstallInvalidTransition', 409)
  } catch {
    console.warn('[Agent Uninstall] job store unavailable')
    return error('agentUninstallUnavailable', 503)
  }
}
