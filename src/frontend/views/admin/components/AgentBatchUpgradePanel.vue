<template>
  <button v-if="visible" class="btn" type="button" aria-haspopup="dialog" :disabled="!selection.length && !rows.length" @click="open">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 16V4m-4 4 4-4 4 4M5 16v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3" />
    </svg>
    {{ selection.length ? l.title : l.recent }}
  </button>
  <dialog ref="dialog" class="agent-batch-dialog" aria-labelledby="agent-batch-title" @cancel="guardClose" @close="onClose">
    <div class="agent-batch-content">
      <header class="agent-batch-head">
        <div>
          <h2 id="agent-batch-title">{{ l.title }}</h2>
          <p>{{ text(l.count, rows.length) }} · {{ text(l.available, eligible.length) }}</p>
        </div>
        <button type="button" class="modal-close" :aria-label="single.close" :disabled="sending" @click="dialog.close()">×</button>
      </header>
      <p>{{ single.restart }}</p>
      <p v-if="submitted !== null" role="status">{{ text(l.submitted, submitted) }}</p>
      <p v-else-if="checking" role="status" class="agent-batch-check">
        <span class="loading-spinner" aria-hidden="true"></span>{{ l.checking }}
      </p>
      <ul class="agent-batch-rows" aria-live="polite">
        <li v-for="row in rows" :key="row.id">
          <div>
            <strong>{{ row.name }}</strong>
            <small v-if="row.status?.current_version || row.version">
              {{ row.status?.current_version || row.version }}<template v-if="batchAgentTarget(row.status) && batchAgentTarget(row.status) !== (row.status?.current_version || row.version)"> → {{ batchAgentTarget(row.status) }}</template>
            </small>
          </div>
          <span class="agent-batch-state" :data-phase="row.phase">{{ l[row.phase] || single[row.phase] || '—' }}</span>
        </li>
      </ul>
      <footer class="agent-batch-actions">
        <button type="button" class="btn" :disabled="sending || checking" @click="refresh(rows)">{{ l.refresh }}</button>
        <button type="button" class="btn btn-primary" :disabled="sending || checking || !eligible.length" @click="queue">
          <span v-if="sending" class="loading-spinner" aria-hidden="true"></span>{{ text(l.confirm, eligible.length) }}
        </button>
      </footer>
    </div>
  </dialog>
</template>

<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { currentLang } from '../../../utils/i18n'
import { http, DEFAULT_REQUEST_TIMEOUT_MS } from '../../../utils/http.js'
import { agentBatchUpgradeLabels, agentUpgradeLabels, batchAgentStatus, batchAgentTarget, canQueueBatchAgent,
  displayedAgentUpgradeJob, isPendingAgentUpgrade, runAgentUpgradeBatch, selectedAgentUpgradeNodes } from '../agentUpgrade.js'

const props = defineProps({ selectedIds: { type: Array, default: () => [] }, servers: { type: Array, default: () => [] },
  apiIndex: { type: Number, required: true }, visible: Boolean })
const emit = defineEmits(['updated'])
const l = computed(() => agentBatchUpgradeLabels(currentLang.value))
const single = computed(() => agentUpgradeLabels(currentLang.value))
const dialog = ref(null), rows = ref([]), checking = ref(false), sending = ref(false), submitted = ref(null)
const selection = computed(() => selectedAgentUpgradeNodes(props.servers, props.selectedIds))
const eligible = computed(() => rows.value.filter(canQueueBatchAgent))
const text = (message, count) => message.replace('{count}', count)
let generation = 0
let timer

