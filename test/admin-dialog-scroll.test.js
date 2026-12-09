import assert from 'node:assert/strict'
import test from 'node:test'
import { observeAdminDialogs } from '../src/frontend/views/admin/adminDialogScroll.js'

test('dialog lock reserves a classic gutter, follows nested dialogs, and restores focus/scroll', () => {
  const classes = new Set(), styles = new Map()
  const root = {
    clientWidth: 785,
    classList: { add: value => classes.add(value), remove: value => classes.delete(value) },
    style: { setProperty: (key, value) => styles.set(key, value), removeProperty: key => styles.delete(key) }
  }
  let legacy = [], native = [], disconnected = false, notify, scans = 0
  const window = {
    innerWidth: 800,
    MutationObserver: class {
      constructor(callback) { notify = callback }
      observe() {}
      disconnect() { disconnected = true }
    }
  }
  const doc = { documentElement: root, defaultView: window, body: {} }
  const focusable = (tag = '') => ({
    isConnected: true,
    matches: selector => selector === tag || selector === '.modal-overlay, dialog',
    contains(el) { return el === this },
    setAttribute(name, value) { this[name] = value },
    focus() { doc.activeElement = this }
  })
  const launch = focusable()
  launch.focus()
  const first = focusable()
  const top = focusable('dialog')
  const closeObserver = observeAdminDialogs({
    ownerDocument: doc,
    querySelectorAll(selector) { scans++; return selector === 'dialog[open]' ? native : legacy }
  })
  const changed = target => notify([{ type: 'attributes', target }])
  const startingScans = scans
  changed({ matches: () => false })
  assert.equal(scans, startingScans)
  assert.equal(classes.size, 0)

  legacy = [first]; changed(first)
  assert.equal(styles.get('--nz-admin-dialog-scrollbar-gap'), '15px')
  assert.ok(classes.has('nz-admin-dialog-open'))
  assert.equal(first.tabindex, '-1')
  assert.equal(doc.activeElement, first)
  root.clientWidth = 800
  top.focus()
  native = [top]; changed(top)
  assert.equal(styles.get('--nz-admin-dialog-scrollbar-gap'), '15px')
  assert.equal(doc.activeElement, top)
  native = []; changed(top)
  assert.ok(classes.has('nz-admin-dialog-open'))
  assert.equal(doc.activeElement, first)
  legacy = []; changed(first)
  assert.equal(doc.activeElement, launch)
  assert.equal(classes.size, 0)
  assert.equal(styles.size, 0)

  legacy = [first]; changed(first)
  closeObserver()
  assert.equal(classes.size, 0)
  assert.equal(styles.size, 0)
  assert.ok(disconnected)
})
