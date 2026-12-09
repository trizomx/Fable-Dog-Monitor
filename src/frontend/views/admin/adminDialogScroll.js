// Legacy Vue overlays and native plugin dialogs share a single document lock
// so closing one dialog does not unlock the page behind another open dialog.
const DIALOGS = '.modal-overlay, dialog'
const LOCK_CLASS = 'nz-admin-dialog-open'
const GAP_PROPERTY = '--nz-admin-dialog-scrollbar-gap'

function affectsDialogs(change) {
  if (change.type === 'attributes') return change.target.matches(DIALOGS)
  return [...change.addedNodes, ...change.removedNodes].some(node =>
    node.nodeType === 1 && (node.matches(DIALOGS) || node.querySelector(DIALOGS))
  )
}

export function observeAdminDialogs(admin) {
  const document = admin.ownerDocument
  const window = document.defaultView
  const root = document.documentElement
  let active = null
  let restoreFocus = null

  function sync() {
    // Native modal dialogs are on the browser top layer, above CSS overlays.
    const native = admin.querySelectorAll('dialog[open]')
    const legacy = admin.querySelectorAll('.modal-overlay.active > .modal-dialog')
    const next = native[native.length - 1] || legacy[legacy.length - 1] || null
    if (next === active) return

    if (!active && next) {
      restoreFocus = document.activeElement
      const gap = Math.max(0, window.innerWidth - root.clientWidth)
      root.style.setProperty(GAP_PROPERTY, `${gap}px`)
      root.classList.add(LOCK_CLASS)
    }

    const previous = active
    active = next

    if (active) {
      // Native dialogs already perform autofocus. For CSS overlays, focus the
      // scrollable region so PageDown, End and touch/trackpad remain available.
      if (!active.matches('dialog') && !active.contains(document.activeElement)) {
        active.setAttribute('tabindex', '-1')
        active.focus({ preventScroll: true })
      }
      return
    }

    root.classList.remove(LOCK_CLASS)
    root.style.removeProperty(GAP_PROPERTY)
    if (restoreFocus?.isConnected && typeof restoreFocus.focus === 'function' &&
        !previous.contains(restoreFocus) &&
        (document.activeElement === document.body || previous.contains(document.activeElement))) {
      restoreFocus.focus({ preventScroll: true })
    }
    restoreFocus = null
  }

  const observer = new window.MutationObserver(changes => {
    if (changes.some(affectsDialogs)) sync()
  })
  observer.observe(admin, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'open'] })
  sync()
  return () => {
    observer.disconnect()
    root.classList.remove(LOCK_CLASS)
    root.style.removeProperty(GAP_PROPERTY)
  }
}
