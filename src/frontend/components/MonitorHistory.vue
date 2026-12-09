<template>
  <section class="service-history" :aria-label="labels.chartLabel">
    <div class="service-history-toolbar">
      <div class="service-history-periods" role="group" :aria-label="labels.range">
        <button v-for="period in periods" :key="period.days" type="button" class="btn"
          :aria-pressed="days === period.days"
          @click="days = period.days">{{ labels[period.label] }}</button>
      </div>
    </div>
    <div v-if="loading" class="service-history-loading"><MonitorSpinner :label="labels.loading" /></div>
    <p v-else-if="error" role="alert" class="service-history-error">{{ error }}</p>
    <p v-else-if="!points.length" class="service-history-muted">{{ labels.noSamples }}</p>
    <template v-else>
      <p v-if="history.total" class="service-history-summary">
        {{ labels.samples }} <strong>{{ history.total.toLocaleString(locale) }}</strong>
      </p>
      <p v-if="!graphLines.length" class="service-history-muted">{{ labels.noLatencySamples }}</p>
      <div class="service-history-graph">
        <div class="service-history-axis">
          <span>{{ labels.latency }}</span>
          <span>{{ Math.ceil(maxMs) }} ms</span>
        </div>
        <div class="service-history-interaction" tabindex="0" :aria-label="labels.inspectSample"
          @focus="focusPoint" @blur="clearPoint" @pointermove="pointerPoint" @pointerdown="pointerPoint"
          @pointerleave="clearPoint" @keydown.left.prevent="movePoint(-1)" @keydown.right.prevent="movePoint(1)"
          @keydown.escape="activeIndex = -1">
          <svg viewBox="0 0 720 110" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 15 H720 M0 55 H720 M0 95 H720" class="service-history-guide" vector-effect="non-scaling-stroke" />
            <path v-for="(line, index) in graphLines" :key="index"
              :d="line.length > 1 ? 'M' + line.map(([x, y]) => x + ',' + y).join(' L') : 'M' + line[0][0] + ',' + line[0][1] + 'h.1'"
              class="service-history-line" fill="none" vector-effect="non-scaling-stroke" />
            <path v-if="activePoint" :d="'M'+ (pointPosition(activePoint) * 7.2) +' 0 v110'" class="service-history-cursor" vector-effect="non-scaling-stroke" />
          </svg>
          <output v-if="activePoint" class="service-history-tooltip" :class="{ 'align-left': pointPosition(activePoint) > 50 }"
            :style="{ left: pointPosition(activePoint) + '%' }">
            <span>{{ labels.sampleTime }}: {{ fullDateLabel(activePoint.time) }}</span>
            <span>{{ labels.latency }}: {{ activePoint.latency === null ? '—' : activePoint.latency + ' ms' }}</span>
            <span>{{ monitorLossLabel(labels, history.kind) }}: {{ activePoint.loss === null ? '—' : activePoint.loss + '%' }}</span>
          </output>
        </div>
        <div class="service-history-axis service-history-time">
          <span>{{ dateLabel(domain.right - domain.width) }}</span>
          <span>{{ dateLabel(domain.right) }}</span>
        </div>
      </div>
    </template>
  </section>
</template>

<script setup>
import MonitorSpinner from './MonitorSpinner.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { currentLang } from '../utils/i18n.js'
import { monitorHistoryPaths, monitorLabels, monitorLossLabel, nearestMonitorPoint, prepareMonitorHistory } from '../utils/monitoringPresentation.js'

const props = defineProps({
  fetchHistory: { type: Function, required: true },
  kind: { type: String, default: undefined }
})

const locale = computed(() => currentLang.value || 'en')
const labels = computed(() => monitorLabels(locale.value))
const periods = [{ days: 1, label: 'day' }, { days: 7, label: 'week' }, { days: 30, label: 'month' }]
const days = ref(1)
const history = ref(prepareMonitorHistory(null))
const errorKind = ref('')
const loading = ref(false)
let requestId = 0

const domain = computed(() => ({
  right: Math.max(Date.now(), history.value.points.at(-1)?.time ?? 0),
  width: days.value * 86400000
}))

const activeIndex = ref(-1)
const points = computed(() => history.value.points.filter(point =>
  point.time >= domain.value.right - domain.value.width - history.value.bucket && point.time <= domain.value.right))
