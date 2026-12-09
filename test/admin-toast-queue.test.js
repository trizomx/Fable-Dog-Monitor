import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getAdminToastLayout } from '../src/frontend/views/admin/adminToastLayout.js'
import { createAdminToastQueue } from '../src/frontend/views/admin/adminToastQueue.js'

const createHarness = () => {
  let time = 0
  let nextTimer = 0
  let toasts = []
  const timers = new Map()
  const queue = createAdminToastQueue({
    onChange: update => { toasts = update },
    now: () => time,
    scheduleTimeout: (callback, delay) => {
      const id = nextTimer++
      timers.set(id, { callback, end: time + delay })
      return id
    },
    cancelTimeout: id => { timers.delete(id) }
  })
  const advance = (delta) => {
    const target = time + delta
    for (;;) {
      const pending = [...timers].filter(([, timer]) => timer.end <= target)
        .sort((left, right) => left[1].end - right[1].end)[0]
      if (!pending) break
      const [id, { callback, end }] = pending
      time = end
      timers.delete(id)
      callback()
    }
    time = target
  }
  return { queue, advance, get toasts() { return toasts }, timers }
}

test('pausing the expanded stack preserves the remaining time of every toast', () => {
  const { queue, advance, timers } = createHarness()
  queue.push({ type: 'success', message: 'saved' })
  advance(4200)
  queue.setPaused(true)
  assert.equal(timers.size, 0)
  queue.push({ type: 'error', message: 'attempt two failed' })
  advance(20000)
  // When the pointer/focus leaves, the oldest has 800ms left, not 5 seconds.
  queue.setPaused(false)
  advance(799)
  assert.equal(timers.size, 2)
  advance(1)
  assert.equal(timers.size, 1)
  advance(7199)
  assert.equal(timers.size, 1)
  advance(1)
  assert.equal(timers.size, 0)
})

test('only visible notices spend time, and dismissing one immediately makes room', () => {
  const fixture = createHarness()
  const { queue, advance, timers } = fixture
  const hidden = queue.push({ type: 'warning', message: 'queued initially' })
  advance(2000)
  for (const message of ['second', 'third', 'fourth']) queue.push({ message })
  assert.equal(timers.size, 3)
  queue.setPaused(true)
  advance(100000)
  assert.equal(fixture.toasts.length, 4)
  const newest = fixture.toasts.at(-1).id
  queue.dismiss(newest)
  assert.equal(fixture.toasts.length, 3)
  assert.equal(timers.size, 0)
  queue.setPaused(false)
  advance(3999)
  assert.equal(fixture.toasts[0].id, hidden)
  advance(1)
  assert.ok(!fixture.toasts.some(({ id }) => id === hidden))
})

test('empty notices are ignored, and clearing and disposing cancel all timers', () => {
  const fixture = createHarness()
  const { queue, advance, timers } = fixture
  queue.push({ type: 'success', message: ' ' })
  queue.push({ type: 'other', message: 'unclassified' })
  assert.equal(fixture.toasts[0].type, 'info')
  queue.setPaused(true)
  queue.clear()
  assert.equal(fixture.toasts.length, 0)
  assert.equal(timers.size, 0)
  queue.push({ message: 'last' })
  assert.equal(timers.size, 1)
  queue.dispose()
  queue.push({ message: 'late asynchronous response' })
  advance(10000)
  assert.equal(fixture.toasts.length, 0)
  assert.equal(timers.size, 0)
})

test('expanded offsets add the preceding natural heights and the 8px spacing', () => {
  const toasts = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]
  const heights = new Map([[1, 170], [2, 65], [3, 108], [4, 65]])
  const { cards, extent } = getAdminToastLayout(toasts, heights, true)
  assert.deepEqual(cards.map(({ toast, height, scale, offset, hidden }) =>
    [toast.id, height, scale, offset, hidden]), [
    [4, 65, 1, 0, false], [3, 108, 1, 73, false], [2, 65, 1, 189, false], [1, 170, 1, 262, false]
  ])
  assert.equal(extent, 432)
})

test('all cards share the same bottom anchor while only three surfaces peek', () => {
  const toasts = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]
  const heights = new Map([[1, 140], [2, 120], [3, 58], [4, 70]])
  const { cards, extent } = getAdminToastLayout(toasts, heights, false)
  assert.deepEqual(cards.map(({ height, offset, scale, hidden }) =>
    [height, offset, scale, hidden]), [
    [70, 0, 1, false], [70, 9, 0.96, false], [70, 18, .92, false], [70, 18, .92, true]
  ])
  assert.equal(extent, 83)
})

test('an unmeasured notification does not collapse the track or adjacent offsets', () => {
  const toasts = [{ id: 1 }, { id: 2 }]
  const { cards, extent } = getAdminToastLayout(toasts, new Map([[1, 80]]), true)
  assert.equal(cards[0].height, undefined)
  assert.equal(cards[1].offset, 74)
  assert.equal(extent, 154)
})
