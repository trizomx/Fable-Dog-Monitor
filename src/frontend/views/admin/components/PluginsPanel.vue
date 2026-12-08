<template>
  <section id="tab-plugins" class="tab-content active">
    <div class="settings-section">
      <h2 class="section-title">{{ trans.advancedHistoryName }}</h2>
      <p id="advanced-history-description">{{ trans.advancedHistoryHelp }}</p>
      <button v-if="enabled !== null" type="button" role="switch" class="btn"
        :aria-label="trans.advancedHistoryName" :aria-checked="enabled"
        aria-describedby="advanced-history-description" :disabled="busy"
        @click="requestState(!enabled)">
        {{ enabled ? trans.enabled : trans.disabled }}
      </button>
      <p v-if="error" role="alert">
        {{ trans.pluginRequestFailed }}
        <button type="button" class="btn" :disabled="busy" @click="requestState()">{{ trans.refresh }}</button>
      </p>
      <p v-if="busy" role="status" aria-live="polite">…</p>
    </div>
  </section>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { adminApi } from '../../../utils/api'

const props = defineProps({
  trans: { type: Object, required: true },
  selectedApiIndex: { type: Number, required: true }
})
const enabled = ref(null)
const busy = ref(false)
const error = ref(false)

async function requestState(next) {
  if (busy.value) return
  busy.value = true
  error.value = false
  try {
    const action = typeof next === 'boolean' ? { action: 'set_advanced_history', enabled: next } : { action: 'get_plugins' }
    const result = await adminApi(action, props.selectedApiIndex)
    const confirmed = result.data?.advanced_history?.enabled
    if (result.error || typeof confirmed !== 'boolean') throw new Error('Unconfirmed plugin state')
    enabled.value = confirmed
  } catch {
    // A failed response does not prove the write failed; reload before permitting another write.
    enabled.value = null
    error.value = true
  } finally {
    busy.value = false
  }
}

onMounted(() => requestState())
</script>
