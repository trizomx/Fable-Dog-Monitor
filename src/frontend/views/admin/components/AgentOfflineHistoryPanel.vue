<template>
  <button class="btn" type="button" aria-haspopup="dialog" @click="open">{{ l.title }}</button>
  <dialog ref="dialog" class="modal-dialog offline-history-dialog" aria-labelledby="offline-history-title"
    @cancel="guardClose" @close="closed">
    <header class="modal-header">
      <h2 id="offline-history-title" class="modal-title">{{ l.title }}</h2>
      <button type="button" class="modal-close" :aria-label="trans.close" :disabled="busy" @click="dialog.close()">×</button>
    </header>
    <div class="offline-history-body">
      <p>{{ l.intro }}</p>
      <p v-if="!nodes.length">{{ l.pick }}</p>
      <p v-else-if="nodes.length > limit">{{ l.limit.replace('{count}', limit) }}</p>
      <template v-else>
        <p>{{ l.count.replace('{count}', nodes.length) }}</p>
        <ul class="offline-history-nodes">
          <li v-for="node in nodes" :key="node.id">
            <span>{{ node.name }}</span>
            <span>{{ node.enabled ? l.on : l.off }}</span>
          </li>
        </ul>
        <div class="offline-history-option">
          <span id="offline-history-switch-label">{{ l.setting }}</span>
          <button v-if="!mixed" type="button" class="nz-basic-switch" role="switch"
            aria-labelledby="offline-history-switch-label" :aria-checked="desired" :disabled="busy"
            @click="desired = !desired"><span aria-hidden="true"></span></button>
          <select v-else v-model="desired" class="form-input" aria-labelledby="offline-history-switch-label" :disabled="busy">
            <option :value="null" disabled>{{ l.mixed }}</option>
            <option :value="true">{{ l.on }}</option>
            <option :value="false">{{ l.off }}</option>
          </select>
        </div>
      </template>
      <p v-if="message" role="status">{{ message }}</p>
      <div class="modal-footer offline-history-actions">
        <span v-if="busy" class="loading-spinner" role="status" :aria-label="l.saving"></span>
        <button type="button" class="btn btn-primary" :disabled="!canSave" @click="save">{{ l.save }}</button>
      </div>
    </div>
  </dialog>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { OFFLINE_HISTORY_BATCH_LIMIT as limit } from '../../../../shared/offline-history-settings.js'
import { currentLang } from '../../../utils/i18n'
import { http, DEFAULT_REQUEST_TIMEOUT_MS } from '../../../utils/http.js'

const props = defineProps({
  selectedIds: { type: Array, default: () => [] },
  servers: { type: Array, default: () => [] },
  apiIndex: { type: Number, default: 0 },
  trans: { type: Object, required: true }
})
const emit = defineEmits(['updated'])
const zh = {
  title: '离线历史补报', intro: '仅对支持此功能且处于自动模式的 Agent 生效；本地手动开关优先。关闭不会清除已有历史。',
  pick: '请先在服务器列表中勾选要设置的节点。', limit: '每次最多设置 {count} 个节点。', count: '已选 {count} 个节点',
  setting: '允许离线历史补报', on: '已开启', off: '已关闭', mixed: '状态不同，请选择',
  save: '保存', saving: '正在保存', saved: '已保存 {count} 个节点的配置，等待 Agent 同步。',
  failed: '未能保存，请重试。', changed: '所选节点已变更，请刷新列表后重新选择。'
}
const tw = {
  title: '離線歷史補報', intro: '只對支援此功能且處於自動模式的 Agent 生效；以本機手動設定為準。關閉不會清除已有歷史。',
  pick: '請先在伺服器列表中勾選節點。', limit: '每次最多設定 {count} 個節點。', count: '已選 {count} 個節點',
  setting: '允許離線歷史補報', on: '已開啟', off: '已關閉', mixed: '狀態不同，請選擇',
  save: '儲存', saving: '正在儲存', saved: '已儲存 {count} 個節點的設定，等待 Agent 同步。',
  failed: '無法儲存，請重試。', changed: '所選節點已變更，請重新整理列表再選擇。'
}
const en = {
  title: 'Offline history replay', intro: 'Only compatible Agents in Auto mode follow this setting. Local overrides take priority. Disabling does not delete history.',
  pick: 'Select nodes in the server list first.', limit: 'Select up to {count} nodes per batch.', count: '{count} nodes selected',
  setting: 'Allow offline history replay', on: 'Enabled', off: 'Disabled', mixed: 'Mixed settings; choose a value',
  save: 'Save', saving: 'Saving', saved: 'Settings saved for {count} nodes. Waiting for Agents to sync.',
  failed: 'Unable to save. Try again.', changed: 'The selection has changed. Refresh the list and select again.'
}
const l = computed(() => currentLang.value === 'zh-TW' ? tw : String(currentLang.value).startsWith('zh') ? zh : en)
const dialog = ref(null), nodes = ref([]), desired = ref(null), busy = ref(false), message = ref('')
const mixed = computed(() => nodes.value.some(node => node.enabled !== nodes.value[0]?.enabled))
const canSave = computed(() => !busy.value && typeof desired.value === 'boolean' && nodes.value.length > 0 &&
  nodes.value.length <= limit && nodes.value.some(node => node.enabled !== desired.value))
