<template>
  <section class="managed-uninstall mb-4" aria-label="Agent">
    <p class="text-secondary text-sm line-height-1-6">{{ labels.scope }}</p>
    <p v-if="status?.job" role="status" class="text-sm" :class="status.job.state === 'failed' ? 'text-red' : 'text-secondary'">
      {{ labels[status.job.state] }}{{ status.job.state === 'failed' && status.job.failure === 'interrupted' ? labels.interrupted : '' }}
    </p>
    <details v-if="status?.job" class="mb-3">
      <summary class="text-sm text-secondary">{{ labels.jobId }}</summary>
      <code>{{ status.job.id }}</code>
    </details>
    <p v-if="status?.job?.state === 'queued'">
      <button class="btn btn-sm" :disabled="busy" @click="cancel">{{ labels.cancel }}</button>
    </p>
    <p v-if="error" role="alert" class="text-red text-sm">{{ labels[error] || labels.agentUninstallUnavailable }}</p>
    <template v-if="status && !locked && status.job?.state !== 'succeeded'">
      <details :open="!status.paired" class="mb-3">
        <summary>{{ status.paired ? labels.repair : labels.pair }}</summary>
        <p class="text-secondary text-sm">{{ labels.pairHow }}</p>
        <code>fable-dog-agent.sh allow-panel-uninstall on</code>
        <label class="form-label" :for="fieldId('pair')">{{ labels.pairCode }}</label>
        <div class="flex-center-gap-sm">
          <input :id="fieldId('pair')" v-model.trim="pairCode" class="form-input" type="password" maxlength="64"
            autocomplete="off" autocapitalize="off" spellcheck="false" :disabled="busy" />
          <button class="btn btn-sm" :disabled="busy || !validCode" @click="pair">{{ labels.pair }}</button>
        </div>
        <p v-if="status.paired && !status.ready" class="text-secondary text-sm">{{ labels.waiting }}</p>
      </details>
      <template v-if="status.ready">
        <p class="text-secondary text-sm">{{ labels.lastVerified }} {{ lastVerified }}. {{ labels.claimRequired }}</p>
        <label :for="fieldId('keep')" class="form-label">{{ labels.localData }}</label>
        <select :id="fieldId('keep')" v-model="keep" class="form-select mb-3" :disabled="busy">
          <option :value="true">{{ labels.keep }}</option>
          <option :value="false">{{ labels.purge }}</option>
        </select>
        <label :for="fieldId('confirm')" class="form-label">{{ labels.typeName }} <strong>{{ displayName }}</strong></label>
        <input :id="fieldId('confirm')" v-model="confirmation" class="form-input mb-3" :disabled="busy" autocomplete="off" />
        <button class="btn btn-red" :disabled="busy || confirmation !== displayName" @click="queue">{{ labels.queue }}</button>
      </template>
    </template>
  </section>
</template>

<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { adminApi } from '../../../utils/api.js'
import { currentLang } from '../../../utils/i18n.js'
import { uninstallLabels } from '../agentUninstall.js'

const props = defineProps({ active: Boolean, nodeId: String, nodeName: String, site: Number })
const emit = defineEmits(['updated', 'uninstall-state'])
const labels = computed(() => uninstallLabels(currentLang.value))
const displayName = computed(() => props.nodeName || props.nodeId)
const fieldId = (suffix) => `managed-agent-uninstall-${suffix}`
const status = ref(null), busy = ref(false), error = ref('')
const keep = ref(true), confirmation = ref(''), pairCode = ref('')
const validCode = computed(() => /^[a-f0-9]{64}$/.test(pairCode.value))
const lastVerified = computed(() => status.value?.last_seen_at
  ? new Date(status.value.last_seen_at).toLocaleString(currentLang.value)
  : '')
const locked = computed(() => ['queued', 'running'].includes(status.value?.job?.state))
watch(locked, value => emit('uninstall-state', value))
let generation = 0, timer
let lastCompletion = ''
function schedule() {
  clearTimeout(timer)
  if (props.active && (locked.value || (status.value?.paired && !status.value.ready) || error.value)) {
    timer = setTimeout(() => refresh(), 6000)
  }
}
async function refresh(action = 'agentUninstallStatus', extra = {}) {
  if (busy.value || !props.active || !props.nodeId) return
  const scope = generation
  busy.value = true
  try {
    const result = await adminApi({ action, id: props.nodeId, ...extra }, props.site)
    if (generation !== scope) return
    error.value = result.error || ''
    if (!result.error && result.data) {
      status.value = result.data
      const job = status.value.job
      if (job?.state === 'succeeded' && job.id !== lastCompletion) {
        lastCompletion = job.id
        emit('updated', labels.value.succeeded)
      }
    }
  } catch {
    if (generation === scope) error.value = 'agentUninstallUnavailable'
  } finally {
    if (generation === scope) {
      busy.value = false
      schedule()
    }
  }
}
const pair = () => {
  if (!validCode.value || busy.value || locked.value) return
  const code = pairCode.value
  pairCode.value = ''
  return refresh('agentUninstallPair', { pair_code: code })
}
const cancel = () => {
  const job = status.value?.job
  if (job?.state !== 'queued' || busy.value) return
  return refresh('agentUninstallCancel', { job_id: job.id })
}
const queue = () => {
  if (!status.value?.ready || busy.value || locked.value || confirmation.value !== displayName.value) return
  confirmation.value = ''
  return refresh('agentUninstallQueue', { confirm: props.nodeId, keep_data: keep.value })
}
watch(() => [props.active, props.nodeId, props.site], () => {
  generation++
  clearTimeout(timer)
  busy.value = false; error.value = ''; status.value = null
  confirmation.value = ''; pairCode.value = ''; keep.value = true
  if (props.active) void refresh()
}, { immediate: true })
onUnmounted(() => { generation++; clearTimeout(timer) })
</script>
