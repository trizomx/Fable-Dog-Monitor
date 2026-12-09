<template>
  <section class="monitoring-panel" :aria-label="labels.tasks">
    <header class="nz-page-head monitoring-page-head">
      <h1>{{ labels.title }}</h1>
      <div class="monitoring-actions">
        <button type="button" class="btn" :disabled="loading || mutating || !!drag" @click="loadTasks">{{ trans.refresh }}</button>
        <button type="button" class="btn btn-primary" :disabled="mutating || !!drag || !nodeOptions.length"
          :title="nodeOptions.length ? undefined : labels.noNodes" aria-haspopup="dialog" @click="startEdit()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{{ labels.create }}
        </button>
      </div>
      <p v-if="apiBase" class="monitoring-page-site">{{ apiBase }}</p>
    </header>
    <p v-if="error" class="text-red" role="alert">{{ error }}</p>
    <div v-if="loading && !tasks.length" class="monitoring-placeholder">
      <MonitorSpinner :label="labels.loading" />
    </div>
    <div v-else-if="!loading && !error && !tasks.length" class="monitoring-placeholder monitoring-empty">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="m4 8 3-5h10l3 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 12h5l1.5 2h3l1.5-2h5"
          stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span>{{ labels.empty }}</span>
    </div>

    <p id="monitoring-reorder-hint" class="monitoring-sr-only">{{ labels.reorderHint }}</p>
    <ul v-if="tasks.length" ref="taskList" class="monitoring-list" :class="{ 'is-reordering': drag?.started, 'is-drop-outside': drag?.started && !drag.inside }">
      <template v-for="(task, index) in tasks" :key="task.id">
        <li v-if="slotBefore(index)" class="monitoring-drop-slot" :style="slotStyle" aria-hidden="true">
          <span>{{ labels.dropHere }}</span>
        </li>
        <li :data-monitor-task="task.id" :class="{ 'monitoring-sort-source': lifted(task.id) }">
          <div class="monitoring-row" :class="{ 'monitoring-row-lifted': lifted(task.id) }"
            :style="lifted(task.id) ? liftedStyle : undefined">
            <button type="button" class="monitoring-drag" data-monitor-drag
              :aria-label="labels.reorder.replace('{name}', task.name)" :title="labels.reorderHint"
              aria-describedby="monitoring-reorder-hint"
              :aria-disabled="!canReorder"
              @pointerdown="startDrag(task.id, $event)" @pointermove="moveDrag" @pointerup="endDrag"
              @pointercancel="cancelDrag" @lostpointercapture="cancelDrag"
              @contextmenu.prevent @dragstart.prevent @keydown="reorderFromKeyboard(task.id, $event)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            </button>
            <span class="monitoring-identity">
              <strong :title="task.name">{{ task.name }}</strong>
              <span class="monitoring-meta">
                <span>{{ latencyKinds[task.kind] }}</span>
                <span class="monitoring-target" :title="task.target">{{ task.target }}</span>
              </span>
            </span>
            <span class="monitoring-time">{{ task.interval_seconds }}s</span>
            <span class="monitoring-badge" :class="{ muted: !task.enabled }">
              {{ task.enabled ? labels.enabled : labels.disabled }}
            </span>
            <div class="monitoring-actions">
              <button type="button" class="btn monitoring-icon" :aria-label="trans.edit" :title="trans.edit"
                :disabled="mutating || !!drag" aria-haspopup="dialog" @click="startEdit(task)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M16 4l4 4M10 14l-1 4 4-1L21 9a2.8 2.8 0 0 0-4-4z" /></svg>
              </button>
              <button type="button" class="btn monitoring-icon monitoring-remove" :aria-label="trans.delete"
                :title="trans.delete" :disabled="mutating || !!drag" @click="remove(task)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v5m4-5v5M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
              </button>
              <button type="button" class="btn monitoring-icon monitoring-chevron"
                :aria-label="(expandedId === task.id ? labels.closeHistory : labels.history) + ': ' + task.name"
                :aria-expanded="expandedId === task.id" :aria-controls="expandedId === task.id ? 'node-history-' + task.id : undefined"
                @click="toggleHistory(task)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </button>
            </div>
          </div>

          <section v-if="expandedId === task.id" v-show="!lifted(task.id)" :id="'node-history-' + task.id"
            class="monitoring-details" :aria-label="labels.history">
            <div class="monitoring-detail-toolbar">
              <label class="monitoring-node">
                <span>{{ labels.node }}</span>
                <select v-model="historyNodeId" class="form-select" :aria-label="labels.node" :disabled="!expandedRows.length">
                  <option v-for="row in expandedRows" :key="row.id" :value="row.id">{{ row.name }}</option>
                </select>
              </label>
              <div v-if="selectedRow" class="monitoring-latest">
                <span :class="resultClasses[selectedRow.state]">{{ (selectedRow.state === 'failure' && labels[selectedRow.result?.code]) || labels[selectedRow.state] }}</span>
                <span v-if="selectedRow.result?.latency_ms != null"><b>{{ selectedRow.result.latency_ms }} ms</b></span>
                <span v-if="task.kind === 'icmp' && selectedRow.result?.packet_loss_pct != null">{{ labels.packetLoss }} <b>{{ selectedRow.result.packet_loss_pct }}%</b></span>
                <span v-else-if="task.kind.startsWith('nexttrace_')">{{ labels.destinationLoss }} <b>{{ selectedRow.state === 'success' && selectedRow.result?.packet_loss_pct != null ? selectedRow.result.packet_loss_pct + '%' : '—' }}</b></span>
                <span v-if="selectedRow.result?.checked_at">{{ labels.checked }} {{ checkedTime(selectedRow.result.checked_at) }}</span>
              </div>
            </div>
            <MonitorHistory v-if="historyNodeId" :key="task.id + ':' + task.revision + ':' + historyNodeId" :fetch-history="loadHistory" :kind="task.kind" />
            <p v-else class="text-secondary">{{ labels.noAssigned }}</p>
          </section>
        </li>
      </template>
      <li v-if="drag?.started && drag.slot === tasks.length - 1" class="monitoring-drop-slot"
        :style="slotStyle" aria-hidden="true"><span>{{ labels.dropHere }}</span></li>
    </ul>

    <dialog ref="editor" class="modal-dialog monitoring-editor" aria-labelledby="monitoring-editor-title"
      @cancel="cancelFromKeyboard" @close="clearEditor">
      <form v-if="form" @submit.prevent="save">
        <div class="modal-header">
          <h2 id="monitoring-editor-title" class="modal-title">{{ form.id ? labels.edit : labels.create }}</h2>
          <button type="button" class="modal-close" :aria-label="trans.close" :disabled="mutating" @click="cancelEdit">×</button>
        </div>
        <fieldset :disabled="mutating" class="monitoring-editor-fields">
          <div class="monitoring-form-grid">
            <label class="form-group">
              <span class="form-label">{{ labels.name }}</span>
              <input ref="nameField" v-model.trim="form.name" class="form-input" maxlength="80" required autofocus>
            </label>
            <label class="form-group">
              <span class="form-label">{{ labels.kind }}</span>
              <select v-model="form.kind" class="form-select" :aria-label="labels.kind" @change="form.timeout_seconds = form.kind === 'nexttrace' ? 20 : Math.min(form.timeout_seconds, 10)">
                <option v-for="(label, id) in formKinds" :key="id" :value="id">{{ label }}</option>
              </select>
            </label>
            <label v-if="form.kind === 'nexttrace'" class="form-group">
              <span class="form-label">{{ labels.traceProtocol }}</span>
              <select v-model="form.trace_protocol" class="form-select">
                <option v-for="protocol in traceProtocols" :key="protocol" :value="protocol">{{ protocol.toUpperCase() }}</option>
              </select>
              <small class="text-secondary">{{ labels.traceHelp }}</small>
            </label>
            <label class="form-group monitoring-form-target">
              <span class="form-label">{{ labels.target }}</span>
              <input v-model.trim="form.target" class="form-input" maxlength="512" :placeholder="targetExample" required>
            </label>
            <label class="form-group">
              <span class="form-label">{{ labels.interval }}</span>
              <input v-model.number="form.interval_seconds" class="form-input" type="number" min="1" step="1" required>
              <small v-if="requiresFlexibleIntervals(form.interval_seconds)" class="text-secondary">{{ labels.flexIntervalHelp }}</small>
            </label>
            <label class="form-group">
              <span class="form-label">{{ labels.timeout }}</span>
              <input v-model.number="form.timeout_seconds" class="form-input" type="number" min="1" :max="monitorTimeoutMax(form.kind)" step="1" required>
            </label>
            <label class="form-group monitoring-form-target">
              <span class="form-label">{{ labels.scope }}</span>
              <select :value="form.node_mode" class="form-select" :aria-label="labels.scope" @change="changeNodeMode">
                <option v-for="mode in nodeModes" :key="mode" :value="mode">{{ labels[mode] }}</option>
              </select>
              <small v-if="form.node_mode !== 'selected'" class="text-secondary">{{ form.node_mode === 'exclude' ? labels.excludeHelp : labels.allHelp }}</small>
            </label>
          </div>
          <fieldset v-if="form.node_mode !== 'all'" class="monitoring-node-picker">
            <legend>{{ form.node_mode === 'exclude' ? labels.excluded : labels.nodes }}</legend>
            <div class="monitoring-nodes">
              <label v-for="node in nodeOptions" :key="node.id">
                <input v-model="form.node_ids" type="checkbox" :value="node.id"
                  :disabled="form.node_ids.length >= monitorLimits.maxNodes && !form.node_ids.includes(node.id)">
                <span>{{ node.name }}<small v-if="node.group"> · {{ node.group }}</small></span>
              </label>
            </div>
          </fieldset>
          <label class="monitoring-enabled">
            <input v-model="form.enabled" type="checkbox">{{ labels.startEnabled }}
          </label>
        </fieldset>
        <p v-if="formError" class="text-red" role="alert">{{ formError }}</p>
        <div class="modal-footer monitoring-actions">
          <button type="button" class="btn" :disabled="mutating" @click="cancelEdit">{{ trans.cancel }}</button>
          <button type="submit" class="btn btn-primary" :disabled="mutating || !nodeOptions.length">{{ trans.save }}</button>
        </div>
      </form>
    </dialog>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import MonitorSpinner from '../../../components/MonitorSpinner.vue'