let generation = 0

function open() {
  const ids = new Set(props.selectedIds)
  nodes.value = props.servers.filter(server => ids.has(server.id)).map(server => ({
    id: server.id, name: server.name || server.id, enabled: Number(server.offline_history) === 1
  }))
  desired.value = mixed.value ? null : nodes.value[0]?.enabled ?? null
  message.value = ''
  dialog.value.showModal()
}
function guardClose(event) {
  if (busy.value) event.preventDefault()
}
function closed() {
  generation++
  busy.value = false
}
async function save() {
  if (!canSave.value) return
  const id = ++generation
  const enabled = desired.value
  const ids = nodes.value.map(node => node.id)
  message.value = ''
  busy.value = true
  try {
    const result = await http.postByIndex('/admin/api', { action: 'set_offline_history', ids, enabled },
      props.apiIndex, { autoRedirect: false, timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS })
    if (id !== generation) return
    if (result.error || result.data?.updated !== ids.length || result.data?.enabled !== enabled) {
      message.value = result.error === 'offlineHistoryNodesChanged' ? l.value.changed : l.value.failed
      return
    }
    nodes.value = nodes.value.map(node => ({ ...node, enabled }))
    message.value = l.value.saved.replace('{count}', ids.length)
    emit('updated')
  } catch {
    if (id === generation) message.value = l.value.failed
  } finally {
    if (id === generation) busy.value = false
  }
}
watch(() => props.apiIndex, () => { closed(); dialog.value?.close() })
onBeforeUnmount(closed)
</script>

<style scoped>
.offline-history-dialog{position:fixed;inset:0;margin:auto;width:min(480px,calc(100vw - 24px));max-height:calc(100dvh - 28px)}
.offline-history-body{display:grid;gap:.75rem}
.offline-history-body p{margin:0;line-height:1.5}
.offline-history-nodes{list-style:none;margin:0;padding:0 .75rem;max-height:12rem;overflow:auto;scrollbar-width:none;border:1px solid var(--nz-border);border-radius:.55rem}
.offline-history-nodes li,.offline-history-option{display:flex;align-items:center;justify-content:space-between;gap:.65rem;padding:.55rem 0}
.offline-history-nodes li+li{border-top:1px solid var(--nz-border)}
.offline-history-nodes li span:first-child{min-width:0;overflow-wrap:anywhere}
.offline-history-nodes li span:last-child{flex-shrink:0;color:var(--nz-muted-fg)}
.offline-history-option select{width:auto;max-width:55%}
.offline-history-actions{display:flex;align-items:center;justify-content:flex-end;gap:.5rem}
</style>
