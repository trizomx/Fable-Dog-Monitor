<template>
  <section class="settings-section" aria-labelledby="public-notice-items-title">
    <div class="nz-notify-heading">
      <h2 id="public-notice-items-title" class="section-title">{{ trans.publicNoticeItems }}</h2>
      <button type="button" class="btn btn-secondary btn-sm" :disabled="busy || optionsSaving" @click="refresh">{{ trans.refresh }}</button>
    </div>
    <div class="notice-views" role="group" :aria-label="trans.publicNoticeItems">
      <button type="button" class="btn btn-sm" :class="!archive ? 'btn-primary' : 'btn-secondary'" :aria-pressed="!archive" :disabled="busy || optionsSaving" @click="selectView(false)">{{ trans.publicNoticeInbox }}</button>
      <button type="button" class="btn btn-sm" :class="archive ? 'btn-primary' : 'btn-secondary'" :aria-pressed="archive" :disabled="busy || optionsSaving" @click="selectView(true)">{{ trans.publicNoticeArchive }}</button>
    </div>
    <p v-if="error" class="text-red" role="alert">{{ error }}</p>
    <div v-if="!loaded && busy" class="notice-placeholder"><MonitorSpinner :label="trans.publicNoticeItems" /></div>
    <template v-if="loaded">
      <p v-if="!enabled" class="notice-note">{{ trans.publicNoticeInactive }}</p>
      <p v-if="!items.length" class="nz-notify-empty">{{ archive ? trans.publicNoticeNoArchived : trans.publicNoticeNoItems }}</p>
      <div v-if="items.length" class="notice-bulk">
        <label class="notice-select">
          <input type="checkbox" :checked="allSelected" :indeterminate.prop="someSelected" :disabled="busy || optionsSaving" @change="selectPage($event.target.checked)" />
          {{ trans.publicNoticeSelectPage }}
        </label>
        <template v-if="selected.size">
          <span class="notice-selection">{{ withCount(trans.publicNoticeSelected, selected.size) }}</span>
          <div class="notice-actions" role="group" :aria-label="trans.publicNoticeSelected">
            <button type="button" class="btn btn-secondary btn-sm" :disabled="busy || optionsSaving" @click="applyBatch('read')">{{ trans.publicNoticeMarkRead }}</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="busy || optionsSaving" @click="applyBatch('unread')">{{ trans.publicNoticeMarkUnread }}</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="busy || optionsSaving" @click="applyBatch(archive ? 'restore' : 'archive')">{{ archive ? trans.publicNoticeRestoreItem : trans.publicNoticeArchiveItem }}</button>
            <button type="button" class="btn btn-red btn-sm" :disabled="busy || optionsSaving" @click="applyBatch('delete')">{{ trans.delete }}</button>
          </div>
        </template>
      </div>
      <p v-if="batchStatus" class="notice-note" role="status">{{ batchStatus }}</p>
      <ul v-if="items.length" class="notice-list">
        <li v-for="item in items" :key="item.id" class="nz-notify-card notice-row">
          <div class="notice-row-main">
            <input class="notice-select-item" type="checkbox" :aria-label="`${item.name} · ${eventLabel(item)}`"
              :checked="selected.has(item.id)" :disabled="busy || optionsSaving" @change="selectItem(item.id, $event.target.checked)" />
            <div class="notice-info">
            <strong>{{ item.name }}</strong>
            <p class="notice-detail">
              <span :class="{ 'notice-critical-text': item.kind === 'cloudflare' && Number.isFinite(item.usage_percent) && item.usage_percent >= 90 }"><i class="notice-dot" :class="eventDot(item)" aria-hidden="true"></i>{{ eventLabel(item) }}</span>
              <time :datetime="new Date(item.started_at).toISOString()">{{ item.kind === 'cloudflare' ? formatCloudflareQueryTime(item.started_at) : new Date(item.started_at).toLocaleString() }}</time>
              <time v-if="item.expires_on" :datetime="item.expire_at_ms != null ? new Date(item.expire_at_ms).toISOString() : item.expires_on">{{ formatNoticeExpiry(item.expires_on, item.expire_at_ms, item.expire_timezone) }}</time>
              <span v-if="item.pinned" class="nz-notify-badge">{{ trans.publicNoticePinned || 'Pinned' }}</span>
              <span class="nz-notify-badge">{{ item.read ? trans.publicNoticeRead : trans.publicNoticeUnread }}</span>
              <span class="nz-notify-badge">{{ item.hidden ? trans.publicNoticeHidden : trans.publicNoticeShown }}</span>
            </p>
            </div>
          </div>
          <div class="notice-actions" role="group" :aria-label="item.name">
            <button type="button" class="btn btn-secondary btn-sm" :disabled="busy || optionsSaving" @click="update(item.id, { read: !item.read })">{{ item.read ? trans.publicNoticeMarkUnread : trans.publicNoticeMarkRead }}</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="busy || optionsSaving" @click="update(item.id, { hidden: !item.hidden })">{{ item.hidden ? trans.publicNoticeShowItem : trans.publicNoticeHideItem }}</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="busy || optionsSaving" @click="update(item.id, { pinned: !item.pinned })">{{ item.pinned ? (trans.publicNoticeUnpin || 'Unpin') : (trans.publicNoticePinned || 'Pin') }}</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="busy || optionsSaving" @click="toggleArchive(item)">{{ archive ? trans.publicNoticeRestoreItem : trans.publicNoticeArchiveItem }}</button>
            <button type="button" class="btn btn-red btn-sm" :disabled="busy || optionsSaving" @click="remove(item)">{{ trans.delete }}</button>
          </div>
        </li>
      </ul>
      <div v-if="page > 0 || hasMore" class="notice-pagination">
        <button type="button" class="btn btn-secondary btn-sm" :disabled="page === 0 || busy || optionsSaving" @click="goToPage(page - 1)">{{ trans.publicNoticePrev }}</button>
        <span>{{ page + 1 }}</span>
        <button type="button" class="btn btn-secondary btn-sm" :disabled="!hasMore || busy || optionsSaving" @click="goToPage(page + 1)">{{ trans.publicNoticeNext }}</button>
      </div>
    </template>
  </section>
