import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { assignedMonitorNodeIds, currentTaskResult, defaultTaskForm, latencyKinds, formKinds, monitorLabels, monitorResultState, monitorTaskPayload, monitorDropSlot, moveMonitorTask, taskFormFrom } from '../src/frontend/views/admin/monitoring.js'

import { monitorAvailability, monitorHistoryPaths, monitorSort, prepareMonitorHistory } from '../src/frontend/utils/monitoringPresentation.js'

const node1 = '11111111-1111-4111-a111-111111111111'
const node2 = '22222222-2222-4222-a222-222222222222'
const taskId = '33333333-3333-4333-a333-333333333333'
const form = { ...defaultTaskForm(), name: ' health ', target: ' example.com ', node_ids: [node1] }
const source = (name) => readFileSync(new URL('../src/frontend/views/admin/' + name, import.meta.url), 'utf8')

test('task save uses selected IDs, minimum timing defaults, and revisions only for updates', () => {
  assert.deepEqual(monitorTaskPayload({ ...form, node_ids: [node1, node1, node2] }), {
    action: 'monitorSave',
    task: {
      name: 'health', kind: 'icmp', target: 'example.com',
      interval_seconds: 60, timeout_seconds: 5, enabled: true, node_mode: 'selected',
      sort_order: 0, node_ids: [node1, node2]
    }
  })
  const task = { ...form, id: taskId, revision: 3, enabled: false }
  const draft = taskFormFrom(task)
  draft.node_ids.push(node2)
  assert.deepEqual(task.node_ids, [node1], 'editing the draft does not mutate the active row')
  const edited = monitorTaskPayload(draft).task
  assert.equal(edited.id, taskId)
  assert.equal(edited.revision, 3)
  assert.equal(edited.enabled, false)
  assert.deepEqual(edited.node_ids, [node1, node2])
})

test('target examples and local bounds match safe task form syntax', () => {
  assert.ok(monitorTaskPayload({ ...form, kind: 'tcp', target: 'example.com:443' }))
  assert.ok(monitorTaskPayload({ ...form, kind: 'tcp', target: '[2606:4700::1111]:53' }))
  assert.ok(monitorTaskPayload({ ...form, kind: 'icmp', target: 'example.com' }))
  assert.ok(monitorTaskPayload({ ...form, kind: 'icmp', target: '2606:4700::1111' }))
  for (const change of [
    { kind: 'http', target: 'https://example.com/' }, { target: 'https://alice:secret@example.com' },
    { target: 'https://example.com/?secret=test' }, { target: 'https://example.com/#fragment' },
    { kind: 'tcp', target: 'example.com:65536' }, { kind: 'tcp', target: 'example.com' },
    { kind: 'icmp', target: 'example.com:443' }, { kind: 'scan' },
    { interval_seconds: 0 }, { interval_seconds: -1 }, { interval_seconds: 0.5 }, { interval_seconds: 2147483648 }, { timeout_seconds: 0 },
    { timeout_seconds: 11 }, { node_ids: [] }, { node_ids: Array.from({ length: 65 }, (_v, i) => String(i)) }
  ]) assert.equal(monitorTaskPayload({ ...form, ...change }), null, JSON.stringify(change))
})

