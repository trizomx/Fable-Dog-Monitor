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
    <p v-else-if="!history.total" class="service-history-muted">{{ labels.noSamples }}</p>
    <template v-else>
      <p class="service-history-summary">
        {{ labels.samples }} <strong>{{ history.total.toLocaleString(locale) }}</strong>
      </p>
      <p v-if="!charts.length" class="service-history-muted">{{ labels.noLatencySamples }}</p>
      <div v-for="chart in charts" :key="chart.id" class="service-history-graph">
        <div class="service-history-axis">
          <span>{{ labels[chart.id] }}</span>
          <span>{{ chart.maxLabel }}</span>
        </div>
        <svg :class="'service-history-' + chart.id" viewBox="0 0 720 110" preserveAspectRatio="none"
          role="img" :aria-label="labels[chart.id]">
          <path d="M0 15 H720 M0 55 H720 M0 95 H720" class="service-history-guide" vector-effect="non-scaling-stroke" />
          <path v-for="(line, index) in chart.lines" :key="index"
            :d="line.length > 1 ? 'M' + line.map(([x, y]) => x + ',' + y).join(' L') : 'M' + line[0][0] + ',' + line[0][1] + 'h.1'"
            class="service-history-line" fill="none" vector-effect="non-scaling-stroke" />
        </svg>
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
import { monitorHistoryPaths, monitorLabels, prepareMonitorHistory } from '../utils/monitoringPresentation.js'

const props = defineProps({
  fetchHistory: { type: Function, required: true }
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

const charts = computed(() => {
  const { points, bucket } = history.value
  const { right, width } = domain.value
  const maxMs = Math.max(1, ...points.map(point => point.latency ?? 0))
  const latency = monitorHistoryPaths(points, bucket, p => p.latency === null ? null : 15 + p.latency * 80 / maxMs, right, width, 110)
  return latency.length ? [{ id: 'latency', maxLabel: Math.ceil(maxMs) + ' ms', lines: latency }] : []
})

const dateLabel = value => new Date(value).toLocaleString(locale.value, {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'
})
const error = computed(() => errorKind.value ? labels.value[errorKind.value] : '')

async function load() {
  const id = ++requestId
  loading.value = true
  history.value = prepareMonitorHistory(null)
  errorKind.value = ''
  try {
    const response = await props.fetchHistory(days.value)
    if (id !== requestId) return
    if (response?.status === 401 || response?.status === 403) {
      errorKind.value = 'forbidden'
    } else if (response?.error || !Array.isArray(response?.data?.points)) {
      errorKind.value = 'historyError'
    } else {
      history.value = prepareMonitorHistory(response.data)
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
.service-history-latency .service-history-line { stroke: var(--nz-info, var(--accent-blue)); }
.service-history-guide { fill: none; stroke: var(--nz-border, var(--border-color)); }
</style>