function reset() {
  generation++
  clearTimeout(timer)
  checking.value = sending.value = false
}
function onClose() { reset() }
function guardClose(event) { if (sending.value) event.preventDefault() }
function open() {
  if (!props.visible || (!selection.value.length && !rows.value.length)) return
  reset()
  if (selection.value.length) {
    const existing = new Map(rows.value.map(row => [row.id, row]))
    rows.value = selection.value.map(node => ({ ...node, status: existing.get(node.id)?.status ?? null, phase: 'checking' }))
    submitted.value = null
  }
  dialog.value.showModal()
  void refresh(rows.value)
}
function context() {
  const gen = generation, site = props.apiIndex
  return { site, active: () => gen === generation && site === props.apiIndex && props.visible && !!dialog.value?.open }
}
function reschedule() {
  clearTimeout(timer)
  if (!dialog.value?.open || sending.value || checking.value ||
      !rows.value.some(row => isPendingAgentUpgrade(row.status?.job))) return
  timer = setTimeout(() => {
    const now = Date.now()
    const pending = rows.value.filter(row => {
      if (!isPendingAgentUpgrade(row.status?.job)) return false
      if (row.status.job.expires_at + 60_000 < now) {
        row.status = { ...row.status, job: { ...row.status.job, state: 'expired' } }
        row.phase = 'expired'
        return false
      }
      return true
    })
    if (pending.length) void refresh(pending)
  }, 8000)
}
const request = (action, id, site) => http.postByIndex('/admin/api', { action, id }, site, {
  autoRedirect: false, timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS
})
async function refresh(items) {
  if (checking.value || sending.value) return
  clearTimeout(timer)
  const { site, active } = context()
  if (!active()) return
  checking.value = true
  let updated = false
  try {
    await runAgentUpgradeBatch(items, async row => {
      try {
        const result = await request('agentUpgradeStatus', row.id, site)
        if (!active()) return
        if (result.error || !result.data) { row.phase = 'cleared'; return }
        const oldJob = row.status?.job
        row.status = result.data
        row.phase = isPendingAgentUpgrade(row.status.job) && oldJob?.id === row.status.job.id
          ? row.status.job.state : batchAgentStatus(row.status)
        if (displayedAgentUpgradeJob(row.status)?.state === 'succeeded' &&
          (oldJob?.id !== row.status.job.id || oldJob?.state !== 'succeeded')) updated = true
      } catch { if (active()) row.phase = 'cleared' }
    }, active)
  } finally {
    if (active()) {
      checking.value = false
      if (updated) emit('updated')
      reschedule()
    }
  }
}
async function queue() {
  if (sending.value || checking.value || !eligible.value.length) return
  clearTimeout(timer)
  const { site, active } = context()
  if (!active()) return
  const targets = [...eligible.value]
  sending.value = true
  let count = 0
  try {
    await runAgentUpgradeBatch(targets, async row => {
      try {
        const result = await request('agentUpgradeQueue', row.id, site)
        if (!active()) return
        if (result.error || !result.data?.job) {
          row.phase = result.error === 'agentUpgradeNotReady' ? 'skipped'
            : result.error === 'agentUpgradeNoNewerVersion' ? 'newest' : 'uncertain'
          return
        }
        row.status = result.data
        row.phase = isPendingAgentUpgrade(result.data.job) ? result.data.job.state : batchAgentStatus(result.data)
        if (isPendingAgentUpgrade(result.data.job)) count++
      } catch { if (active()) row.phase = 'uncertain' }
    }, active)
  } finally {
    if (active()) {
      sending.value = false
      submitted.value = count
      reschedule()
    }
  }
}
watch(() => props.apiIndex, () => {
  reset()
  rows.value = []
  submitted.value = null
  dialog.value?.close()
}, { flush: 'sync' })
watch(() => props.visible, value => { if (!value) { reset(); dialog.value?.close() } })
onUnmounted(reset)
</script>

<style scoped>
.agent-batch-dialog { width: min(39rem, calc(100vw - 24px)); max-height: calc(100dvh - 24px); padding: 0;
  border: 1px solid var(--border, var(--border-color, #8885)); border-radius: 14px;
  background: var(--bg-card, var(--bg-secondary)); color: var(--text-primary); margin: auto; }
.agent-batch-dialog::backdrop { background: rgb(0 0 0 / 48%); }
.agent-batch-content { display: grid; gap: 1rem; padding: 1.25rem; }
.agent-batch-content p { margin: 0; color: var(--text-secondary); }
.agent-batch-head, .agent-batch-rows li { display: flex; align-items: flex-start; justify-content: space-between; gap: .75rem; }
.agent-batch-head h2 { margin: 0 0 .25rem; font-size: 1.15rem; }
.agent-batch-head .modal-close { position: static; }
.agent-batch-rows { list-style: none; margin: 0; padding: 0; max-height: min(44dvh, 20rem); overflow: auto; }
.agent-batch-rows li { align-items: center; padding: .6rem .15rem; border-bottom: 1px solid var(--border, var(--border-color, #8885)); }
.agent-batch-rows li > div { min-width: 0; overflow-wrap: anywhere; }
.agent-batch-rows small { display: block; color: var(--text-secondary); }
.agent-batch-state { flex: 0 1 auto; text-align: right; color: var(--text-secondary); }
.agent-batch-state[data-phase="ready"], .agent-batch-state[data-phase="succeeded"] { color: var(--accent-green); }
.agent-batch-state[data-phase="failed"], .agent-batch-state[data-phase="expired"] { color: var(--accent-red); }
.agent-batch-actions { display: flex; gap: .5rem; justify-content: flex-end; flex-wrap: wrap; }
.agent-batch-check { display: flex; gap: .5rem; align-items: center; }
</style>
