<template>
  <dialog ref="dialog" class="agent-upgrade-dialog" aria-labelledby="agent-upgrade-title"
    @close="dismiss" @cancel.prevent="dismiss">
    <div v-if="model" class="agent-upgrade-content">
      <header class="agent-upgrade-head">
        <div>
          <h2 id="agent-upgrade-title">{{ labels.title }}</h2>
          <p>{{ model.name }}</p>
        </div>
        <button type="button" class="modal-close" :aria-label="labels.close" @click="dismiss">×</button>
      </header>
      <div v-if="!entry?.data && entry?.loading" class="agent-upgrade-loading" role="status" aria-label="Loading">
        <span class="loading-spinner"></span>
      </div>
      <div v-else>
        <p v-if="entry?.error" class="agent-upgrade-error" role="alert">
          {{ entry.error === 'agentUpgradeNotReady' ? labels.notReady : labels.unavailable }}
          <button type="button" class="btn" :disabled="entry?.loading" @click="refresh(model)">{{ labels.retry }}</button>
        </p>
        <template v-if="entry?.data">
          <dl class="agent-upgrade-versions">
            <div><dt>{{ labels.current }}</dt><dd>{{ entry.data.current_version || model.version || '—' }}</dd></div>
            <div><dt>{{ labels.target }}</dt><dd>{{ entry.data.target_version || '—' }}</dd></div>
          </dl>
          <p v-if="visibleJob" aria-live="polite">{{ labels[visibleJob.state] }}</p>
          <div v-if="!entry.data.ready && !isPendingAgentUpgrade(entry.data.job)" class="agent-upgrade-hint">
            <p>{{ labels.setup }}</p>
            <code>fable-dog-agent.sh allow-panel-upgrade on</code>
          </div>
          <p v-else-if="!visibleJob && !entry.data.can_queue">{{ labels.newest }}</p>
          <p v-if="entry.data.can_queue">{{ labels.restart }}</p>
        </template>
      </div>
      <div class="agent-upgrade-actions">
        <button type="button" class="btn" @click="dismiss">{{ labels.close }}</button>
        <button type="button" class="btn btn-primary" :disabled="!entry?.data?.can_queue || entry?.loading || !!entry?.error"
          @click="queue">{{ labels.title }}</button>
      </div>
    </div>
  </dialog>
</template>

<script setup>
import { computed, nextTick, onScopeDispose, reactive, ref, watch } from 'vue'
import { adminApi } from '../../../utils/api'
import { currentLang } from '../../../utils/i18n'
import { agentUpgradeLabels, displayedAgentUpgradeJob, isPendingAgentUpgrade } from '../agentUpgrade.js'

const props = defineProps({ node: Object, apiIndex: Number })
const emit = defineEmits(['close', 'notify', 'updated'])
const labels = computed(() => agentUpgradeLabels(currentLang.value))
const dialog = ref(null)
const model = computed(() => props.node ? {
  id: props.node.id, name: props.node.name || props.node.id,
  version: props.node.agent_version, site: props.apiIndex, key: `${props.apiIndex}:${props.node.id}`
} : null)
const items = reactive(new Map())
const entry = computed(() => model.value ? items.get(model.value.key) : null)
const visibleJob = computed(() => displayedAgentUpgradeJob(entry.value?.data))
let timer
let disposed = false

function dismiss() {
  if (dialog.value?.open) dialog.value.close()
  if (props.node) emit('close')
}

function schedule() {
  clearTimeout(timer)
  const active = value => value.site === props.apiIndex && isPendingAgentUpgrade(value.data?.job)
  if (disposed || ![...items.values()].some(active)) return
  timer = setTimeout(() => {
    for (const item of items.values()) {
      if (!active(item)) continue
      // Give the Worker one final chance to report expiry, then stop retrying
      // after 60 seconds of connectivity errors; reopen to resume checking.
      if (item.error && item.data.job.expires_at + 60_000 < Date.now()) {
        item.data = { ...item.data, job: { ...item.data.job, state: 'expired' } }
        if (item.site === props.apiIndex) emit('notify', { type: 'warning', message: `${item.name}：${labels.value.expired}` })
      } else void refresh(item)
    }
    schedule()
  }, 8000)
}

