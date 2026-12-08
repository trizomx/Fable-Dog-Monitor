import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAdminPalette } from '../src/frontend/utils/adminPaletteTransition.js'

function platform(t) {
  const classes = new Set(), frames = new Map(), transitions = []
  let id = 0
  const root = {
    dataset: { adminTheme: 'light' },
    classList: {
      add: (...xs) => xs.forEach(x => classes.add(x)),
      remove: (...xs) => xs.forEach(x => classes.delete(x))
    }
  }
  const flags = { motionReduced: false, loading: false }
  const doc = {
    documentElement: root, hidden: false, getElementById: () => flags.loading,
    startViewTransition(update) {
      let finish, ready, reject
      const v = {
        update, ready: new Promise((yes, no) => { ready = yes; reject = no }),
        finished: new Promise(yes => { finish = yes }),
        skipTransition() { v.skipped = true; reject(Error('skipped')) },
        complete() { update(); ready(); finish() }
      }
      transitions.push(v)
      return v
    }
  }
  for (const [name, value] of Object.entries({
    document: doc, window: { matchMedia: () => ({ matches: flags.motionReduced }) },
    requestAnimationFrame(cb) { const key = ++id; frames.set(key, cb); return key },
    cancelAnimationFrame(key) { frames.delete(key) }
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name])
  }
  const choose = (palette, animate = true) => applyAdminPalette(palette, () => { root.dataset.adminTheme = palette }, animate)
  const paint = () => { const queued = [...frames.values()]; frames.clear(); queued.forEach(fn => fn()) }
  return { choose, root, classes, flags, doc, transitions, paint }
}

test('an already painted admin page crossfades once; hover transitions resume after painting', async t => {
  const { choose, root, classes, transitions, paint } = platform(t)
  choose('dark'); choose('dark')
  assert.equal(transitions.length, 1)
  assert.equal(root.dataset.adminTheme, 'light')
  assert.ok(classes.has('admin-theme-fade'))
  transitions[0].complete()
  assert.equal(root.dataset.adminTheme, 'dark')
  assert.ok(classes.has('admin-theme-live'))
  await Promise.resolve()
  assert.ok(!classes.has('admin-theme-fade') && !classes.has('admin-theme-live'))
  paint(); assert.ok(classes.has('admin-palette-change'))
  paint(); assert.ok(!classes.size)
  choose('dark'); assert.equal(transitions.length, 1)
})

test('skipped callbacks and late completion cannot clobber a newer choice', async t => {
  const { choose, root, classes, transitions, paint } = platform(t)
  choose('dark'); choose('light'); choose('dark')
  assert.equal(transitions.length, 2)
  assert.ok(transitions[0].skipped)
  transitions[0].complete()
  await Promise.resolve()
  assert.equal(root.dataset.adminTheme, 'light')
  assert.ok(classes.has('admin-theme-fade'))
  transitions[1].complete()
  await Promise.resolve()
  assert.equal(root.dataset.adminTheme, 'dark')
  paint(); paint(); assert.ok(!classes.size)
})

test('initial load, boot cover, hidden tab, reduced motion and missing API apply instantly', t => {
  const { choose, root, classes, flags, doc, transitions, paint } = platform(t)
  choose('dark', false); assert.equal(root.dataset.adminTheme, 'dark')
  flags.loading = true; choose('light'); assert.equal(root.dataset.adminTheme, 'light')
  flags.loading = false; doc.hidden = true; choose('dark'); assert.equal(root.dataset.adminTheme, 'dark')
  doc.hidden = false; flags.motionReduced = true; choose('light'); assert.equal(root.dataset.adminTheme, 'light')
  flags.motionReduced = false; delete doc.startViewTransition; choose('dark'); assert.equal(root.dataset.adminTheme, 'dark')
  assert.equal(transitions.length, 0)
  paint(); paint(); assert.ok(!classes.size)
})

test('a browser unable to start a snapshot never prevents changing the palette', t => {
  const { choose, root, classes, doc, paint } = platform(t)
  doc.startViewTransition = () => { throw Error('snapshot unavailable') }
  choose('dark')
  assert.equal(root.dataset.adminTheme, 'dark')
  paint(); paint(); assert.ok(!classes.size)
})
