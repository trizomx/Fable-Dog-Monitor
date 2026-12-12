<template>
  <div id="tab-servers" class="tab-content" :class="{ active: activeTab === 'servers' }">
    <div class="alert alert-info alert-stack">
      <div class="alert-line">
        <span>{{ trans.installCommand }}</span>
        <HelpTooltip>
          <span>{{ trans.clickToCopy }} {{ trans.installCommand }}</span>
        </HelpTooltip>
      </div>
    </div>

    <div class="toolbar">
      <input type="text" name="monitor_node_label" autocomplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" data-form-type="other" v-model="newServerName" class="toolbar-input" :placeholder="trans.serverName + '...'">
      <div class="toolbar-select-wrapper">
        <select v-model="selectedServerGroup" class="toolbar-select">
          <option v-for="group in serverGroupOptions" :key="group.value" :value="group.value">{{ group.label }}</option>
          <option :value="CUSTOM_SERVER_GROUP_VALUE">{{ trans.custom || 'Custom' }}</option>
        </select>
        <input
          v-if="showCustomServerGroup"
          type="text"
          v-model="newServerGroup"
          class="toolbar-select toolbar-custom-input"
          :placeholder="trans.default || 'Default'"
        >
        <button v-if="newServerGroup" @click="newServerGroup = ''" class="toolbar-select-clear" aria-label="Clear">×</button>
      </div>
      <button @click="$emit('add-server')" class="btn btn-primary">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        {{ trans.addServer }}
      </button>
      <button @click="$emit('auto-discovery-cmd')" class="btn">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="16" height="12" x="4" y="8" rx="3" /><path d="M9 12h.01M15 12h.01M9 16h6M12 4v4" /></svg>
        {{ trans.autoAdd }}
      </button>
    </div>

    <div class="batch-actions">
      <button @click="$emit('batch-edit')" class="btn btn-blue" :disabled="selectedServers.length === 0">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
        {{ trans.batchEdit }}
      </button>
      <button @click="$emit('batch-delete')" class="btn btn-red">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5" /></svg>
        {{ trans.batchDelete }}
      </button>
      <button @click="$emit('toggle-select-all')" class="btn">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="16" height="16" x="4" y="4" rx="3" /><path d="m8 12 2.5 2.5L16 9" /></svg>
        {{ trans.toggleAll }}
      </button>
      <button @click="$emit('refresh-cache')" class="btn" :disabled="cacheRefreshing">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></svg>
        {{ trans.refreshCache }}
      </button>
      <slot name="batch-actions-end" />
    </div>

    <div class="table-wrapper">
      <table class="terminal-table">
        <thead>
          <tr>
            <th class="table-center-cell col-width-35">
              <HelpTooltip :text="trans.dragSort" />
            </th>
            <th class="col-width-30"><input type="checkbox" id="select-all" @change="$emit('select-all', $event)" class="checkbox-accent-green"></th>
            <th>{{ trans.hostname }}</th>
            <th>IP</th>
            <th>{{ trans.group }}</th>
            <th>{{ trans.tags }}</th>
            <th>{{ trans.note }}</th>
            <th>{{ trans.price }}</th>
            <th>{{ trans.expirationDate }}</th>
            <th>{{ trans.autoRenewal }}</th>
            <th>{{ trans.traffic }}</th>
            <th>{{ trans.agentVersion }}</th>
            <th>{{ trans.status }}</th>
            <th>{{ trans.actions }}</th>
          </tr>
        </thead>
        <tbody ref="serverRows">
          <tr v-if="servers.length === 0">
            <td colspan="14" class="empty-state"><span class="empty-icon">📦</span> {{ trans.noServers }}</td>
          </tr>
          <tr
            v-for="server in servers"
            :key="server.id"
            class="server-row"
            :class="{ dragging: liftedId === server.id,
              'server-drop-before': insertion?.id === server.id && insertion.before,
              'server-drop-after': insertion?.id === server.id && !insertion.before }"
            :data-server-id="server.id"
          >
            <td class="table-center-cell">
              <button type="button" class="server-sort-handle" data-server-sort
                :aria-label="`${trans.dragSort} ${server.name}`" :title="sortLabels.reorderHint"
                :aria-disabled="!canReorder"
                @pointerdown="startDrag($event, server.id)"
                @contextmenu.prevent @dragstart.prevent @keydown="reorderFromKeyboard($event, server.id)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
              </button>
            </td>
            <td class="table-center-cell"><input type="checkbox" class="server-checkbox" :value="server.id" :checked="selectedServers.includes(server.id)" @change="$emit('toggle-server', server.id)"></td>
            <td>
              <div class="server-info">
                <span class="country-os-icons">
                  <img v-if="server.region && server.region !== 'xx'" :src="getPublicAssetUrl('flags/' + getFlagRegionCode(server.region) + '.svg')" :alt="server.region" class="flag-img">
                  <span v-else class="flag-fallback">🏳️</span>
                </span>
                <span
                  v-if="operatingSystemLabels.get(server.id)"
                  class="server-os-label"
                  :title="server.os"
                >{{ operatingSystemLabels.get(server.id) }}</span>
                <a
                  :href="getServerDetailHref(server)"
                  class="server-name-link"
                >{{ server.name }}</a>
              </div>
            </td>
            <td>
              <div
                v-if="getServerIpRows(server).length"
                class="server-ip-list"
              >
                <span
                  v-for="ipItem in getServerIpRows(server)"
                  :key="ipItem.copyField"
                  class="server-ip-line"
                  :class="{ 'spec-copied': isSpecCopied(server, ipItem.copyField) }"
                  @click.stop="emitCopySpec(server, ipItem.copyField, ipItem.address)"
                >
                  <span class="server-ip-value">{{ ipItem.address }}</span>
                </span>
              </div>
              <span v-else>-</span>
            </td>
            <td>{{ server.server_group || trans.default }}</td>
            <td>
              <div v-if="splitTags(server.tags).length" class="tag-list admin-tag-list">
                <span v-for="(tag, index) in splitTags(server.tags)" :key="tag" :class="['badge', 'badge-tag', tagColorClass(index)]">{{ tag }}</span>
              </div>
              <span v-else>-</span>
            </td>
            <td>
              <span
                class="note-text"
                :class="{ 'note-copied': copiedNoteServerId === server.id }"
                @click.stop="$emit('copy-note', server)"
              >{{ server.note || '-' }}</span>
            </td>
            <td>
              <span
                class="spec-text"
                :class="{ 'spec-copied': isSpecCopied(server, 'price') }"
                @click.stop="emitCopySpec(server, 'price', formatServerPrice(server))"
              >{{ formatServerPrice(server) }}</span>
            </td>
            <td><span class="date-text">{{ formatServerExpiry(server) || '-' }}</span><ManualRenewalBadge :record="server.manual_renewal" :trans="trans" /></td>
            <td>
              <span
                class="renewal-text"
              >{{ isServerAutoRenewal(server) ? trans.enabled : trans.disabled }}</span>
            </td>
            <td>
              <span
                class="spec-text"
                :class="{ 'spec-copied': isSpecCopied(server, 'traffic_limit') }"
                @click.stop="emitCopySpec(server, 'traffic_limit', server.traffic_limit ? formatBytes(server.traffic_limit * 1024 * 1024 * 1024) : '')"
              >{{ server.traffic_limit ? formatBytes(server.traffic_limit * 1024 * 1024 * 1024) : '-' }}</span>
            </td>
            <td>
              <span
                class="spec-text"
                :class="[getAgentVersionClass(server.agent_version), { 'spec-copied': isSpecCopied(server, 'agent_version') }]"
                @click.stop="emitCopySpec(server, 'agent_version', server.agent_version)"
              >{{ server.agent_version || '●' }}</span>
            </td>
            <td>
              <span :style="{ color: server.is_online ? 'var(--accent-green)' : 'var(--accent-red)' }" class="font-bold">{{ server.is_online ? '● ' + trans.online : '● ' + trans.offline }}</span>
            </td>
            <td>
              <div class="action-group">
                <div class="action-btns">
                  <button @click="$emit('copy-cmd', server.id)" class="btn btn-icon btn-green" :aria-label="copiedServerId === server.id ? trans.copied : trans.copy">
                    <svg v-if="copiedServerId === server.id" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>
                    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>
                  </button>
                  <button v-if="isFableAgentReleaseVersion(server.agent_version)" type="button"
                    :title="upgradeTitle" :aria-label="upgradeTitle" aria-haspopup="dialog"
                    @click="$emit('upgrade-agent', server)" class="btn btn-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5" /></svg>
                  </button>
                  <button @click="$emit('edit', server)" class="btn btn-icon btn-blue" :aria-label="trans.edit">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                  </button>
                  <button @click="$emit('delete', server.id)" class="btn btn-icon btn-red" :aria-label="trans.delete">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5" /></svg>
                  </button>
                </div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup>
