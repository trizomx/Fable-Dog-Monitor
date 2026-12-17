<template>
  <section class="settings-section" data-settings-card="monitor-direct-settings" aria-labelledby="monitor-direct-title">
    <h2 id="monitor-direct-title" class="section-title">{{ copy.title }}</h2>
    <p class="text-muted text-sm">{{ copy.help }}</p>
    <div v-if="state" class="nz-basic-switch-row">
      <div class="nz-basic-switch-label"><span>{{ copy.toggle }}</span></div>
      <button type="button" class="nz-basic-switch" role="switch" :aria-label="copy.toggle"
        :aria-checked="state.enabled" :disabled="busy" @click="refresh(!state.enabled)"><span aria-hidden="true"></span></button>
    </div>
    <p v-if="state && !state.enabled" class="text-muted text-sm" role="status">
      {{ state.cutbackAt ? copy.cutback + time(state.cutbackAt) : copy.disabled }}
    </p>
    <p v-if="error" role="alert">{{ copy.fail }}</p>
    <button v-if="!state && !busy" type="button" class="btn btn-sm" @click="refresh()">{{ copy.retry }}</button>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { currentLang } from '../../../utils/i18n'
import { http, DEFAULT_REQUEST_TIMEOUT_MS } from '../../../utils/http.js'

const props = defineProps({ apiIndex: { type: Number, default: 0 } })
const labels = {
  zh: { title: '监控历史存储', toggle: '符合条件的 Agent 自动使用 D1', help: '新版 Agent 会在本地历史可写且监控计划符合额度限制时自动使用 D1，最多 17 台。关闭后从未来完整的 5 分钟周期回退，不删除已保存或待补报的历史。', cutback: '最晚回退时间：', disabled: '已停止自动分配 D1。', fail: '无法确认设置，请重试。', retry: '重试' },
  tw: { title: '監控歷史儲存', toggle: '符合條件的 Agent 自動使用 D1', help: '新版 Agent 會在本機歷史可寫、監控計畫符合額度限制時自動使用 D1，最多 17 台。關閉後從未來完整的 5 分鐘週期回退，不刪除已儲存或待補報的歷史。', cutback: '最晚回退時間：', disabled: '已停止自動分配 D1。', fail: '無法確認設定，請重試。', retry: '重試' },
  en: { title: 'Monitoring history storage', toggle: 'Automatically use D1 for eligible Agents', help: 'Eligible Agents with a writable local history journal can use D1 automatically, up to 17 nodes. Turning it off schedules rollback at future five-minute boundaries and retains saved and queued history.', cutback: 'Latest scheduled cutback: ', disabled: 'Automatic D1 admission is paused.', fail: 'Could not confirm the setting. Try again.', retry: 'Retry' },
}
const copy = computed(() => currentLang.value === 'zh-TW' ? labels.tw : String(currentLang.value).startsWith('zh') ? labels.zh : labels.en)
const state = ref(null), busy = ref(false), error = ref(false)
const time = at => new Date(at).toLocaleString()
let generation = 0
async function refresh(enabled) {
  const token = ++generation
  const apiIndex = props.apiIndex
  busy.value = true
  error.value = false
  const body = typeof enabled === 'boolean' ? { action: 'monitorDirectSet', enabled } : { action: 'monitorDirectSettings' }
  try {
    const result = await http.postByIndex('/admin/api', body, apiIndex, { autoRedirect: false, timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS })
    if (generation !== token) return
    if (result.error || typeof result.data?.enabled !== 'boolean' ||
      (typeof enabled === 'boolean' && enabled !== result.data.enabled)) throw new Error('setting unavailable')
    state.value = result.data
  } catch {
    if (generation === token) {
      state.value = null
      error.value = true
    }
  } finally {
    if (generation === token) busy.value = false
  }
}
watch(() => props.apiIndex, () => { state.value = null; refresh() }, { immediate: true })
onBeforeUnmount(() => { generation++ })
</script>