import MonitorHistory from '../../../components/MonitorHistory.vue'
import { currentLang } from '../../../utils/i18n.js'
import { currentTaskResult, defaultTaskForm, latencyKinds, formKinds, traceProtocols, monitorTimeoutMax, monitorCheckedMillis, monitorLabels, monitorLimits, monitorResultState, monitorTaskPayload, taskFormFrom, moveMonitorTask, monitorDropSlot, nodeModes, assignedMonitorNodeIds, requiresFlexibleIntervals } from '../monitoring.js'

const props = defineProps({
  trans: { type: Object, required: true },
  servers: { type: Array, required: true },
  request: { type: Function, required: true },
  apiBase: { type: String, default: '' }
})
const emit = defineEmits(['notify'])
const labels = computed(() => monitorLabels(currentLang.value))
const nodeOptions = computed(() => props.servers.map(node => ({
  id: String(node.id), name: node.name || String(node.id), group: node.server_group
})))
const nodeNames = computed(() => new Map(nodeOptions.value.map(node => [node.id, node.name])))
const editor = ref(null)
const form = ref(null)
const nameField = ref(null)
const formError = ref('')
const tasks = ref([])
const loading = ref(false)
const mutating = ref(false)
const error = ref('')
const localTime = ref(Date.now())
const expandedId = ref(null)
const historyNodeId = ref('')
const taskList = ref(null)
const drag = ref(null)
const canReorder = computed(() => !loading.value && !mutating.value && !form.value && tasks.value.length > 1)
const LONG_PRESS_MS = 260
const HOLD_TOLERANCE = 9
let pressTimer = null
let pointerFrame = null