import ManualRenewalBadge from './ManualRenewalBadge.vue'
import { formatServerExpiry } from '../../../../shared/expiry-schedule.js'
import { isFableAgentReleaseVersion, normalizeAgentReleaseVersion } from '../../../../shared/fableAgentRelease.js'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { getFlagRegionCode, formatBytes } from '../../../utils/api'
import { getPublicAssetUrl } from '../../../utils/config'
import { currentLang } from '../../../utils/i18n'
import { monitorDropSlot, monitorLabels } from '../monitoring.js'
import { agentUpgradeLabels } from '../agentUpgrade.js'
import { detectBillingCycle, detectCurrencySymbol, getBillingCycleOption, getLocalizedOptionField, isEnabledFlag, isFreePrice, normalizeCurrency, normalizePrice } from '../../../utils/server.js'
import { formatAdminOperatingSystem } from '../operatingSystemLabel.js'
import HelpTooltip from '../../../components/HelpTooltip.vue'

const props = defineProps({
  trans: { type: Object, required: true },
  servers: { type: Array, default: () => [] },
  selectedServers: { type: Array, default: () => [] },
  groups: { type: Array, default: () => ['Default'] },
  activeTab: { type: String, default: 'servers' },
  selectedApiIndex: { type: Number, default: 0 },
  latestAgentVersion: { type: String, default: '' },
  cacheRefreshing: { type: Boolean, default: false },
  orderSaving: { type: Boolean, default: false },
  copiedServerId: { type: [String, Number], default: null },
  copiedNoteServerId: { type: [String, Number], default: null },
  copiedSpecKey: { type: String, default: null }
})

