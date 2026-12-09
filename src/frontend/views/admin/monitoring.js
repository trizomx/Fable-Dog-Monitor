import { validMonitorInterval, LEGACY_MONITOR_MIN_INTERVAL_SECONDS, LEGACY_MONITOR_MAX_INTERVAL_SECONDS } from '../../../shared/monitorTiming.js'
export { kinds, monitorLabels, monitorCheckedMillis, monitorResultState, currentTaskResult } from '../../utils/monitoringPresentation.js'

export const latencyKinds = Object.freeze({ icmp: 'ICMP Ping', tcp: 'TCPing', nexttrace_tcp: 'NextTrace TCP', nexttrace_icmp: 'NextTrace ICMP', nexttrace_udp: 'NextTrace UDP' })
export const formKinds = Object.freeze({ icmp: latencyKinds.icmp, tcp: latencyKinds.tcp, nexttrace: 'NextTrace (MTR)' })
export const traceProtocols = ['tcp', 'icmp', 'udp']
export const monitorTimeoutMax = kind => kind === 'nexttrace' ? 45 : 10

export const monitorLimits = Object.freeze({ maxTimeout: 10, maxNodes: 64, maxSortOrder: 1000000 })
export const defaultTaskForm = () => ({
  name: '', kind: 'icmp', trace_protocol: 'tcp', target: '', interval_seconds: 60, timeout_seconds: 5, enabled: true, node_mode: 'selected', node_ids: [], sort_order: 0
})
export const taskFormFrom = (task) => ({
  ...defaultTaskForm(),
  id: task.id,
  revision: task.revision,
  name: task.name,
  kind: task.kind.startsWith('nexttrace_') ? 'nexttrace' : task.kind,
  trace_protocol: task.kind.startsWith('nexttrace_') ? task.kind.slice(10) : 'tcp',
  target: task.target,
  interval_seconds: task.interval_seconds,
  timeout_seconds: task.timeout_seconds,
  enabled: task.enabled === true || task.enabled === 1,
  node_mode: nodeModes.includes(task.node_mode) ? task.node_mode : 'selected',
  node_ids: [...(task.node_ids || [])].map(String),
  sort_order: Number(task.sort_order) || 0
})

export const requiresFlexibleIntervals = (value) => validMonitorInterval(Number(value)) &&
  (Number(value) < LEGACY_MONITOR_MIN_INTERVAL_SECONDS || Number(value) > LEGACY_MONITOR_MAX_INTERVAL_SECONDS)

export const nodeModes = ['selected', 'all', 'exclude']

export function assignedMonitorNodeIds(task, nodes) {
  const chosen = [...new Set((task.node_ids || []).map(String))]
  if (task.node_mode === 'all') return nodes.map(node => String(node.id))
  if (task.node_mode === 'exclude') {
    const excluded = new Set(chosen)
    return nodes.map(node => String(node.id)).filter(id => !excluded.has(id))
  }
  return chosen
}

const validTarget = (kind, target) => {
  if (!target || target.length > 512 || /[\s\\]/.test(target)) return false
  if (kind === 'nexttrace_tcp' || kind === 'nexttrace_udp') {
    return validTarget('tcp', target) || validTarget('icmp', target)
  }
  if (kind === 'nexttrace_icmp') return validTarget('icmp', target)
  if (kind === 'tcp') {
    const match = target.match(/^(?:\[[^\]]+\]|[^:\[\]]+):([0-9]{1,5})$/)
    return Boolean(match && Number(match[1]) >= 1 && Number(match[1]) <= 65535 && !/[/?#@]/.test(target))
  }
  return kind === 'icmp' && !/[/?#@]/.test(target) &&
    (target.includes(':') ? Boolean((target.match(/:/g) || []).length > 1 && /^[\[\]a-fA-F0-9:.]+$/.test(target)) : true)
}

export function monitorTaskPayload(form) {
  const task = {
    name: String(form.name ?? '').trim(),
    kind: form.kind === 'nexttrace' && traceProtocols.includes(form.trace_protocol) ? 'nexttrace_' + form.trace_protocol : form.kind,
    target: String(form.target ?? '').trim(),
    interval_seconds: Number(form.interval_seconds),
    timeout_seconds: Number(form.timeout_seconds),
    enabled: Boolean(form.enabled),
    node_mode: nodeModes.includes(form.node_mode) ? form.node_mode : 'selected',
    sort_order: Number(form.sort_order),
    node_ids: [...new Set((form.node_ids || []).map(String).filter(Boolean))]
  }
  if (task.node_mode === 'all') task.node_ids = []
  if (!task.name || task.name.length > 80 || !validTarget(task.kind, task.target) ||
      (task.node_mode === 'selected' && task.node_ids.length === 0) || task.node_ids.length > monitorLimits.maxNodes ||
      !Number.isInteger(task.sort_order) || Math.abs(task.sort_order) > monitorLimits.maxSortOrder ||
      !validMonitorInterval(task.interval_seconds) ||
      !Number.isInteger(task.timeout_seconds) || task.timeout_seconds < 1 ||
      task.timeout_seconds > monitorTimeoutMax(form.kind)) return null
  if (form.id) {
    task.id = form.id
    task.revision = form.revision
  }
  return { action: 'monitorSave', task }
}


export function moveMonitorTask(tasks, fromId, toId) {
  const from = tasks.findIndex(task => task.id === fromId)
  const to = tasks.findIndex(task => task.id === toId)
  if (from < 0 || to < 0 || from === to) return tasks
  const reordered = [...tasks]
  const [moved] = reordered.splice(from, 1)
  reordered.splice(to, 0, moved)
  return reordered
}


export function monitorDropSlot(midpoints, pointerY) {
  // Each boundary is the midpoint of a non-dragged row. Crossing it
  // opens a real gap on the other side without moving the captured row.
  const next = midpoints.findIndex(center => pointerY < center)
  return next < 0 ? midpoints.length : next
}