const lifted = id => drag.value?.started && drag.value.from === id
const slotBefore = index => {
  const current = drag.value
  return current?.started && index !== current.origin && current.slot === index - Number(index > current.origin)
}
const slotStyle = computed(() => ({ height: drag.value?.height + 'px' }))
const liftedStyle = computed(() => {
  const current = drag.value
  if (!current?.started) return undefined
  return {
    left: current.left + 'px',
    top: current.y - current.offset + 'px',
    width: current.width + 'px',
    height: current.height + 'px'
  }
})
let editorLauncher
let ticker
let disposed = false
let readVersion = 0

const targetExample = computed(() => {
  if (form.value?.kind === 'tcp' || (form.value?.kind === 'nexttrace' && form.value.trace_protocol === 'tcp')) return 'example.com:443'
  if (form.value?.kind === 'nexttrace' && form.value.trace_protocol === 'udp') return 'example.com:33494'
  return 'example.com'
})
const errorText = (code) => props.trans[code] || code || props.trans.operationFailed
const resultClasses = { success: 'monitoring-ok', failure: 'text-red', stale: 'monitoring-stale', pending: 'text-secondary', disabled: 'text-secondary' }
const checkedTime = value => {
  const millis = monitorCheckedMillis(value)
  return millis === null ? '—' : new Date(millis).toLocaleString(currentLang.value)
}