const upgradeTitle = computed(() => agentUpgradeLabels(currentLang.value).title)

const operatingSystemLabels = computed(() => new Map(
  props.servers.map(server => [server.id, formatAdminOperatingSystem(server.os)])
))

const newServerName = defineModel('newServerName', { type: String, default: '' })
const newServerGroup = defineModel('newServerGroup', { type: String, default: '' })

const emit = defineEmits([
  'add-server', 'auto-discovery-cmd', 'batch-edit', 'batch-delete', 'toggle-select-all', 'refresh-cache', 'select-all',
  'reorder', 'toggle-server', 'copy-note',
  'copy-spec', 'copy-cmd', 'edit', 'delete', 'upgrade-agent'
])

const CUSTOM_SERVER_GROUP_VALUE = '__custom__'

const serverGroupOptions = computed(() => {
  const defaultLabel = props.trans.default || 'Default'
  const seen = new Set(['', defaultLabel])
  const options = [{ value: '', label: defaultLabel }]
  for (const group of props.groups) {
    const value = String(group || '').trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    options.push({ value, label: value })
  }
  return options
})

const manualCustomServerGroup = ref(false)
const isKnownServerGroup = (value) => serverGroupOptions.value.some(group => group.value === String(value || '').trim())

const selectedServerGroup = computed({
  get: () => {
    const currentGroup = String(newServerGroup.value || '').trim()
    if (manualCustomServerGroup.value || (!isKnownServerGroup(currentGroup) && currentGroup)) {
      return CUSTOM_SERVER_GROUP_VALUE
    }
    return currentGroup
  },
  set: (value) => {
    if (value === CUSTOM_SERVER_GROUP_VALUE) {
      manualCustomServerGroup.value = true
      if (isKnownServerGroup(newServerGroup.value)) {
        newServerGroup.value = ''
      }
      return
    }
    manualCustomServerGroup.value = false
    newServerGroup.value = value
  }
})

const showCustomServerGroup = computed(() => selectedServerGroup.value === CUSTOM_SERVER_GROUP_VALUE)

watch(
  newServerGroup,
  (value) => {
    if (!String(value || '').trim() || isKnownServerGroup(value)) {
      manualCustomServerGroup.value = false
    }
  }
)

const serverRows = ref(null)
const liftedId = ref(null)
const insertion = ref(null)
const sortLabels = computed(() => monitorLabels(currentLang.value))
const canReorder = computed(() => props.activeTab === 'servers' && props.servers.length > 1 && !props.orderSaving)
let drag = null
let pressTimer = null
let frame = null

