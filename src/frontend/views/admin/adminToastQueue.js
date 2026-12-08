export const ADMIN_TOAST_VISIBLE_COUNT = 3

const durations = { info: 5000, success: 5000, warning: 6000, error: 8000 }

export function createAdminToastQueue({
  onChange,
  now = () => performance.now(),
  scheduleTimeout = (callback, delay) => setTimeout(callback, delay),
  cancelTimeout = (id) => clearTimeout(id)
}) {
  let sequence = 0
  let paused = false
  let disposed = false
  const entries = []

  const publish = () => onChange(entries.map((entry) => entry.toast))

  const stop = (entry) => {
    if (entry.timer === null) return
    cancelTimeout(entry.timer)
    entry.remaining = Math.max(0, entry.deadline - now())
    entry.timer = null
  }

  const syncTimers = () => {
    const firstVisible = Math.max(0, entries.length - ADMIN_TOAST_VISIBLE_COUNT)
    entries.forEach((entry, index) => {
      if (paused || index < firstVisible) {
        stop(entry)
      } else if (entry.timer === null) {
        entry.deadline = now() + entry.remaining
        entry.timer = scheduleTimeout(() => {
          entry.timer = null
          dismiss(entry.toast.id)
        }, entry.remaining)
      }
    })
  }

  function dismiss(id) {
    const index = entries.findIndex((entry) => entry.toast.id === id)
    if (index === -1) return
    stop(entries[index])
    entries.splice(index, 1)
    syncTimers()
    publish()
  }

  const clear = () => {
    entries.forEach(stop)
    entries.length = 0
    paused = false
    publish()
  }

  return {
    push({ type = 'info', message } = {}) {
      if (disposed || typeof message !== 'string' || !message.trim()) return
      const normalizedType = Object.hasOwn(durations, type) ? type : 'info'
      const toast = { id: ++sequence, type: normalizedType, message }
      entries.push({ toast, remaining: durations[normalizedType], deadline: 0, timer: null })
      syncTimers()
      publish()
      return toast.id
    },
    dismiss,
    clear,
    setPaused(value) {
      if (paused === value) return
      paused = value
      syncTimers()
    },
    dispose() {
      disposed = true
      clear()
    }
  }
}