const expandedRows = computed(() => {
  const task = tasks.value.find(row => row.id === expandedId.value)
  if (!task) return []
  const results = new Map((task.results || []).map(result => [String(result.node_id), result]))
  return assignedMonitorNodeIds(task, nodeOptions.value).filter(id => nodeNames.value.has(id)).map(id => {
    const result = currentTaskResult(task, results.get(id))
    return { id, name: nodeNames.value.get(id), result, state: monitorResultState(task, result, localTime.value) }
  })
})
const selectedRow = computed(() => expandedRows.value.find(row => row.id === historyNodeId.value))
watch(expandedRows, rows => {
  if (!rows.some(row => row.id === historyNodeId.value)) historyNodeId.value = rows[0]?.id || ''
})

function toggleHistory(task) {
  if (expandedId.value === task.id) {
    expandedId.value = null
    historyNodeId.value = ''
    return
  }
  expandedId.value = task.id
  historyNodeId.value = expandedRows.value[0]?.id || ''
}

function loadHistory(days) {
  return props.request({ action: 'monitorHistory', id: expandedId.value, node_id: historyNodeId.value, days })
}

async function loadTasks() {
  const version = ++readVersion
  loading.value = true
  error.value = ''
  try {
    const result = await props.request({ action: 'monitorList' })
    if (disposed || version !== readVersion) return
    if (result?.error) throw new Error(result.error)
    if (!Array.isArray(result?.data?.tasks)) throw new Error(props.trans.operationFailed)
    // The server uses the same ordering for public network series and this list.
    tasks.value = result.data.tasks.filter(task => Object.hasOwn(latencyKinds, task.kind))
    if (!tasks.value.some(task => task.id === expandedId.value)) expandedId.value = null
  } catch (cause) {
    if (!disposed && version === readVersion) error.value = errorText(cause?.message)
  } finally {
    if (!disposed && version === readVersion) loading.value = false
  }
}