function startDrag(event, id) {
  if (!canReorder.value || drag || event.isPrimary === false || event.button !== 0) return
  const handle = event.currentTarget
  const row = handle.closest('.server-row')
  if (!row) return
  try { handle.setPointerCapture(event.pointerId) } catch { /* Window listeners still track the gesture. */ }
  event.preventDefault()
  // Pointer interaction must not leave a selected-looking focus ring.
  if (document.activeElement === handle) handle.blur()
  drag = { handle, row, pointer: event.pointerId, id, x: event.clientX, y: event.clientY,
    startX: event.clientX, startY: event.clientY, inside: false, slot: -1 }
  window.addEventListener('pointermove', moveDrag)
  window.addEventListener('pointerup', endDrag)
  window.addEventListener('pointercancel', cancelDrag)
  window.addEventListener('blur', cancelDrag)
  window.addEventListener('keydown', cancelFromKeyboard)
  pressTimer = setTimeout(() => {
    pressTimer = null
    if (!drag || !canReorder.value || !row.isConnected) return cancelDrag()
    const rect = row.getBoundingClientRect()
    if (!rect.height) return cancelDrag()
    const ghost = document.createElement('div')
    ghost.className = 'server-row-drag-ghost'
    ghost.setAttribute('aria-hidden', 'true')
    ghost.inert = true
    ghost.style.width = `${rect.width}px`
    const table = document.createElement('table')
    table.className = 'terminal-table'
    const body = table.createTBody()
    const clone = row.cloneNode(true)
    clone.removeAttribute('data-server-id')
    clone.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'))
    Array.from(row.cells).forEach((cell, index) => {
      const width = cell.getBoundingClientRect().width
      clone.cells[index].style.width = `${width}px`
      clone.cells[index].style.minWidth = `${width}px`
    })
    body.appendChild(clone)
    ghost.appendChild(table)
    document.body.appendChild(ghost)
    Object.assign(drag, { ghost, offset: drag.y - rect.top })
    liftedId.value = id
    document.body.classList.add('server-row-drag-active')
    updateDropSlot()
  }, 260)
}

function updateDropSlot() {
  if (!drag?.ghost || !serverRows.value) return
  const list = serverRows.value
  const bounds = list.getBoundingClientRect()
  const viewport = list.closest('.table-wrapper').getBoundingClientRect()
  drag.ghost.style.left = `${drag.row.getBoundingClientRect().left}px`
  drag.ghost.style.top = `${drag.y - drag.offset}px`
  drag.inside = drag.x >= Math.max(0, viewport.left - 28) && drag.x <= Math.min(window.innerWidth, viewport.right + 28) &&
    drag.y >= bounds.top - 24 && drag.y <= bounds.bottom + 24
  const rows = Array.from(list.rows).filter(row => row !== drag.row && row.hasAttribute('data-server-id'))
  if (!drag.inside || !rows.length) {
    insertion.value = null
    return
  }
  drag.slot = monitorDropSlot(rows.map(row => {
    const rect = row.getBoundingClientRect()
    return rect.top + rect.height / 2
  }), drag.y)
  const destination = rows[drag.slot] ?? rows.at(-1)
  const server = props.servers.find(server => String(server.id) === destination.dataset.serverId)
  insertion.value = server ? { id: server.id, before: drag.slot < rows.length } : null
}

function queueDragFrame() {
  if (frame !== null) return
  frame = requestAnimationFrame(() => {
    frame = null
    if (!drag?.ghost) return
    const edge = 62
    const velocity = drag.y < edge ? -Math.min(22, (edge - drag.y) / 3) :
      drag.y > window.innerHeight - edge ? Math.min(22, (drag.y - window.innerHeight + edge) / 3) : 0
    const before = window.scrollY
    if (velocity) window.scrollBy({ top: velocity, behavior: 'instant' })
    updateDropSlot()
    if (before !== window.scrollY) queueDragFrame()
  })
}

function moveDrag(event) {
  if (drag?.pointer !== event.pointerId) return
  drag.x = event.clientX
  drag.y = event.clientY
  if (!drag.ghost) {
    if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) > 9) cancelDrag()
    return
  }
  queueDragFrame()
}

function endDrag(event) {
  if (drag?.pointer !== event.pointerId) return
  drag.x = event.clientX
  drag.y = event.clientY
  updateDropSlot()
  const { ghost, inside, id, slot } = drag
  cancelDrag()
  if (canReorder.value && ghost && inside && slot >= 0) emit('reorder', id, slot)
}