async function refresh(node, action = 'agentUpgradeStatus') {
  if (!node || disposed) return
  if (!items.has(node.key)) {
    for (const [key, value] of items) {
      if (!value.loading && !isPendingAgentUpgrade(value.data?.job)) items.delete(key)
    }
    items.set(node.key, { ...node, data: null, error: '', loading: false })
  }
  const item = items.get(node.key)
  if (item.loading) return
  item.loading = true
  try {
    const result = await adminApi({ action, id: node.id }, node.site)
    if (disposed) return
    if (result.error || !result.data) {
      item.error = result.error || 'agentUpgradeUnavailable'
      if (item.error === 'agentUpgradeNotReady' && item.data) item.data = { ...item.data, ready: false, can_queue: false }
      // A queue request can succeed before the response is interrupted; fetch
      // current state when reopened rather than sending a second command.
      return
    }
    const job = displayedAgentUpgradeJob(result.data)
    const previous = item.data?.job
    item.data = result.data
    item.error = ''
    if (isPendingAgentUpgrade(previous) && previous.id === job?.id && !isPendingAgentUpgrade(job) && node.site === props.apiIndex) {
      emit('notify', { type: job.state === 'succeeded' ? 'success' : 'warning', message: `${node.name}：${labels.value[job.state]}` })
      if (job.state === 'succeeded') emit('updated')
    }
  } catch {
    item.error = 'agentUpgradeUnavailable'
  } finally {
    item.loading = false
    schedule()
  }
}

function queue() {
  if (entry.value?.data?.can_queue) void refresh(model.value, 'agentUpgradeQueue')
}

watch(() => props.apiIndex, schedule)
watch(model, async (value, previous) => {
  if (!value || (previous && value.site !== previous.site)) {
    if (dialog.value?.open) dismiss()
    return
  }
  await nextTick()
  if (!dialog.value?.open) dialog.value?.showModal()
  void refresh(value)
})

onScopeDispose(() => { disposed = true; clearTimeout(timer) })
</script>

<style scoped>
.agent-upgrade-dialog { width: min(31rem, calc(100% - 2rem)); max-height: calc(100dvh - 2rem); margin: auto; padding: 0; border-radius: 14px; border: 1px solid var(--border, var(--border-color, #8885)); background: var(--bg-card, var(--bg-secondary)); color: var(--text-primary); }
.agent-upgrade-dialog::backdrop { background: rgb(0 0 0 / 48%); }
.agent-upgrade-content { display: grid; gap: 18px; padding: 22px; }
.agent-upgrade-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; }
.agent-upgrade-head h2 { font-size: 1.15rem; font-weight: 650; margin: 0 0 .3rem; }
.agent-upgrade-head p, .agent-upgrade-versions dt { color: var(--text-secondary); }
.agent-upgrade-head .modal-close { position: static; }
.agent-upgrade-content p { margin: 0; }
.agent-upgrade-versions { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: .7rem; margin: 0 0 1rem; }
.agent-upgrade-versions dd { margin: .2rem 0 0; overflow-wrap: anywhere; }
.agent-upgrade-hint { margin-top: .8rem; color: var(--text-secondary); }
.agent-upgrade-hint code { display: inline-block; margin-top: .65rem; max-width: 100%; overflow-wrap: anywhere; }
.agent-upgrade-actions { display: flex; justify-content: flex-end; gap: 8px; }
.agent-upgrade-error { color: var(--accent-red); }
.agent-upgrade-loading { display: grid; place-items: center; min-height: 80px; }
</style>
