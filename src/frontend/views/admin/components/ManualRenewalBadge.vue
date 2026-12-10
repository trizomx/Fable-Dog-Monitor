<template>
  <HelpTooltip v-if="record" glyph="!" :aria-label="trans.manualRenewalRecord" class="manual-renewal-badge">
    <span class="manual-renewal-tooltip">
      <strong>{{ trans.manualRenewalRecord }}</strong>
      <span>{{ trans.manualRenewalPrevious }}：{{ formatServerExpiry(record.before) || '—' }}</span>
      <span>{{ trans.manualRenewalNewExpiry }}：{{ formatServerExpiry(record.after) || '—' }}</span>
      <span>{{ trans.manualRenewalWhen }}：{{ new Date(record.recorded_at).toLocaleString(undefined, { hour12:false }) }}</span>
    </span>
  </HelpTooltip>
</template>
<script setup>
import HelpTooltip from '../../../components/HelpTooltip.vue'
import { formatServerExpiry } from '../../../../shared/expiry-schedule.js'
defineProps({record:{type:Object,default:null},trans:{type:Object,required:true}})
</script>
<style scoped>
.manual-renewal-badge { margin-inline-start: 4px; vertical-align: middle; }
.manual-renewal-tooltip { display: grid; gap: .3rem; white-space: normal; text-align: start; }
</style>