test('checks can use 30 seconds, 1 second or several days with an independent timeout', () => {
  for (const interval_seconds of [1, 30, 60, 86401, 259200]) {
    const payload = monitorTaskPayload({ ...form, interval_seconds, timeout_seconds: 5 })
    assert.equal(payload.task.interval_seconds, interval_seconds)
    assert.equal(payload.task.timeout_seconds, 5)
  }
  const panel = source('components/MonitoringPanel.vue')
  assert.match(panel, /v-model.number="form.interval_seconds"[^>]*min="1"[^>]*step="1"/)
  assert.doesNotMatch(panel, /v-model.number="form.interval_seconds"[^>]*max=/)
  assert.match(panel, /background: light-dark\(#fff, #181818\)/)
})

test('places new monitoring navigation and calls at the admin API, not legacy routes', () => {
  assert.equal(monitorLabels('zh').title, '监控')
  assert.equal(monitorLabels('zh-TW').title, '監控')
  assert.equal(monitorLabels('es').title, 'Monitoring')
  const admin = source('index.vue')
  const panel = source('components/MonitoringPanel.vue')
  assert.match(admin, /activeTab = 'monitoring'/)
  assert.match(admin, /<MonitoringPanel[\s\S]+?:request="adminApiForSite"/)
  assert.match(panel, /action: 'monitorList'/)
  assert.match(panel, /action: 'monitorRemove', id: task\.id, revision: task\.revision/)
  assert.match(panel, /labels\[selectedRow\.state\]/)
  assert.match(panel, /setInterval\(\(\) => \{ localTime\.value = Date\.now\(\) \}, 60_000\)/)
  assert.doesNotMatch(panel, /monitorLegacySave|custom_ct|ping_mode/)
})

test('old probe fields are no longer editable but established serializers remain intact', () => {
  for (const name of ['SettingsPanel', 'EditServerModal', 'BatchEditServersModal']) {
    const content = source('components/' + name + '.vue')
    assert.doesNotMatch(content, /v-model(?:\.trim)?="[^"]*(?:custom_ct|ping_mode|node_1)/)
    assert.doesNotMatch(content, /trans\.pingNodes/)
  }
  const admin = source('index.vue')
  assert.match(admin, /custom_ct:\s*server\.custom_ct\s*\?\?\s*''/)
  assert.match(admin, /ping_mode:\s*server\.ping_mode\s*===\s*'icmp'/)
  assert.match(admin, /value === 0 \|\| value === '0'/)
  assert.match(admin, /custom_ct_name:\s*settingsData\.custom_ct_name\s*\|\|/)
  const cardSave = admin.match(/const saveSettingsCard =[\s\S]*?\nconst /)?.[0] || ''
  assert.match(cardSave, /action:\s*'save_settings'/)
  assert.doesNotMatch(cardSave, /\b(?:custom_ct(?:_name)?|node_1|ping_mode)\s*:/)
  assert.match(admin, /custom_ct:\s*pingNodeValidation\.values\.custom_ct/)
})

test('distinguishes pending, paused, fresh, failed and stale without another network poll', () => {
  const now = 1800000000000
  const task = { revision: 8, enabled: true, interval_seconds: 60 }
  const report = { checked_at: now - 1000, revision: 8, ok: true }
  assert.equal(monitorResultState(task, null, now), 'pending')
  assert.equal(monitorResultState({ ...task, enabled: false }, report, now), 'disabled')
  assert.equal(currentTaskResult(task, { ...report, revision: 7 }), null)
  assert.equal(monitorResultState(task, { ...report, revision: 7 }, now), 'pending')
  assert.equal(monitorResultState(task, report, now), 'success')
  assert.equal(monitorResultState(task, { ...report, ok: false }, now), 'failure')
  assert.equal(monitorResultState(task, report, now + 179000), 'stale')
  assert.equal(monitorResultState({ ...task, interval_seconds: 300 }, report, now + 179000), 'success')
  assert.equal(monitorResultState({ ...task, interval_seconds: 300 }, report, now + 599000), 'stale')
})

test('all and exclude modes assign present and future nodes without making the task public', () => {
  const node3 = '55555555-5555-4555-a555-555555555555'
  const nodes = [{ id: node1 }, { id: node2 }, { id: node3 }]
  const all = monitorTaskPayload({ ...form, node_mode: 'all' }).task
  assert.deepEqual(all.node_ids, [])
  assert.equal(Object.hasOwn(all, 'is_public'), false)
  assert.deepEqual(assignedMonitorNodeIds(all, nodes), [node1, node2, node3])
  const exclude = monitorTaskPayload({ ...form, node_mode: 'exclude', is_public: true, sort_order: -12 }).task
  assert.deepEqual(exclude.node_ids, [node1])
  assert.equal(Object.hasOwn(exclude, 'is_public'), false)
  assert.equal(exclude.sort_order, -12)
  assert.deepEqual(assignedMonitorNodeIds(exclude, nodes), [node2, node3])
  assert.ok(monitorTaskPayload({ ...form, node_mode: 'exclude', node_ids: [] }))
  assert.equal(monitorTaskPayload({ ...form, sort_order: 1.2 }), null)
  assert.deepEqual(monitorSort([{ id: 'later', sort_order: 2 }, { id: 'earlier', sort_order: -12 }]).map(x => x.id), ['earlier', 'later'])
})

test('availability is based on observed samples and the network graph leaves holes in the data', () => {
  assert.equal(monitorAvailability({ percent: null, total_count: 0 }, 'en'), null)
  assert.equal(monitorAvailability({ percent: 0, total_count: 4 }, 'en'), '0%')
  assert.equal(monitorAvailability({ percent: 98.875, total_count: 800 }, 'en'), '98.88%')
  const t = 1800000000000
  const record = (offset, ok, total, latency) => ({ bucket_start: t + offset, ok_count: ok, total_count: total, avg_latency_ms: latency })
  const history = prepareMonitorHistory({ bucket_seconds: 60, points: [
    record(0, 1, 1, 18), record(60000, 0, 0, null), record(120000, 0, 1, null),
    record(180000, 1, 1, 33), record(240000, 1, 2, 25)
  ] })
  assert.equal(history.total, 5)
  assert.equal(history.ok, 3)
  assert.deepEqual(monitorHistoryPaths(history.points, history.bucket, p => p.latency, t + 240000, 300000, 100).map(path => path.length), [1, 2])
  assert.deepEqual(monitorHistoryPaths(history.points, history.bucket, p => 100 * (1 - p.ok / p.total), t + 240000, 300000, 100).map(path => path.length), [1, 3])
})

test('the admin history route always identifies a node and is available only when the row is expanded', () => {
  const adminPanel = source('components/MonitoringPanel.vue')
  assert.match(adminPanel, /action: 'monitorHistory'/)
  assert.match(adminPanel, /node_id: historyNodeId\.value/)
  assert.match(adminPanel, /:aria-expanded="expandedId === task.id"/)
  assert.match(adminPanel, /v-if="expandedId === task.id"/)
  assert.match(adminPanel, /editor\.value\?\.showModal\(\)/)
  assert.doesNotMatch(adminPanel, /is_public|cert_expiry|notify_down|availability_30d/)
  const chart = readFileSync(new URL('../src/frontend/components/MonitorHistory.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(chart, /failureRate|availability_30d/)
})

test('the check picker offers Ping, TCPing and NextTrace and omits retired fields', () => {
  assert.deepEqual(formKinds, { icmp: 'ICMP Ping', tcp: 'TCPing', nexttrace: 'NextTrace (MTR)' })
  assert.equal(latencyKinds.nexttrace_tcp, 'NextTrace TCP')
  assert.equal(defaultTaskForm().kind, 'icmp')
  const payload = monitorTaskPayload({
    ...form, kind: 'tcp', target: 'example.com:443', is_public: true,
    cert_expiry_days: 10, notify_down: true, notify_recovery: true
  })
  assert.equal(payload.task.kind, 'tcp')
  for (const key of ['is_public', 'cert_expiry_days', 'notify_down', 'notify_recovery']) {
    assert.ok(!Object.hasOwn(payload.task, key))
  }
})

test('monitoring owns a single aligned page header, with visual-only loading and a compact empty state', () => {
  const panel = source('components/MonitoringPanel.vue')
  const history = readFileSync(new URL('../src/frontend/components/MonitorHistory.vue', import.meta.url), 'utf8')
  const spinner = readFileSync(new URL('../src/frontend/components/MonitorSpinner.vue', import.meta.url), 'utf8')
  assert.match(panel, /<header class="nz-page-head monitoring-page-head">\s*<h1>\{\{ labels.title \}\}<\/h1>[\s\S]*class="monitoring-actions"/)
  assert.doesNotMatch(panel, /labels\.latencyIntro/)
  assert.match(panel, /<MonitorSpinner :label="labels.loading" \/>/)
  assert.match(history, /<MonitorSpinner :label="labels.loading" \/>/)
  assert.match(spinner, /role="status" :aria-label="label"/)
  assert.doesNotMatch(spinner, /\{\{\s*label/)
  assert.match(spinner, /prefers-reduced-motion: reduce/)
  assert.equal(monitorLabels('zh').empty, '空')
  assert.equal(monitorLabels('zh-TW').empty, '空')
  assert.match(panel, /\.monitoring-editor input\[type='checkbox'\] \{ accent-color: var\(--nz-primary\)/)
})

test('moving a task preserves the relative order of all remaining entries', () => {
  const tasks = ['a','b','c','d'].map(id => ({ id }))
  assert.deepEqual(moveMonitorTask(tasks, 'a', 'c').map(task => task.id), ['b','c','a','d'])
  assert.deepEqual(moveMonitorTask(tasks, 'd', 'b').map(task => task.id), ['a','d','b','c'])
  assert.equal(moveMonitorTask(tasks, 'b', 'b'), tasks)
  assert.equal(moveMonitorTask(tasks, 'unknown', 'b'), tasks)
  assert.deepEqual(tasks.map(task => task.id), ['a','b','c','d'])
})

test('press-and-drag drop slots use the midpoints of rows that are not lifted', () => {
  const centers = [120, 190, 260]
  assert.deepEqual([80, 120, 180, 190, 230, 260, 300].map(y => monitorDropSlot(centers, y)), [0, 1, 1, 2, 2, 3, 3])
  assert.equal(monitorDropSlot([], 120), 0)

  // Once the physical gap moves below a row, the crossed row moves above the
  // pointer. It should not keep jumping back and forth across the same boundary.
  assert.equal(monitorDropSlot([120, 190, 260], 192), 2)
  assert.equal(monitorDropSlot([120, 138, 260], 192), 2)
})

test('NextTrace chooses TCP by default and round-trips the selected protocol', () => {
  assert.equal(monitorTaskPayload({ ...form, kind: 'nexttrace', timeout_seconds: 20 }).task.kind, 'nexttrace_tcp')
  for (const trace_protocol of ['icmp', 'tcp', 'udp']) {
    const payload = monitorTaskPayload({ ...form, kind: 'nexttrace', trace_protocol, timeout_seconds: 20 })
    const draft = taskFormFrom(payload.task)
    assert.equal(draft.kind, 'nexttrace')
    assert.equal(draft.trace_protocol, trace_protocol)
  }
  assert.equal(monitorTaskPayload({ ...form, kind: 'nexttrace', trace_protocol: 'other' }), null)
})