function startDrag(id, event) {
  if (!canReorder.value || drag.value || !event.isPrimary || event.button !== 0) return
  const origin = tasks.value.findIndex(task => task.id === id)
  const handle = event.currentTarget
  const row = handle.closest('.monitoring-row')
  if (origin < 0 || !row) return
  handle.setPointerCapture(event.pointerId)
  drag.value = {
    pointer: event.pointerId, from: id, origin, slot: origin, row, handle,
    x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY,
    started: false, inside: true
  }
  pressTimer = setTimeout(() => {
    pressTimer = null
    const current = drag.value
    if (!current || !canReorder.value) return cancelDrag()
    const rect = current.row.getBoundingClientRect()
    if (!rect.height) return cancelDrag()
    Object.assign(current, {
      started: true, offset: current.y - rect.top, left: rect.left,
      width: rect.width, height: rect.height
    })
  }, LONG_PRESS_MS)
}

function updateDropSlot(current) {
  const list = taskList.value
  if (!list) return
  const bounds = list.getBoundingClientRect()
  current.inside = current.x >= bounds.left - 28 && current.x <= bounds.right + 28 &&
    current.y >= bounds.top - 24 && current.y <= bounds.bottom + 24
  if (!current.inside) return
  const rows = Array.from(list.querySelectorAll(':scope > [data-monitor-task] > .monitoring-row'))
    .filter(row => row !== current.row)
  const midpoints = rows.map(row => {
    const range = row.getBoundingClientRect()
    return range.top + range.height / 2
  })
  current.slot = monitorDropSlot(midpoints, current.y)
}

function dragFrame() {
  pointerFrame = null
  const current = drag.value
  if (!current?.started) return
  const edge = 62
  const velocity = current.y < edge ? -Math.min(22, (edge - current.y) / 3) :
    current.y > window.innerHeight - edge ? Math.min(22, (current.y - window.innerHeight + edge) / 3) : 0
  const before = window.scrollY
  if (velocity) window.scrollBy({ top: velocity, behavior: 'instant' })
  updateDropSlot(current)
  if (before !== window.scrollY) queueDragFrame()
}

function queueDragFrame() {
  if (pointerFrame === null) pointerFrame = requestAnimationFrame(dragFrame)
}

function moveDrag(event) {
  const current = drag.value
  if (current?.pointer !== event.pointerId) return
  current.x = event.clientX
  current.y = event.clientY
  if (!current.started) {
    if (Math.hypot(current.x - current.startX, current.y - current.startY) > HOLD_TOLERANCE) cancelDrag()
    return
  }
  queueDragFrame()
}

function cancelDrag(event) {
  const current = drag.value
  if (!current || (event?.pointerId != null && current.pointer !== event.pointerId)) return
  if (pressTimer !== null) clearTimeout(pressTimer)
  if (pointerFrame !== null) cancelAnimationFrame(pointerFrame)
  pressTimer = null
  pointerFrame = null
  drag.value = null
  if (current.handle.hasPointerCapture(current.pointer)) current.handle.releasePointerCapture(current.pointer)
}

function endDrag(event) {
  const current = drag.value
  if (current?.pointer !== event.pointerId) return
  current.x = event.clientX
  current.y = event.clientY
  if (current.started) updateDropSlot(current)
  const target = current.started && current.inside ? tasks.value[current.slot] : null
  cancelDrag()
  if (target) void persistOrder(current.from, target.id)
}

function escapeDrag(event) {
  if (event.key === 'Escape' && drag.value) {
    event.preventDefault()
    cancelDrag()
  }
}

