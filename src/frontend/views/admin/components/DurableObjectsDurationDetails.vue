<template>
  <details class="do-duration-details">
    <summary>{{ trans.doDurationDetails }}</summary>
    <p v-if="!breakdown" class="text-muted">{{ trans.doDurationRefreshHint }}</p>
    <template v-else>
      <p class="text-muted">{{ trans.cfUsageLastChecked }}：{{ formatCloudflareQueryTime(breakdown.observedAt, locale) }}</p>
      <dl v-if="breakdown.rows.length" class="do-duration-rows">
        <div v-for="row in breakdown.rows" :key="row.id">
          <dt :title="row.name ? row.id : undefined">{{ row.name || row.id }}</dt>
          <dd>{{ formatNumber(row.duration) }} GB-s</dd>
        </div>
      </dl>
      <p v-else class="text-muted">{{ breakdown.partial ? trans.doDurationNoBreakdown : trans.doDurationNoUsage }}</p>
      <p v-if="breakdown.partial && breakdown.rows.length" class="text-muted">{{ trans.doDurationPartial }}</p>
    </template>
  </details>
</template>

<script setup>
import { formatCloudflareQueryTime } from '../../../../shared/cloudflare-usage.js'

const props = defineProps({
  breakdown: Object,
  locale: String,
  trans: { type: Object, required: true }
})

function formatNumber(value) {
  return Number(value).toLocaleString(props.locale, { maximumFractionDigits: 2 })
}
</script>

<style scoped>
.do-duration-details {
  margin-top: 9px;
  font-size: 12px;
}
.do-duration-details summary {
  width: fit-content;
  cursor: pointer;
  font-weight: 500;
}
.do-duration-details p {
  margin: 7px 0 0;
  line-height: 1.45;
}
.do-duration-rows {
  display: grid;
  gap: 4px;
  margin: 7px 0 0;
}
.do-duration-rows > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.do-duration-rows dt {
  min-width: 0;
  overflow-wrap: anywhere;
}
.do-duration-rows dd {
  margin: 0;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