</template>

<script setup>
import { CLOUDFLARE_USAGE_LABELS, formatCloudflareQueryTime } from '../../../../shared/cloudflare-usage.js'
import { formatNoticeExpiry } from '../../../../shared/expiry-schedule.js'
import { computed, onMounted, ref, watch } from 'vue'
import MonitorSpinner from '../../../components/MonitorSpinner.vue'
import { adminApi } from '../../../utils/api.js'

const props = defineProps({
  trans: { type: Object, required: true },
  apiIndex: { type: Number, default: 0 },
  optionsSaving: { type: Boolean, default: false }
})

const items = ref([])
const page = ref(0)
const archive = ref(false)
const hasMore = ref(false)
const loaded = ref(false)
const enabled = ref(false)
const busy = ref(false)
const error = ref('')
const selected = ref(new Set())
const batchStatus = ref('')
const allSelected = computed(() => items.value.length > 0 && selected.value.size === items.value.length)
const someSelected = computed(() => selected.value.size > 0 && !allSelected.value)
const withCount = (message, count) => message.replace('{count}', String(count))
function selectItem(id, checked) {
  const next = new Set(selected.value)
  if (checked) next.add(id)
  else next.delete(id)
  selected.value = next
}
function selectPage(checked) {
  selected.value = new Set(checked ? items.value.map(item => item.id) : [])
}
let queued = false

async function request(body) {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    const result = await adminApi(body, props.apiIndex)
    if (result.error || !Array.isArray(result.data?.items)) {
      error.value = props.trans[result.error] || props.trans.operationFailed
      return
    }
    page.value = result.data.alert_page || 0
    archive.value = body.archive === true
    hasMore.value = result.data.more_alerts === true
    items.value = result.data.items
    selected.value = new Set()
    batchStatus.value = typeof result.data.processed === 'number' ? withCount(props.trans.publicNoticeBatchProcessed, result.data.processed) : ''
    enabled.value = result.data.enabled
    loaded.value = true
    return true
  } catch {
    error.value = props.trans.operationFailed
  } finally {
    busy.value = false
    if (queued) {
      queued = false
      void refresh()
    }
  }
}

function refresh() {
  if (busy.value) { queued = true; return }
  return goToPage(page.value)
}

function goToPage(next, view = archive.value) {
  return request({ action: 'list_public_notices', ledger:true, archive:view, alert_page: next })
}

function selectView(view) {
  if (archive.value !== view) return goToPage(0, view)
}

function update(id, update) {
  return request({ action: 'set_public_notice_state', ledger:true, archive:archive.value, alert_page: page.value, id, ...update })
}

