import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { CURRENT_VERSION } from '../src/utils/config.js'
import * as versionHelpers from '../src/shared/adminVersion.js'

const manifest = JSON.parse(await readFile(new URL('../version.json', import.meta.url), 'utf8'))
const upstreamWorkers = 'https://raw.githubusercontent.com/huilang-me/CF-Server-Monitor/refs/heads/main/version.json'
const upstreamAgent = 'https://api.github.com/repos/huilang-me/cfsm-agent/releases/latest'
const upstreamAgentPage = 'https://github.com/huilang-me/cfsm-agent/releases/latest'
const releaseJson = tag => Response.json({ tag_name: tag, prerelease: false, draft: false })

test('the installed Workers version agrees with the checked-in release metadata', () => {
  assert.match(CURRENT_VERSION, /^\d+\.\d+\.\d+/)
  assert.equal(CURRENT_VERSION, manifest.workers)
})

test('the Workers version check uses the live upstream manifest and refreshes its cache', async (t) => {
  const { getRemoteVersion } = await import('../src/utils/version.js?refresh-test')
  let now = Date.UTC(2026, 11, 9, 12)
  let nextVersion = CURRENT_VERSION
  let checks = 0
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === upstreamWorkers) {
      checks++
      return Response.json({ workers: nextVersion, agent: 'not-the-agent-release-source' })
    }
    assert.equal(url, upstreamAgent)
    return releaseJson('v1.1.5')
  })
  assert.deepEqual(await getRemoteVersion(), { workers: CURRENT_VERSION, agent: 'v1.1.5' })
  nextVersion = '99.0.0 Beta4'
  assert.equal((await getRemoteVersion()).workers, CURRENT_VERSION)
  assert.equal(checks, 1)
  now += 10 * 60 * 1000 + 1
  assert.equal((await getRemoteVersion()).workers, nextVersion)
  assert.equal(checks, 2)
})

test('a cold failure does not turn into a falsely confirmed up-to-date version', async (t) => {
  const { getRemoteVersion, getUpstreamVersionChecks } = await import('../src/utils/version.js?failure-test')
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  assert.equal(await getRemoteVersion(), null)
  assert.deepEqual(getUpstreamVersionChecks().agent, { status: 'unavailable', version: null, last_success_at: null })
})

test('checks are independent: a cached Agent release is not a fresh result after a failure', async t => {
  const { getRemoteVersion, getUpstreamVersionChecks } = await import('../src/utils/version.js?status-test')
  let now = Date.UTC(2026, 11, 9, 12)
  let agentAttempts = 0
  let panelAttempts = 0
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === upstreamWorkers) {
      panelAttempts++
      return Response.json({ workers: '2.8.9' })
    }
    if (url === upstreamAgentPage) return new Response(null, { status: 502 })
    agentAttempts++
    if (agentAttempts === 2) return Response.json({ tag_name: 'v1.1.6-beta.1', prerelease: true })
    return releaseJson(agentAttempts === 1 ? 'v1.1.5' : 'v1.1.6')
  })
  await Promise.all([getRemoteVersion(), getRemoteVersion()])
  assert.equal(panelAttempts, 1)
  assert.equal(agentAttempts, 1)
  const last_success_at = getUpstreamVersionChecks().agent.last_success_at
  now += 10 * 60 * 1000 + 1
  assert.deepEqual(await getRemoteVersion(), { workers: '2.8.9', agent: 'v1.1.5' })
  assert.equal(getUpstreamVersionChecks().workers.status, 'fresh')
  assert.deepEqual(getUpstreamVersionChecks().agent, { status: 'stale', version: 'v1.1.5', last_success_at })
  now += 29 * 1000
  await getRemoteVersion()
  assert.equal(agentAttempts, 2)
  now += 1001
  await getRemoteVersion()
  assert.equal(panelAttempts, 2)
  assert.equal(agentAttempts, 3)
  assert.equal(getUpstreamVersionChecks().agent.status, 'fresh')
  assert.equal(getUpstreamVersionChecks().agent.version, 'v1.1.6')
})