function reorderFromKeyboard(id, event) {
  if (!canReorder.value || drag.value || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const from = tasks.value.findIndex(task => task.id === id)
  const to = event.key === 'Home' ? 0 : event.key === 'End' ? tasks.value.length - 1 :
    from + (event.key === 'ArrowUp' ? -1 : 1)
  const target = tasks.value[to]
  if (target) void persistOrder(id, target.id, true)
}

async function persistOrder(from, to, restoreFocus = false) {
  if (!canReorder.value) return
  const previous = tasks.value
  const reordered = moveMonitorTask(previous, from, to)
  if (previous === reordered) return
  const ids = reordered.map(task => task.id)
  error.value = ''
  mutating.value = true
  tasks.value = reordered
  try {
    const result = await props.request({ action: 'monitorReorder', ids, expected: previous.map(task => task.id) })
    if (disposed) return
    if (result?.error || !Array.isArray(result?.data?.ids) ||
        result.data.ids.length !== ids.length || result.data.ids.some((id, index) => id !== ids[index])) {
      throw new Error(result?.error || props.trans.operationFailed)
    }
  } catch (cause) {
    if (disposed) return
    tasks.value = previous
    // The write may have succeeded before a network failure. Read the latest
    // server order rather than leaving an optimistic or conflicted view behind.
    await loadTasks()
    if (!disposed && !error.value) error.value = cause?.message === 'monitorOrderConflict' ?
      labels.value.orderConflict : errorText(cause?.message)
  } finally {
    if (!disposed) {
      mutating.value = false
      if (restoreFocus) {
        await nextTick()
        const row = Array.from(taskList.value?.children || []).find(el => el.dataset.monitorTask === from)
        row?.querySelector('[data-monitor-drag]')?.focus({ preventScroll: true })
      }
    }
  }
}

async function startEdit(task) {
  editorLauncher = document.activeElement
  form.value = task ? taskFormFrom(task) : defaultTaskForm()
  if (task) form.value.node_ids = form.value.node_ids.filter(id => nodeNames.value.has(id))
  formError.value = ''
  await nextTick()
  if (disposed || !form.value || editor.value?.open) return
  editor.value?.showModal()
  nameField.value?.focus({ preventScroll: true })
}

function changeNodeMode(event) {
  form.value.node_mode = event.target.value
  form.value.node_ids = []
}

function clearEditor() {
  form.value = null
  formError.value = ''
  if (editorLauncher?.isConnected) editorLauncher.focus({ preventScroll: true })
  editorLauncher = null
}

function cancelEdit() {
  if (!mutating.value) editor.value?.close()
}

function cancelFromKeyboard(event) {
  if (mutating.value) event.preventDefault()
}

async function save() {
  if (!form.value || mutating.value) return
  const payload = monitorTaskPayload(form.value)
  if (!payload) {
    formError.value = form.value.node_mode === 'selected' && !form.value.node_ids.length ? labels.value.selectNode : labels.value.invalidTask
    return
  }
  // Reordering owns sort_order; do not send an old position from the edit dialog.
  delete payload.task.sort_order
  mutating.value = true
  formError.value = ''
  try {
    const result = await props.request(payload)
    if (disposed) return
    if (result?.error) throw new Error(result.error)
    editor.value?.close()
    emit('notify', { type: 'success', message: props.trans.saveSuccess })
    await loadTasks()
  } catch (cause) {
    if (!disposed) formError.value = errorText(cause?.message)
  } finally {
    if (!disposed) mutating.value = false
  }
}

async function remove(task) {
  if (mutating.value || !window.confirm(labels.value.removePrompt)) return
  error.value = ''
  mutating.value = true
  try {
    const result = await props.request({ action: 'monitorRemove', id: task.id, revision: task.revision })
    if (disposed) return
    if (result?.error) throw new Error(result.error)
    emit('notify', { type: 'success', message: props.trans.saveSuccess })
    await loadTasks()
  } catch (cause) {
    if (!disposed) error.value = errorText(cause?.message)
  } finally {
    if (!disposed) mutating.value = false
  }
}

defineExpose({ loadTasks })
onMounted(() => {
  window.addEventListener('keydown', escapeDrag)
  window.addEventListener('blur', cancelDrag)
  window.addEventListener('resize', cancelDrag)
  ticker = setInterval(() => { localTime.value = Date.now() }, 60_000)
  loadTasks()
})
onBeforeUnmount(() => {
  disposed = true
  cancelDrag()
  window.removeEventListener('keydown', escapeDrag)
  window.removeEventListener('blur', cancelDrag)
  window.removeEventListener('resize', cancelDrag)
  clearInterval(ticker)
})
</script>

<style scoped>
.monitoring-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; min-width: 0; }
.monitoring-actions, .monitoring-detail-toolbar, .monitoring-latest {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
}
.monitoring-detail-toolbar { justify-content: space-between; gap: 12px; }
.monitoring-panel > p { margin: 0; }
#admin-content .monitoring-page-head {
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
  gap: 7px 12px; margin: 0 0 6px;
}
.monitoring-page-head .monitoring-actions { justify-content: flex-end; }
#admin-content .monitoring-page-site { grid-column: 1 / -1; overflow-wrap: anywhere; margin: 0; }
.monitoring-actions svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.monitoring-list {
  padding: 0; margin: 0; list-style: none; min-width: 0; border: 1px solid var(--nz-border); border-radius: 10px;
  background: var(--nz-card-soft);
  background: light-dark(#fff, #181818);
  box-shadow: 0 1px 3px rgb(0 0 0 / 8%);
}
.monitoring-list > li { position: relative; }
.monitoring-list.is-reordering { user-select: none; cursor: grabbing; }
.monitoring-list.is-reordering :deep(*) { cursor: grabbing; }
.monitoring-list > .monitoring-sort-source { border-top: 0; margin: 0; }
.monitoring-list .monitoring-row-lifted {
  position: fixed; z-index: 100; box-sizing: border-box; pointer-events: none;
  border: 1px solid var(--nz-border); border-radius: 9px; opacity: .76;
  background: light-dark(#fff, #202020);
  box-shadow: 0 7px 24px rgb(0 0 0 / 23%);
  transform: translateX(5px) scale(.976);
}
.monitoring-list > .monitoring-drop-slot {
  display: grid; place-items: center; box-sizing: border-box; margin: 0 3px;
  border: 1px dashed var(--nz-primary); border-radius: 7px;
  background: color-mix(in srgb, var(--nz-primary) 7%, transparent);
  color: var(--nz-muted-fg); font-size: .77rem;
}
.monitoring-drop-slot > span {
  position: absolute; z-index: 101; left: 50%; bottom: -8px; transform: translateX(-50%);
  border: 1px solid var(--nz-primary); border-radius: 12px; padding: 0 8px;
  background: var(--nz-primary); color: var(--nz-primary-fg);
  line-height: 1.3; white-space: nowrap; pointer-events: none;
}
.monitoring-list.is-drop-outside .monitoring-drop-slot { opacity: .35; }
.monitoring-drag {
  display: inline-grid; place-items: center; width: 28px; height: 32px;
  border: 0; border-radius: 5px; background: transparent; color: var(--nz-muted-fg);
  cursor: grab; touch-action: none; -webkit-touch-callout: none; user-select: none; padding: 0;
}
.monitoring-drag:hover, .monitoring-drag:focus-visible { background: var(--nz-muted); color: var(--nz-fg); }
.monitoring-drag:focus-visible { outline: 2px solid var(--nz-primary); outline-offset: 1px; }
.monitoring-drag[aria-disabled='true'] { opacity: .45; cursor: default; }
.monitoring-drag svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; pointer-events: none; }
.monitoring-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.monitoring-list > [data-monitor-task] + [data-monitor-task]:not(.monitoring-sort-source) { border-top: 1px solid var(--nz-border); }
.monitoring-row {
  display: grid; align-items: center; gap: 8px 14px;
  grid-template-columns: auto minmax(0, 1fr) 60px max-content max-content;
  min-width: 0; padding: 8px 12px;
}
.monitoring-identity { display: flex; align-items: baseline; gap: 6px 12px; min-width: 0; }
.monitoring-identity strong { max-width: 50%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.monitoring-meta { display: flex; align-items: baseline; min-width: 0; gap: 8px; color: var(--nz-muted-fg); font-size: .85em; }
.monitoring-meta span:first-child, .monitoring-time { flex-shrink: 0; white-space: nowrap; }
.monitoring-target { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.monitoring-time { color: var(--nz-muted-fg); font-size: .85em; }
.monitoring-badge { justify-self: start; color: var(--nz-success); border: 1px solid color-mix(in srgb, currentColor 20%, transparent); background: color-mix(in srgb, currentColor 9%, transparent); border-radius: 5px; padding: 2px 6px; white-space: nowrap; font-size: .8rem; }
.monitoring-badge.muted { color: var(--nz-muted-fg); }
.monitoring-row .monitoring-actions { flex-wrap: nowrap; gap: 4px; }
.monitoring-icon { display: inline-grid; place-items: center; width: 32px; height: 32px; padding: 0; }
.monitoring-remove { color: var(--nz-danger); }
.monitoring-chevron[aria-expanded='true'] svg { transform: rotate(180deg); }
.monitoring-chevron svg { transition: transform 160ms ease; }
.monitoring-details { padding: 12px 14px 14px; border-top: 1px solid var(--nz-border); background: var(--nz-muted); background: light-dark(#f3f4f6, #111); }
.monitoring-list li:last-child .monitoring-details { border-radius: 0 0 9px 9px; }
.monitoring-node { display: flex; align-items: center; gap: 7px; white-space: nowrap; }
#admin-content .monitoring-node select { width: min(180px, 54vw); }
.monitoring-latest { color: var(--nz-muted-fg); font-size: .85rem; }
.monitoring-ok { color: var(--nz-success); }
.monitoring-stale { color: var(--nz-warning); }
.monitoring-placeholder { min-height: clamp(144px, 24vh, 220px); display: grid; place-items: center; }
.monitoring-empty { align-content: center; gap: 8px; color: var(--nz-muted-fg); }
.monitoring-empty svg { width: 25px; height: 25px; }
#admin-content .monitoring-editor {
  position: fixed; inset: 0; margin: auto; height: max-content;
  width: min(600px, calc(100% - 24px)); max-height: min(720px, calc(100dvh - 24px)); padding: 26px;
}
.monitoring-editor::backdrop { background: rgb(0 0 0 / 55%); }
.monitoring-editor-fields { border: 0; padding: 0; margin: 0; min-width: 0; }
.monitoring-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; }
.monitoring-form-target { grid-column: 1 / -1; }
.monitoring-node-picker { border: 1px solid var(--nz-border); border-radius: 8px; padding: 10px 12px 12px; margin: 3px 0 0; min-width: 0; }
.monitoring-node-picker legend { padding: 0 5px; font-weight: 600; }
.monitoring-nodes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 148px), 1fr)); gap: 4px 8px; max-height: 10rem; overflow-y: auto; scrollbar-width: none; }
.monitoring-nodes label, .monitoring-enabled { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
.monitoring-nodes label { min-height: 32px; padding: 3px 6px; border-radius: 5px; cursor: pointer; }
.monitoring-nodes label:has(input:checked) { background: var(--nz-muted); }
.monitoring-nodes span { overflow-wrap: anywhere; }
.monitoring-enabled { margin: 16px 0 4px; }
.monitoring-editor input[type='checkbox'] { accent-color: var(--nz-primary); flex: none; }
.monitoring-editor input[type='checkbox']:focus-visible { outline: 2px solid var(--nz-primary); outline-offset: 2px; }
.monitoring-editor .modal-footer { justify-content: flex-end; }

@media (max-width: 620px) {
  #admin-content .monitoring-editor { padding: 18px; }
  .monitoring-form-grid { gap: 9px 12px; }
  .monitoring-row { grid-template-columns: auto minmax(0, 1fr) max-content max-content; gap: 6px; }
  .monitoring-identity { display: grid; gap: 2px; }
  .monitoring-identity strong { max-width: 100%; }
  .monitoring-time { display: none; }
}
@media (prefers-reduced-motion: reduce) { .monitoring-chevron svg { transition: none; } }
</style>