async function applyBatch(operation) {
  if (busy.value || props.optionsSaving || !selected.value.size) return
  const ids = [...selected.value]
  if (operation === 'delete' && !window.confirm(withCount(props.trans.publicNoticeBatchDeleteConfirm, ids.length))) return
  const saved = await request({ action:'batch_public_notice_state', ids, operation, archive:archive.value, alert_page:page.value })
  if (saved && !items.value.length && page.value > 0) {
    const status = batchStatus.value
    await goToPage(page.value - 1)
    batchStatus.value = status
  }
}

async function toggleArchive(item) {
  if (await update(item.id, { archived: !item.archived })) {
    if (!items.value.length && page.value > 0) await goToPage(page.value - 1)
  }
}

function eventDot(item) {
  if (item.kind === 'cloudflare' && Number.isFinite(item.usage_percent)) {
    return item.usage_percent < 70 ? 'notice-recovery' : item.usage_percent < 90 ? 'notice-cf-orange' : ''
  }
  return item.phase === 'recovery' ? 'notice-recovery' : item.kind === 'billing' ? 'notice-billing' : ''
}

function eventLabel(item) {
  if (item.kind === 'cloudflare') {
    if (item.phase === 'recovery') return props.trans.cloudflareUsageResetNotice
    const metric = props.trans.cloudflareUsageMetric?.[item.metric] || CLOUDFLARE_USAGE_LABELS[item.metric]
    if (metric && Number.isFinite(item.usage_percent)) {
      return (props.trans.cloudflareUsageSummary || '{metric} used {percent}%')
        .replace('{metric}',() => metric).replace('{percent}',() => String(item.usage_percent))
    }
    return props.trans.cloudflareUsageAlert || 'Cloudflare usage alert'
  }
  const labels = { offline:'offlineAlert', traffic:'trafficAlertThreshold', resource:'resourceAlert', expiry:'expireReminder', expiry_online:'expiryOnlineNotice', renewal_manual:'manualRenewalSaved', renewal_auto:'autoRenewalNotice', renewal_undo:'manualRenewalUndone', billing:'billingNoticeRule' }
  const label = props.trans[labels[item.kind]] || (item.kind === 'billing' ? 'Bill reminder' : item.kind)
  return [label, item.metric?.toUpperCase(), item.phase === 'recovery' ? (props.trans.publicNoticeRecovered || 'Recovered') : ''].filter(Boolean).join(' / ')
}

async function remove(item) {
  if (!window.confirm(props.trans.publicNoticeDeleteConfirm || 'Delete this notice from the dashboard?')) return
  await update(item.id, { deleted: true })
  if (!items.value.length && page.value > 0) await goToPage(page.value - 1)
}

onMounted(refresh)
watch(() => props.optionsSaving, (saving, wasSaving) => {
  if (wasSaving && !saving) void refresh()
})
</script>

<style scoped>
.notice-views { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.notice-bulk { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; margin:0 0 10px; }
.notice-select { display:inline-flex; align-items:center; gap:7px; font-size:13px; }
.notice-selection { color:var(--nz-muted-fg); font-size:12px; }
.notice-row-main { display:flex; align-items:flex-start; gap:10px; flex:1 1 15rem; min-width:0; }
.notice-select-item { flex:none; margin-top:4px; }
.notice-select input,.notice-select-item { accent-color:var(--nz-fg); }
.notice-pagination { display: flex; justify-content: center; align-items: center; gap: 12px; margin-top: 12px; }
.notice-placeholder { display: flex; justify-content: center; padding: 20px; }
.notice-note { color: var(--nz-muted-fg); font-size: 13px; margin: 0 0 12px; }
.notice-list { padding: 0; margin: 0; list-style: none; }
.notice-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding: 12px; }
.notice-info { min-width: 0; overflow-wrap: anywhere; }
.notice-detail { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 5px 0 0; color: var(--nz-muted-fg); font-size: 12px; }
.notice-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.notice-dot { display: inline-block; width: 6px; height: 6px; margin-inline-end: 4px; border-radius: 50%; background: #e5484d; }
.notice-critical-text { color: color-mix(in srgb, var(--nz-danger) 78%, var(--nz-fg)); }
.notice-recovery { background: #1f9d63; }
.notice-billing { background: #3680ef; }
.notice-cf-orange { background: #f97316; }
</style>