const activePoint = computed(() => points.value[activeIndex.value])
const maxMs = computed(() => Math.max(1, ...points.value.map(point => point.latency ?? 0)))
const graphLines = computed(() => {
  const { right, width } = domain.value
  // Include the partial first bucket at the plot edge, retaining its actual time in the tooltip.
  const plot = points.value.map(p => p.time < right - width ? { ...p, time: right - width } : p)
  return monitorHistoryPaths(plot, history.value.bucket,
    p => p.latency === null ? null : 15 + p.latency * 80 / maxMs.value, right, width, 110)
})
function pointPosition(point) {
  const { right, width } = domain.value
  return Math.min(100, Math.max(0, (point.time - (right - width)) / width * 100))
}
function focusPoint() {
  if (activeIndex.value < 0) activeIndex.value = points.value.length - 1
}
function clearPoint() { activeIndex.value = -1 }
function pointerPoint(event) {
  const { left, width } = event.currentTarget.getBoundingClientRect()
  if (width <= 0) return
  const range = domain.value
  activeIndex.value = nearestMonitorPoint(points.value, range.right - range.width + range.width * (event.clientX - left) / width)
}
function movePoint(step) {
  if (activeIndex.value < 0) return focusPoint()
  activeIndex.value = Math.min(points.value.length - 1, Math.max(0, activeIndex.value + step))
}
const fullDateLabel = value => new Date(value).toLocaleString(locale.value, { dateStyle: 'short', timeStyle: 'medium' })
const dateLabel = value => new Date(value).toLocaleString(locale.value, {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'
})
const error = computed(() => errorKind.value ? labels.value[errorKind.value] : '')

async function load() {
  const id = ++requestId
  loading.value = true
  history.value = prepareMonitorHistory(null, props.kind)
  activeIndex.value = -1
  errorKind.value = ''
  try {
    const response = await props.fetchHistory(days.value)
    if (id !== requestId) return
    if (response?.status === 401 || response?.status === 403) {
      errorKind.value = 'forbidden'
    } else if (response?.error || !Array.isArray(response?.data?.points)) {
      errorKind.value = 'historyError'
    } else {
      history.value = prepareMonitorHistory(response.data, props.kind)
    }
  } catch {
    if (id === requestId) errorKind.value = 'historyError'
  } finally {
    if (id === requestId) loading.value = false
  }
}

watch(days, load, { immediate: true })
onBeforeUnmount(() => { requestId++ })
</script>

<style scoped>
.service-history {
  display: grid;
  gap: 10px;
  margin-block: 12px 3px;
  min-width: 0;
}
.service-history p { margin: 0; }
.service-history-loading { min-height: 58px; display: grid; place-items: center; }
.service-history-toolbar, .service-history-periods, .service-history-axis {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}
.service-history-toolbar, .service-history-axis { justify-content: space-between; }
.service-history-periods .btn {
  min-height: 30px;
  padding: 4px 10px;
}
.service-history-periods .btn[aria-pressed='true'] {
  border-color: var(--nz-info, var(--accent-blue));
  color: var(--nz-info, var(--accent-blue));
}
.service-history-periods .btn:disabled { opacity: .55; }
.service-history-muted, .service-history-time, .service-history-axis {
  color: var(--nz-muted-fg, var(--text-secondary));
  font-size: .85em;
}
.service-history-error { color: var(--nz-danger, var(--accent-red)); }
.service-history-graph {
  min-width: 0;
  border: 1px solid var(--nz-border, var(--border-color));
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--nz-card-soft, var(--bg-card));
  background: light-dark(#fff, #181818);
}
.service-history-graph svg {
  display: block;
  width: 100%;
  height: clamp(68px, 12vw, 100px);
  overflow: visible;
}
.service-history-line { stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.service-history-line { stroke: var(--nz-info, var(--accent-blue)); }
.service-history-interaction { position: relative; min-width: 0; touch-action: pan-y; }
.service-history-cursor { fill: none; stroke: var(--nz-muted-fg, var(--text-secondary)); stroke-dasharray: 3 2; }
.service-history-tooltip {
  position: absolute; z-index: 1; top: 7px; display: grid; gap: 4px; pointer-events: none;
  padding: 6px 9px; margin-left: 6px; width: max-content; max-width: min(48%, 240px);
  border: 1px solid var(--nz-border, var(--border-color)); border-radius: 6px;
  background: var(--nz-card, var(--bg-card)); color: var(--nz-fg, var(--text-primary)); font-size: .8em;
  box-shadow: 0 3px 10px #0002;
}
.service-history-tooltip.align-left { transform: translateX(-100%); margin-left: -6px; }
.service-history-guide { fill: none; stroke: var(--nz-border, var(--border-color)); }
</style>
