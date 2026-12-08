import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { CURRENT_VERSION } from '../src/utils/config.js'

const manifest = JSON.parse(await readFile(new URL('../version.json', import.meta.url), 'utf8'))
const upstreamWorkers = 'https://raw.githubusercontent.com/huilang-me/CF-Server-Monitor/refs/heads/main/version.json'
const upstreamAgent = 'https://api.github.com/repos/huilang-me/cfsm-agent/releases/latest'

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
    return Response.json({ tag_name: 'test-agent-tag' })
  })
  assert.deepEqual(await getRemoteVersion(), { workers: CURRENT_VERSION, agent: 'test-agent-tag' })
  nextVersion = '99.0.0 Beta4'
  assert.equal((await getRemoteVersion()).workers, CURRENT_VERSION)
  assert.equal(checks, 1)
  now += 10 * 60 * 1000 + 1
  assert.equal((await getRemoteVersion()).workers, nextVersion)
  assert.equal(checks, 2)
})

test('a cold failure does not turn into a falsely confirmed up-to-date version', async (t) => {
  const { getRemoteVersion } = await import('../src/utils/version.js?failure-test')
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  assert.equal(await getRemoteVersion(), null)
})
