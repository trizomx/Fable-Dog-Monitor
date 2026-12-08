<template>
  <section id="tab-plugins" class="tab-content active">
    <div class="settings-section">
      <h2 class="section-title">{{ trans.pluginStore }}</h2>
      <ul v-if="plugins.length" class="plugin-list">
        <li v-for="plugin in plugins" :key="plugin.id" class="plugin-row">
          <div class="plugin-heading">
            <div class="plugin-meta">
              <strong>{{ nameOf(plugin) }}</strong>
              <div class="text-muted">{{ trans.pluginDeveloper }}：{{ plugin.developer }} · v{{ plugin.version }}</div>
            </div>
            <button type="button" role="switch" class="btn plugin-switch"
              :class="{ 'btn-primary': plugin.enabled }" :aria-label="nameOf(plugin)"
              :aria-checked="plugin.enabled" :disabled="busy || !confirmed" @click="toggle(plugin)">
              {{ plugin.enabled ? trans.enabled : trans.disabled }}
            </button>
          </div>
          <details>
            <summary>{{ trans.pluginDetails }}</summary>
            <p>{{ plugin.source === 'built_in' ? trans.advancedHistoryHelp : plugin.description }}</p>
            <p v-if="plugin.source === 'imported'" class="plugin-message">{{ plugin.config.message }}</p>
            <button v-if="plugin.source === 'imported'" type="button" class="btn btn-sm"
              :disabled="busy || !confirmed" @click="removeId = plugin.id">
              {{ trans.pluginRemove }}
            </button>
            <div v-if="removeId === plugin.id" class="plugin-actions">
              <p>{{ trans.pluginRemoveConfirm }}</p>
              <button type="button" class="btn btn-red" :disabled="busy" @click="remove(plugin)">{{ trans.pluginRemove }}</button>
              <button type="button" class="btn" :disabled="busy" @click="removeId = ''">{{ trans.cancel }}</button>
            </div>
          </details>
        </li>
      </ul>
      <p v-if="!confirmed && !busy">
        <button type="button" class="btn" @click="load">{{ trans.refresh }}</button>
      </p>
    </div>

    <div class="settings-section">
      <h2 class="section-title">{{ trans.pluginImport }}</h2>
      <p id="plugin-import-help">{{ trans.pluginImportHelp }}</p>
      <div class="plugin-actions">
        <input type="file" accept=".json,application/json" :aria-label="trans.pluginImport"
          aria-describedby="plugin-import-help" :disabled="busy || !confirmed" @change="previewFile" />
        <a class="btn" href="/plugin-examples/site-announcement.json" download>{{ trans.pluginExample }}</a>
      </div>
      <div v-if="preview" class="plugin-row plugin-preview">
        <strong>{{ preview.manifest.name }}</strong>
        <div class="text-muted">{{ trans.pluginDeveloper }}：{{ preview.manifest.developer }} · v{{ preview.manifest.version }}</div>
        <p>{{ preview.manifest.description }}</p>
        <p class="plugin-message">{{ preview.manifest.config.message }}</p>
        <div class="plugin-actions">
          <button type="button" class="btn btn-primary" :disabled="busy || !confirmed" @click="install">{{ trans.pluginInstall }}</button>
          <button type="button" class="btn" :disabled="busy" @click="preview = null">{{ trans.cancel }}</button>
        </div>
      </div>
    </div>
    <p v-if="busy" role="status">{{ trans.pluginLoading }}</p>
    <p v-if="error" class="danger-box" role="alert">{{ trans[error] }}</p>
    <p v-if="notice" class="success-box" role="status">{{ trans[notice] }}</p>
  </section>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { adminApi } from '../../../utils/api'
import { MAX_MANIFEST_BYTES, parsePluginManifest } from '../../../../plugins/store/manifest.js'

const props = defineProps({
  trans: { type: Object, required: true },
  selectedApiIndex: { type: Number, required: true }
})

const plugins = ref([])
const preview = ref(null)
const error = ref('')
const notice = ref('')
const busy = ref(false)
const confirmed = ref(false)
const removeId = ref('')
const knownErrors = ['pluginInvalidManifest', 'pluginAlreadyInstalled', 'pluginStoreFull', 'pluginNotInstalled', 'pluginInvalidState']
const nameOf = plugin => plugin.source === 'built_in' ? props.trans.advancedHistoryName : plugin.name

async function reload() {
  const result = await adminApi({ action: 'get_plugins' }, props.selectedApiIndex)
  if (result.error || !Array.isArray(result.data?.plugins)) throw new Error('Unconfirmed plugin state')
  plugins.value = result.data.plugins
  confirmed.value = true
}

async function load() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await reload()
  } catch {
    error.value = 'pluginRequestFailed'
  } finally {
    busy.value = false
  }
}

async function previewFile(event) {
  const input = event.target
  const file = input.files?.[0]
  input.value = ''
  if (!file || busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  preview.value = null
  try {
    if (file.size > MAX_MANIFEST_BYTES) throw new Error()
    const raw = await file.text()
    const manifest = parsePluginManifest(raw)
    if (!manifest) throw new Error()
    preview.value = { raw, manifest }
  } catch {
    error.value = 'pluginInvalidManifest'
  } finally {
    busy.value = false
  }
}

async function mutate(body, { success, onSuccess } = {}) {
  if (busy.value || !confirmed.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await adminApi(body, props.selectedApiIndex)
    if (result.error || !result.data) {
      if (knownErrors.includes(result.error)) {
        if (result.status === 409 || result.status === 404) await reload()
        error.value = result.error
        return
      }
      throw new Error('Unconfirmed write')
    }
    onSuccess?.()
    await reload()
    notice.value = success || ''
  } catch {
    // The write may have succeeded even if the response was lost. Require a reload before retrying.
    confirmed.value = false
    error.value = 'pluginRequestFailed'
  } finally {
    busy.value = false
  }
}

const install = () => mutate({ action: 'install_plugin', manifest: preview.value.raw }, {
  success: 'pluginInstalled',
  onSuccess: () => { preview.value = null }
})
const toggle = plugin => mutate(plugin.source === 'built_in'
  ? { action: 'set_advanced_history', enabled: !plugin.enabled }
  : { action: 'set_imported_plugin', id: plugin.id, enabled: !plugin.enabled })
const remove = plugin => mutate({ action: 'remove_plugin', id: plugin.id }, {
  success: 'pluginRemoved',
  onSuccess: () => { removeId.value = '' }
})

onMounted(load)
</script>

<style scoped>
.plugin-list { list-style: none; padding: 0; margin: 0; }
.plugin-row { border: 1px solid var(--border-color); border-radius: 6px; padding: 14px; margin: 10px 0; }
.plugin-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.plugin-meta { min-width: 0; overflow-wrap: anywhere; }
.plugin-switch { flex: 0 0 auto; }
.plugin-row details { margin-top: 8px; }
.plugin-row summary { cursor: pointer; }
.plugin-row p { overflow-wrap: anywhere; }
.plugin-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.plugin-actions input { min-width: 0; max-width: 100%; }
.plugin-actions p { flex-basis: 100%; }
.plugin-message { white-space: pre-wrap; }
</style>
