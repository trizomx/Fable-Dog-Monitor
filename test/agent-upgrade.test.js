import { FABLE_AGENT_RELEASE_VERSION } from '../src/shared/fableAgentRelease.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import worker from '../src/index.js'
import { AGENT_UPGRADE_PATH, createAgentUpgradeAdminActions, handleAgentUpgrade } from '../src/features/agentUpgrade/handlers.js'
import { AUTH_COOKIE_NAME, generateToken } from '../src/middleware/auth.js'
import { loadSiteSettings } from '../src/utils/settings.js'
import { batchAgentStatus, batchAgentTarget, canQueueBatchAgent, runAgentUpgradeBatch, selectedAgentUpgradeNodes } from '../src/frontend/views/admin/agentUpgrade.js'

const SITE = 'https://fixture.invalid'
const SECRET = 'synthetic-agent-key-never-a-real-credential'
const A = '3f04f54f-ded2-45bc-a400-d96a983ad995'
const B = '245296ef-018d-4f34-bc52-868181787faf'
const UNKNOWN = '1a4f45f4-0000-4000-a000-123456789abc'

async function fixture(t, target = '1.1.5i') {
  const mf = new Miniflare({ modules: true, script: 'export default {fetch(){return new Response()}}', d1Databases: ['DB'] })
  t.after(() => mf.dispose())
  const db = await mf.getD1Database('DB')
  await db.batch([
    db.prepare('CREATE TABLE servers (id TEXT PRIMARY KEY)'),
    db.prepare('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    ...[A,B].map(id => db.prepare('INSERT INTO servers VALUES (?)').bind(id))
  ])
  const env = { DB: db, API_SECRET: SECRET }
  const context = { waitUntil() {} }
  const sys = await loadSiteSettings(db)
  const jwt = await generateToken(env, sys)
  const json = { 'Content-Type': 'application/json' }
  const cookie = { Cookie: AUTH_COOKIE_NAME + '=' + encodeURIComponent(jwt) }
  const req = (action, id, headers) => new Request(SITE + '/admin/api', { headers, method:'POST', body: JSON.stringify({ action, id }) })
  const action = createAgentUpgradeAdminActions(target)
  return {
    db,
    poll({ id = A, version = '1.1.5h', secret = SECRET, enabled = '1', path = AGENT_UPGRADE_PATH, now = Date.now(), post } = {}) {
      const request = new Request(SITE + path, {
        headers: { ...json, Authorization: 'Bearer ' + secret, 'X-Server-ID': id, 'X-Agent-Version': version, 'X-Agent-Upgrade-Enabled': enabled },
        method: post == null ? 'GET' : 'POST',
        body: post == null ? undefined : typeof post === 'string' ? post : JSON.stringify({ schema: 1, ...post })
      })
      return now - Date.now() > 10_000 ? handleAgentUpgrade(request, env, now) : worker.fetch(request, env, context)
    },
    prod(action, headers = {}, id = A) { return worker.fetch(req(action, id, { ...json, ...headers }), env, context) },
    admin(which, id = A, headers = {}, withJson = true) {
      const request = req(which, id, { ...cookie, ...(withJson ? json : {}), ...headers })
      return action[which]({ request, env, data: { id }, sys })
    },
    jwt, cookie
  }
}

test('Agent update stays limited to admin, opted-in Fable nodes and a fixed released target', async t => {
  const f = await fixture(t)
  assert.equal((await f.prod('agentUpgradeQueue')).status, 401)
  assert.equal((await f.prod('agentUpgradeQueue', { Authorization: 'Bearer ' + SECRET })).status, 401)
  assert.equal((await f.admin('agentUpgradeQueue')).status, 409)
  assert.equal((await f.poll({ id: UNKNOWN })).status, 404)
  assert.equal((await f.poll({ secret: 'wrong' })).status, 401)
  assert.equal((await f.poll({ version: '1.1.5f' })).status, 403)
  assert.equal((await f.poll({ version: '1.1.5g' })).status, 403, 'older Agent must not accept a paired panel job')
  assert.equal((await f.poll({ version: '1.1.6c' })).status, 403)
  assert.equal((await f.poll({ enabled: '0' })).status, 403)
  assert.equal((await f.poll({ path: AGENT_UPGRADE_PATH + '?url=https://invalid.invalid' })).status, 400)
  assert.deepEqual(await (await f.poll()).json(), { schema: 1, job: null })
  assert.equal((await f.admin('agentUpgradeQueue', A, { Origin: 'https://elsewhere.invalid' })).status, 403)
  assert.equal((await f.admin('agentUpgradeQueue', A, { Origin: 'https://elsewhere.invalid', Authorization: 'Bearer fake' })).status, 403)
  assert.equal((await f.admin('agentUpgradeQueue', A, {}, false)).status, 403)
  assert.equal((await f.poll({ version: FABLE_AGENT_RELEASE_VERSION })).status, 200)
  assert.equal((await f.prod('agentUpgradeQueue', f.cookie)).status, 409, 'the installed current release is never reinstalled')
  assert.equal((await f.poll()).status, 200)
  const ready = await (await f.admin('agentUpgradeStatus')).json()
  assert.equal(ready.ready, true)
  assert.equal(ready.can_queue, true)
  assert.equal(ready.current_version, '1.1.5h')
  const outcomes = await Promise.all([f.admin('agentUpgradeQueue'), f.admin('agentUpgradeQueue', A, { Origin: 'https://other.example', Authorization: 'Bearer ' + f.jwt })])
  assert.deepEqual(outcomes.map(o=>o.status), [200,200])
  const a = await outcomes[0].json()
  const b = await outcomes[1].json()
  assert.equal(a.job.id, b.job.id)
  assert.equal(a.job.target_version, '1.1.5i')
  assert.equal(a.job.state, 'queued')
  assert.deepEqual(await (await f.poll({id:B})).json(), { schema:1, job:null })
})

test('updates need a startup receipt at the target version after the Agent claims the job', async t => {
  const f = await fixture(t)
  await f.poll()
  const { job } = await (await f.admin('agentUpgradeQueue')).json()
  const post = (state, opts) => f.poll({ ...opts, post: { id: job.id, state } })
  assert.equal((await post('succeeded', { version: '1.1.5i' })).status, 409)
  assert.equal((await post('running', { id: B })).status, 404)
  assert.equal((await f.poll({ post: 'x'.repeat(513) })).status, 400)
  assert.deepEqual(await (await post('running')).json(), { schema:1, accepted:true })
  assert.deepEqual(await (await post('running')).json(), { schema:1, accepted:true })
  assert.equal((await post('succeeded')).status, 409)
  assert.equal((await post('succeeded', { version:'1.1.5j' })).status, 409)
  assert.equal((await post('succeeded', { version:'1.1.5i', now: job.expires_at + 1 })).status, 409)
  assert.equal((await (await f.poll()).json()).job.state, 'running')
  assert.equal((await (await f.poll({ now: job.expires_at + 1 })).json()).job, null)
  assert.deepEqual(await (await post('succeeded', { version:'1.1.5i' })).json(), { schema:1, accepted:true })
  assert.equal((await post('failed')).status, 409)
  const state = await (await f.admin('agentUpgradeStatus')).json()
  assert.equal(state.job.state, 'succeeded')
  assert.equal(state.current_version, '1.1.5i')
  assert.equal(state.can_queue, false)
  assert.equal((await f.admin('agentUpgradeQueue')).status, 409)
  assert.equal((await (await f.poll({ version:'1.1.5i' })).json()).job, null)
})

test('failed tasks are visible, retry with a new job ID, and deletion removes the job', async t => {
  const f = await fixture(t)
  await f.poll()
  const first = (await (await f.admin('agentUpgradeQueue')).json()).job
  const result = await f.poll({ post: { id: first.id, state:'failed' } })
  assert.deepEqual(await result.json(), { schema:1, accepted:true })
  const status = await (await f.admin('agentUpgradeStatus')).json()
  assert.equal(status.job.state, 'failed')
  assert.equal(status.can_queue, true)
  const second = (await (await f.admin('agentUpgradeQueue')).json()).job
  assert.notEqual(second.id, first.id)
  assert.equal((await f.poll({ post: { id:first.id, state:'failed' } })).status, 404)
  await f.db.prepare('DELETE FROM servers WHERE id=?').bind(A).run()
  assert.equal((await f.poll()).status, 404)
})

test('batch eligible selection uses the existing per-node jobs and waits for a real update receipt', async t => {
  const f = await fixture(t)
  await f.poll({ id: A })
  assert.equal((await f.poll({ id: B, enabled: '0' })).status, 403)
  const rows = selectedAgentUpgradeNodes(
    [{ id: A, name: 'A' }, { id: B, name: 'B' }, { id: 'not-selected' }],
    [A, B, A, UNKNOWN]
  )
  assert.deepEqual(rows.map(row => row.id), [A, B])
  await runAgentUpgradeBatch(rows, async row => {
    row.status = await (await f.admin('agentUpgradeStatus', row.id)).json()
    row.phase = batchAgentStatus(row.status)
  })
  assert.deepEqual(rows.map(row => row.phase), ['ready', 'skipped'])
  assert.deepEqual(rows.filter(canQueueBatchAgent).map(row => row.id), [A])
  const queued = []
  await runAgentUpgradeBatch(rows.filter(canQueueBatchAgent), async row => {
    queued.push({ id: row.id, ...await (await f.admin('agentUpgradeQueue', row.id)).json() })
  })
  assert.equal(queued.length, 1)
  assert.equal(queued[0].job.state, 'queued')
  assert.equal(queued[0].job.target_version, '1.1.5i')
  const a = await (await f.admin('agentUpgradeStatus', A)).json()
  assert.equal(batchAgentStatus(a), 'already')
  assert.equal(canQueueBatchAgent({ phase: 'ready', status: { ...a, can_queue: true } }), false)
  assert.equal((await (await f.admin('agentUpgradeStatus', B)).json()).job, null)
  await f.poll({ id: A, post: { id: a.job.id, state: 'running' } })
  await f.poll({ id: A, version: '1.1.5i', post: { id: a.job.id, state: 'succeeded' } })
  assert.equal(batchAgentStatus(await (await f.admin('agentUpgradeStatus', A)).json()), 'succeeded')
  const failed = { can_queue: true, job: { state: 'failed' } }
  assert.equal(batchAgentStatus(failed), 'failed')
  assert.equal(canQueueBatchAgent({ phase: 'failed', status: failed }), true)
  assert.equal(canQueueBatchAgent({ phase: 'uncertain', status: { can_queue: true } }), false)
})

test('batch does not mistake success from the previous release for the current upgrade', async t => {
  const f = await fixture(t, '1.1.5r')
  const latest = FABLE_AGENT_RELEASE_VERSION
  assert.notEqual(latest, '1.1.5r')
  for (const id of [A, B]) {
    assert.equal((await f.poll({ id, version: '1.1.5q' })).status, 200)
    const { job } = await (await f.admin('agentUpgradeQueue', id)).json()
    assert.equal((await f.poll({ id, version: '1.1.5q', post: { id: job.id, state: 'running' } })).status, 200)
    assert.equal((await f.poll({ id, version: '1.1.5r', post: { id: job.id, state: 'succeeded' } })).status, 200)
  }
  const adminLatest = async (action, id) => {
    const response = await f.prod(action, f.cookie, id)
    assert.equal(response.status, 200)
    return response.json()
  }
  const rows = selectedAgentUpgradeNodes([{ id: A }, { id: B }], [A, B])
  await runAgentUpgradeBatch(rows, async row => {
    row.status = await adminLatest('agentUpgradeStatus', row.id)
    assert.equal(row.status.job.state, 'succeeded')
    assert.equal(row.status.job.target_version, '1.1.5r')
    assert.equal(row.status.current_version, '1.1.5r')
    assert.equal(row.status.target_version, latest)
    assert.equal(row.status.can_queue, true)
    row.phase = batchAgentStatus(row.status)
  })
  // Batch workers intentionally catch row errors; make the test assertion here.
  assert.deepEqual(rows.map(row => row.phase), ['ready', 'ready'])
  assert.deepEqual(rows.map(row => batchAgentTarget(row.status)), [latest, latest])
  await runAgentUpgradeBatch(rows.filter(canQueueBatchAgent), async row => {
    row.next = await adminLatest('agentUpgradeQueue', row.id)
  })
  assert.deepEqual(rows.map(row => row.next?.job.target_version), [latest, latest])
  assert.deepEqual(rows.map(row => row.next?.job.state), ['queued', 'queued'])
  const jobId = rows[0].next.job.id
  await f.poll({ id: A, version: '1.1.5r', post: { id: jobId, state: 'running' } })
  await f.poll({ id: A, version: latest, post: { id: jobId, state: 'succeeded' } })
  assert.equal(batchAgentStatus(await adminLatest('agentUpgradeStatus', A)), 'succeeded')
  assert.equal(batchAgentStatus(await adminLatest('agentUpgradeStatus', B)), 'already')

  // If the node rolls back after successful startup, the old receipt no longer
  // matches the version it's reporting now and must not block a new attempt.
  await f.poll({ id: A, version: '1.1.5r' })
  const rolledBack = await adminLatest('agentUpgradeStatus', A)
  assert.equal(rolledBack.job.state, 'succeeded')
  assert.equal(batchAgentStatus(rolledBack), 'ready')
  assert.equal(canQueueBatchAgent({ phase: batchAgentStatus(rolledBack), status: rolledBack }), true)
})

test('batch request fan-out is bounded; cancellation on site switch starts no further jobs', async () => {
  let active = true, inFlight = 0, peak = 0
  const started = [], releases = []
  const batch = runAgentUpgradeBatch([1, 2, 3, 4, 5], async node => {
    started.push(node)
    peak = Math.max(peak, ++inFlight)
    await new Promise(resolve => releases.push(resolve))
    inFlight--
  }, () => active)
  assert.deepEqual(started, [1, 2, 3])
  active = false
  releases.forEach(resolve => resolve())
  await batch
  assert.equal(peak, 3)
  assert.deepEqual(started, [1, 2, 3])
  await runAgentUpgradeBatch([1, 2, 3, 4], async node => {
    if (node === 1) throw Error('simulated failure')
    started.push(node)
  })
  assert.deepEqual(started.slice(3).sort(), [2, 3, 4])
})