function cancelDrag(event) {
  if (!drag || (event?.pointerId != null && drag.pointer !== event.pointerId)) return
  const current = drag
  drag = null
  window.removeEventListener('pointermove', moveDrag)
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', cancelDrag)
  window.removeEventListener('blur', cancelDrag)
  window.removeEventListener('keydown', cancelFromKeyboard)
  clearTimeout(pressTimer)
  if (frame !== null) cancelAnimationFrame(frame)
  pressTimer = frame = null
  liftedId.value = insertion.value = null
  current.ghost?.remove()
  document.body.classList.remove('server-row-drag-active')
  if (current.handle.hasPointerCapture(current.pointer)) current.handle.releasePointerCapture(current.pointer)
}

function cancelFromKeyboard(event) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  cancelDrag()
}

async function reorderFromKeyboard(event, id) {
  if (!canReorder.value || drag || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const from = props.servers.findIndex(server => server.id === id)
  const slot = event.key === 'Home' ? 0 : event.key === 'End' ? props.servers.length - 1 :
    from + (event.key === 'ArrowUp' ? -1 : 1)
  if (slot < 0 || slot >= props.servers.length || slot === from) return
  emit('reorder', id, slot)
  await nextTick()
  Array.from(serverRows.value?.rows || []).find(row => row.dataset.serverId === String(id))
    ?.querySelector('[data-server-sort]')?.focus({ preventScroll: true })
}

watch([canReorder, () => props.servers], () => cancelDrag())
onBeforeUnmount(() => cancelDrag())

const getSpecCopyKey = (server, field) => `${server.id}:${field}`
const isSpecCopied = (server, field) => props.copiedSpecKey === getSpecCopyKey(server, field)
const emitCopySpec = (server, field, value) => {
  const text = String(value || '').trim()
  if (!text || text === '-') return
  emit('copy-spec', {
    key: getSpecCopyKey(server, field),
    text
  })
}

const splitTags = (value) => String(value || '')
  .split(',')
  .map(tag => tag.trim())
  .filter(Boolean)
const tagColorClass = (index) => `tag-color-${index % 6}`
const normalizePublicIpValue = (value) => String(value ?? '').trim()
const isPublicIpAvailable = (value) => {
  const normalized = normalizePublicIpValue(value)
  return normalized !== '' && normalized !== '0' && normalized.toLowerCase() !== 'false'
}
const getPublicIpAddress = (value) => {
  const normalized = normalizePublicIpValue(value)
  if (!isPublicIpAvailable(normalized) || normalized === '1') return ''
  return normalized
}
const getServerIpRows = (server) => [
  { copyField: 'ip_v4', address: getPublicIpAddress(server.ip_v4) },
  { copyField: 'ip_v6', address: getPublicIpAddress(server.ip_v6) }
].filter(item => item.address)
const trimDisplayPrice = (price) => String(price || '').replace(/\.00$/, '')
const formatServerPrice = (server) => {
  const price = normalizePrice(server.price)
  if (!price) return '-'
  if (isFreePrice(price)) return props.trans.free
  const currency = normalizeCurrency(server.currency || detectCurrencySymbol(server.price))
  const option = getBillingCycleOption(detectBillingCycle(server.price) || server.billing_cycle)
  const cycleLabel = getLocalizedOptionField(option, 'shortLabel', currentLang.value)
  return `${currency}${trimDisplayPrice(price)}/${cycleLabel}`
}
const isServerAutoRenewal = (server) => isEnabledFlag(server.auto_renewal)
const getAgentVersionClass = (version) => {
  if (isFableAgentReleaseVersion(version)) return 'text-green'
  const latest = normalizeAgentReleaseVersion(props.latestAgentVersion)
  if (!latest) return ''
  return normalizeAgentReleaseVersion(version) === latest ? 'text-green' : 'text-red'
}
const getServerQuery = () => props.selectedApiIndex ? `?apiIndex=${props.selectedApiIndex}` : ''
// 详情页是公开页面，走域名根路径入口 /#/server/:id
const getServerDetailHref = (server) => `/#/server/${encodeURIComponent(server.id)}${getServerQuery()}`
</script>


<style scoped>
.server-os-label {
  flex: 0 1 auto;
  min-width: 0;
  max-width: min(8rem, 22vw);
  overflow: hidden;
  color: var(--nz-muted-fg);
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