test('stable release version comparison and GitHub build identity', () => {
  const { hasNewerUpstreamVersion, readAdminBuild, readStableAgentTag, UPSTREAM_AGENT_BASE_VERSION } = versionHelpers
  const panel = { panel: true }
  assert.equal(UPSTREAM_AGENT_BASE_VERSION, manifest.agent)
  assert.equal(hasNewerUpstreamVersion('2.8.8 Beta3', '2.8.9', panel), true)
  assert.equal(hasNewerUpstreamVersion('2.8.8 Beta3', '2.8.8-beta.4', panel), true)
  assert.equal(hasNewerUpstreamVersion('2.8.8 Beta3', '2.8.8', panel), true)
  assert.equal(hasNewerUpstreamVersion('2.8.8 Beta3', '2.8.8 Beta2', panel), false)
  assert.equal(hasNewerUpstreamVersion('2.8.8 Beta3', '2.8.7', panel), false)
  assert.equal(hasNewerUpstreamVersion('1.1.5', 'v1.1.6'), true)
  for (const v of ['v1.1.5', '1.1.4', '1.1.5e', '1.1.6-beta.1', '']) {
    assert.equal(hasNewerUpstreamVersion('1.1.5', v), false)
  }
  assert.equal(readStableAgentTag({ tag_name: 'v1.1.6', draft: true }), '')
  assert.equal(readStableAgentTag({ tag_name: 'v1.1.6-beta.1', prerelease: true }), '')
  assert.equal(readStableAgentTag({ tag_name: 'v1.1.6', draft: false, prerelease: false }), 'v1.1.6')
  const env = { GITHUB_ACTIONS: 'true', GITHUB_RUN_NUMBER: '148', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: '15a68dc3ac68a2ff7e757375ced3fba898a7790b' }
  assert.deepEqual(readAdminBuild(env), { number: '148', attempt: '2', sha: '15a68dc' })
  assert.equal(readAdminBuild({ ...env, GITHUB_RUN_ATTEMPT: '1' }).attempt, '')
  assert.equal(readAdminBuild({}), null)
  assert.equal(readAdminBuild({ ...env, GITHUB_SHA: '<html>' }), null)
})

test('official latest-release redirect confirms the stable Agent version when the API rate limits', async t => {
  const { getRemoteVersion, getUpstreamVersionChecks } = await import('../src/utils/version.js?rate-limit-test')
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.redirect])
    if (url === upstreamWorkers) return Response.json({ workers: '2.8.8 Beta3', agent: '99.0.0' })
    if (url === upstreamAgent) return new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '0' } })
    if (url === upstreamAgentPage) return Response.redirect('https://github.com/huilang-me/cfsm-agent/releases/tag/v1.1.5')
    assert.fail('unexpected outbound request')
  })
  assert.deepEqual(await getRemoteVersion(), { workers: '2.8.8 Beta3', agent: 'v1.1.5' })
  assert.deepEqual(calls, [[upstreamWorkers, undefined], [upstreamAgent, 'error'], [upstreamAgentPage, 'manual']])
  assert.equal(getUpstreamVersionChecks().agent.status, 'fresh')
  assert.notEqual(getUpstreamVersionChecks().agent.last_success_at, null)
})

test('slow API is hedged against the official page, with the stalled request canceled on success', async t => {
  const { getRemoteVersion, getUpstreamVersionChecks } = await import('../src/utils/version.js?slow-agent')
  let aborted = false
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url === upstreamWorkers) return Response.json({ workers: '2.8.8 Beta3' })
    if (url === upstreamAgent) return new Promise((_, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(new Error('cancelled')) }, { once: true })
    })
    assert.equal(url, upstreamAgentPage)
    return new Response(null, { status: 302, headers: { Location: '/huilang-me/cfsm-agent/releases/tag/v1.1.5' } })
  })
  const answer = getRemoteVersion()
  t.mock.timers.tick(750)
  assert.deepEqual(await answer, { workers: '2.8.8 Beta3', agent: 'v1.1.5' })
  assert.equal(getUpstreamVersionChecks().agent.status, 'fresh')
  assert.equal(aborted, true)
})

test('invalid upstream data never becomes a confirmed release, and the aggregate budget covers stalled bodies', async t => {
  const failures = [
    Response.redirect('https://example.com/huilang-me/cfsm-agent/releases/tag/v9.0.0'),
    Response.redirect('https://github.com/huilang-me/another-repo/releases/tag/v9.0.0'),
    Response.redirect('https://github.com/huilang-me/cfsm-agent/releases/tag/v1.1.6-beta.1'),
    new Response('Page says v9.0.0, but it is not a latest-release redirect')
  ]
  let fallback
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === upstreamWorkers) return Response.json({ workers: '2.8.8 Beta3', agent: '9.9.9' })
    if (url === upstreamAgent) return Response.json({ tag_name: 'v9.0.0' })
    return fallback
  })
  for (const [index, response] of failures.entries()) {
    fallback = response
    const { getRemoteVersion, getUpstreamVersionChecks } = await import(`../src/utils/version.js?bad-redirect-${index}`)
    assert.deepEqual(await getRemoteVersion(), { workers: '2.8.8 Beta3', agent: '' })
    assert.equal(getUpstreamVersionChecks().agent.status, 'unavailable')
  }

  const { getRemoteVersion, getUpstreamVersionChecks } = await import('../src/utils/version.js?full-budget')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', async url => url === upstreamWorkers
    ? Response.json({ workers: '2.8.8 Beta3' })
    : url === upstreamAgent
      ? new Response(new ReadableStream({ start() {} }), { status: 200 })
      : new Promise(() => {}))
  const answer = getRemoteVersion()
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(6000)
  assert.deepEqual(await answer, { workers: '2.8.8 Beta3', agent: '' })
  assert.equal(getUpstreamVersionChecks().agent.status, 'unavailable')
})
