<template>
  <div class="modal-overlay" :class="{ active: show }">
    <div class="modal-dialog batch-edit-modal">
      <div class="modal-header">
        <div class="modal-title">{{ trans.batchEdit }} [{{ selectedCount }}]</div>
        <button class="modal-close" @click="$emit('close')">×</button>
      </div>

      <div class="batch-edit-grid">
        <div class="batch-edit-section">
          <div class="section-subtitle">{{ trans.basicInfo || 'Basic' }}</div>
          <BatchEditField :enabled="enabled.server_group" :label="trans.groupName" @toggle="toggleField('server_group', $event)">
            <input type="text" v-model="form.server_group" class="form-input" :disabled="!enabled.server_group" placeholder="Default">
          </BatchEditField>
          <BatchEditField :enabled="enabled.region" :label="`${trans.region} CN/US/GB`" @toggle="toggleField('region', $event)">
            <input type="text" v-model.trim="form.region" class="form-input" :disabled="!enabled.region" :placeholder="trans.regionPlaceholder">
          </BatchEditField>
          <BatchEditField :enabled="enabled.tags" :label="trans.tags" @toggle="toggleField('tags', $event)">
            <input type="text" v-model="form.tags" class="form-input" :disabled="!enabled.tags" :placeholder="trans.tagsPlaceholder">
          </BatchEditField>
        </div>

        <div class="batch-edit-section">
          <div class="section-subtitle">{{ trans.billing || 'Billing' }}</div>
          <BatchEditField :enabled="enabled.currency" :label="trans.currency" @toggle="toggleField('currency', $event)">
            <select v-model="form.currency" class="form-select" :disabled="!enabled.currency">
              <option v-for="item in currencySelectOptions" :key="item.symbol" :value="item.symbol">{{ currencyLabel(item) }}</option>
            </select>
          </BatchEditField>
          <BatchEditField :enabled="enabled.price" :label="trans.price" @toggle="toggleField('price', $event)">
            <input type="text" v-model="form.price" class="form-input" :disabled="!enabled.price" placeholder="40.00">
          </BatchEditField>
          <BatchEditField :enabled="enabled.billing_cycle" :label="trans.billingCycle" @toggle="toggleField('billing_cycle', $event)">
            <select v-model="form.billing_cycle" class="form-select" :disabled="!enabled.billing_cycle">
              <option v-for="item in billingCycleOptions" :key="item.value" :value="item.value">{{ cycleLabel(item) }}</option>
            </select>
          </BatchEditField>
          <BatchEditField :enabled="enabled.expire_date" :label="trans.expirationDate" @toggle="toggleField('expire_date', $event)">
            <input type="date" v-model="form.expire_date" class="form-input" :disabled="!enabled.expire_date" @change="form.expire_disambiguation = ''" @click="openDatePicker">
            <template v-if="enabled.expire_date && form.expire_date">
              <label class="form-group">
                <span class="form-label">{{ trans.expireClockTime }}</span>
                <input type="time" step="1" v-model="form.expire_time" class="form-input" @input="form.expire_disambiguation = ''">
              </label>
              <div class="form-group">
                <label class="form-label" for="batch-expiry-zone">{{ trans.expireProviderZone }}</label>
                <NotificationTimezoneInput id="batch-expiry-zone" :model-value="form.expire_timezone" :label="trans.expireProviderZone" @update:model-value="form.expire_timezone = $event.trim(); form.expire_disambiguation = ''" />
              </div>
              <label v-if="ambiguousExpiry" class="form-group">
                <span class="form-label">{{ trans.expireRepeatedTime }}</span>
                <select v-model="form.expire_disambiguation" class="form-select">
                  <option disabled value="">{{ trans.expireChooseOccurrence }}</option>
                  <option value="earlier">{{ trans.expireEarlierOccurrence }}</option>
                  <option value="later">{{ trans.expireLaterOccurrence }}</option>
                </select>
              </label>
            </template>
          </BatchEditField>
          <BatchEditField :enabled="enabled.auto_renewal" :label="trans.autoRenewal" @toggle="toggleField('auto_renewal', $event)">
            <select v-model="form.auto_renewal" class="form-select" :disabled="!enabled.auto_renewal">
              <option :value="true">{{ trans.enabled }}</option>
              <option :value="false">{{ trans.disabled }}</option>
            </select>
          </BatchEditField>
        </div>

        <div class="batch-edit-section">
          <div class="section-subtitle">{{ trans.monthlyTraffic }}</div>
          <BatchEditField :enabled="enabled.traffic_limit" :label="`${trans.trafficLimit} (GB)`" @toggle="toggleField('traffic_limit', $event)">
            <input type="number" v-model="form.traffic_limit" class="form-input" :disabled="!enabled.traffic_limit" min="0" step="1">
          </BatchEditField>
          <BatchEditField :enabled="enabled.traffic_calc_type" :label="trans.trafficCalcType" @toggle="toggleField('traffic_calc_type', $event)">
            <select v-model="form.traffic_calc_type" class="form-select" :disabled="!enabled.traffic_calc_type">
              <option value="total">{{ trans.trafficCalcTotal }}</option>
              <option value="ul">{{ trans.trafficCalcUl }}</option>
              <option value="dl">{{ trans.trafficCalcDl }}</option>
              <option value="max">{{ trans.trafficCalcMax }}</option>
            </select>
          </BatchEditField>
          <BatchEditField :enabled="enabled.reset_day" :label="trans.trafficRecurrenceMode" @toggle="toggleField('reset_day', $event)">
            <select v-model="form.traffic_recurrence_mode" name="batch_traffic_recurrence_mode" class="form-select" :disabled="!enabled.reset_day" @change="changeTrafficMode">
              <option disabled value="">{{ trans.trafficRecurrenceMode }}</option>
              <option value="never">{{ trans.trafficRecurrenceNever }}</option>
              <option value="once">{{ trans.trafficRecurrenceOnce }}</option>
              <option value="days">{{ trans.trafficRecurrenceDays }}</option>
              <option value="months">{{ trans.trafficRecurrenceMonths }}</option>
              <option value="expiry">{{ trans.trafficRecurrenceExpiry }}</option>
            </select>
            <template v-if="enabled.reset_day && ['once','days','months'].includes(form.traffic_recurrence_mode)">
              <div v-if="form.traffic_recurrence_mode !== 'once'" class="form-group">
                <label class="form-label" for="batch-traffic-interval">{{ trans.trafficRecurrenceInterval }}</label>
                <SuggestionInput id="batch-traffic-interval" :label="trans.trafficRecurrenceInterval" type="number" min="1" step="1"
                  :max="form.traffic_recurrence_mode === 'days' ? 36500 : 1200" :presets="form.traffic_recurrence_mode === 'days' ? [7,30,60,90,365] : [1,3,6,12,24,36]"
                  :model-value="form.traffic_recurrence_interval" @update:model-value="form.traffic_recurrence_interval = $event === '' ? '' : Number($event)" />
              </div>
              <label class="form-group">
                <span class="form-label">{{ trans.trafficRecurrenceFirst }}</span>
                <input type="date" name="batch_traffic_date" v-model="form.traffic_recurrence_date" class="form-input" @change="form.traffic_recurrence_choice = ''" @click="openDatePicker">
              </label>
              <label class="form-group">
                <span class="form-label">{{ trans.trafficResetClock }}</span>
                <input type="time" name="batch_traffic_time" step="1" v-model="form.traffic_recurrence_clock" class="form-input" @input="form.traffic_recurrence_choice = ''">
              </label>
              <div class="form-group">
                <label class="form-label" for="batch-traffic-zone">{{ trans.trafficResetTimezone }}</label>
                <NotificationTimezoneInput id="batch-traffic-zone" :model-value="form.traffic_recurrence_zone" :label="trans.trafficResetTimezone" @update:model-value="form.traffic_recurrence_zone = $event.trim(); form.traffic_recurrence_choice = ''" />
              </div>
              <label v-if="ambiguousTraffic" class="form-group">
                <span class="form-label">{{ trans.expireRepeatedTime }}</span>
                <select v-model="form.traffic_recurrence_choice" class="form-select">
                  <option disabled value="">{{ trans.expireChooseOccurrence }}</option>
                  <option value="earlier">{{ trans.expireEarlierOccurrence }}</option>
                  <option value="later">{{ trans.expireLaterOccurrence }}</option>
                </select>
              </label>
              <p class="text-muted text-sm">{{ trans.trafficRecurrenceHint }}</p>
            </template>
            <p v-if="enabled.reset_day && form.traffic_recurrence_mode === 'expiry'" class="text-muted text-sm">{{ trans.trafficRecurrenceExpiryBatch }}</p>
          </BatchEditField>
          <BatchEditField :enabled="enabled.traffic_alert_percent" :label="`${trans.trafficAlertPercent} (%)`" @toggle="toggleField('traffic_alert_percent', $event)">
            <input type="number" v-model="form.traffic_alert_percent" class="form-input" :disabled="!enabled.traffic_alert_percent" min="0" max="100" step="1">
          </BatchEditField>
          <BatchEditField :enabled="enabled.rx_correction" :label="`${trans.rxCorrection} (GB)`" @toggle="toggleField('rx_correction', $event)">
            <input type="number" v-model="form.rx_correction" class="form-input" :disabled="!enabled.rx_correction" min="0" step="0.1">
          </BatchEditField>
          <BatchEditField :enabled="enabled.tx_correction" :label="`${trans.txCorrection} (GB)`" @toggle="toggleField('tx_correction', $event)">
            <input type="number" v-model="form.tx_correction" class="form-input" :disabled="!enabled.tx_correction" min="0" step="0.1">
          </BatchEditField>
        </div>

        <div class="batch-edit-section">
          <div class="section-subtitle">{{ trans.editConf }}</div>
          <BatchEditField :enabled="enabled.collect_interval" :label="trans.collectInterval" @toggle="toggleField('collect_interval', $event)">
            <select v-model="form.collect_interval" class="form-select" :disabled="!enabled.collect_interval">
              <option :value="0">0</option>
              <option :value="1">1</option>
              <option :value="2">2</option>
              <option :value="5">5</option>
              <option :value="10">10</option>
            </select>
          </BatchEditField>
          <BatchEditField :enabled="enabled.report_interval" :label="trans.reportInterval" @toggle="toggleField('report_interval', $event)">
            <select v-model="form.report_interval" class="form-select" :disabled="!enabled.report_interval">
              <option :value="30">30</option>
              <option :value="60">60</option>
              <option :value="120">120</option>
              <option :value="180">180</option>
            </select>
          </BatchEditField>
          <BatchEditField :enabled="enabled.connection_mode" :label="trans.connectionMode" @toggle="toggleField('connection_mode', $event)">
            <select v-model="form.connection_mode" class="form-select" :disabled="!enabled.connection_mode || !isWssReportEnabled">
              <option value="auto">{{ trans.connectionModeAuto }}</option>
              <option value="http">{{ trans.connectionModeHttp }}</option>
            </select>
          </BatchEditField>
          <BatchEditField v-if="isWssReportEnabled && form.connection_mode === 'auto'" :enabled="enabled.wss_report_interval" :label="trans.wssReportInterval" @toggle="toggleField('wss_report_interval', $event)">
            <select v-model="form.wss_report_interval" class="form-select" :disabled="!enabled.wss_report_interval">
              <option v-for="second in 5" :key="second" :value="second">{{ second }}</option>
            </select>
          </BatchEditField>
          <BatchEditField :enabled="enabled.interface" :label="trans.networkInterface" @toggle="toggleField('interface', $event)">
            <input type="text" v-model.trim="form.interface" class="form-input" :disabled="!enabled.interface" placeholder="eth0">
          </BatchEditField>
        </div>

        <div class="batch-edit-section">
          <div class="section-subtitle">{{ trans.displayOptions }}</div>
          <BatchEditField :enabled="enabled.auto_update" :label="trans.autoUpdate" @toggle="toggleField('auto_update', $event)">
            <select v-model="form.auto_update" class="form-select" :disabled="!enabled.auto_update">
              <option :value="true">{{ trans.enabled }}</option>
              <option :value="false">{{ trans.disabled }}</option>
            </select>
          </BatchEditField>
          <BatchEditField :enabled="enabled.is_hidden" :label="trans.hideFromPublic" @toggle="toggleField('is_hidden', $event)">
            <select v-model="form.is_hidden" class="form-select" :disabled="!enabled.is_hidden">
              <option :value="true">{{ trans.enabled }}</option>
              <option :value="false">{{ trans.disabled }}</option>
            </select>
          </BatchEditField>
          <BatchEditField :enabled="enabled.offline_notify_disabled" :label="trans.disableOfflineNotify" @toggle="toggleField('offline_notify_disabled', $event)">
            <select v-model="form.offline_notify_disabled" class="form-select" :disabled="!enabled.offline_notify_disabled">
              <option :value="true">{{ trans.enabled }}</option>
              <option :value="false">{{ trans.disabled }}</option>
            </select>
          </BatchEditField>
        </div>
      </div>

      <div class="modal-footer flex-justify-between">
        <button @click="$emit('save')" class="btn btn-primary" :disabled="!hasEnabledFields">{{ saving ? trans.saving : trans.save }}</button>
        <button @click="$emit('close')" class="btn">{{ trans.cancel }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import SuggestionInput from './SuggestionInput.vue'
import NotificationTimezoneInput from './NotificationTimezoneInput.vue'
import { parseExpiryWallTime } from '../../../../shared/expiry-schedule.js'
import BatchEditField from './BatchEditField.vue'
import { currentLang } from '../../../utils/i18n.js'
import { BILLING_CYCLES, CURRENCY_OPTIONS, getLocalizedOptionField } from '../../../utils/server.js'

const form = defineModel('form', { type: Object, required: true })
const enabled = defineModel('enabled', { type: Object, required: true })
function isAmbiguous(date, clock, zone) {
  const wall = `${date}T${clock}`
  const a = parseExpiryWallTime(wall, zone, 'earlier')
  const b = parseExpiryWallTime(wall, zone, 'later')
  return Boolean(a && b && a.expire_at_ms !== b.expire_at_ms)
}
const ambiguousExpiry = computed(() => isAmbiguous(form.value.expire_date, form.value.expire_time, form.value.expire_timezone))
const ambiguousTraffic = computed(() => isAmbiguous(form.value.traffic_recurrence_date, form.value.traffic_recurrence_clock, form.value.traffic_recurrence_zone))
function changeTrafficMode() {
  form.value.traffic_recurrence_interval = form.value.traffic_recurrence_mode === 'days' ? 30 : 1
}

defineProps({
  trans: { type: Object, required: true },
  show: { type: Boolean, default: false },
  selectedCount: { type: Number, default: 0 },
  isWssReportEnabled: { type: Boolean, default: false },
  saving: { type: Boolean, default: false }
})

defineEmits(['save', 'close'])

const billingCycleOptions = BILLING_CYCLES
const currencyOptions = CURRENCY_OPTIONS
const currencySelectOptions = computed(() => {
  const currentCurrency = String(form.value.currency || '').trim()
  if (!currentCurrency || currencyOptions.some(item => item.symbol === currentCurrency)) {
    return currencyOptions
  }
  return [
    { symbol: currentCurrency, nameZh: currentCurrency, nameEn: currentCurrency },
    ...currencyOptions
  ]
})

const cycleLabel = (item) => getLocalizedOptionField(item, 'label', currentLang.value)
const currencyLabel = (item) => `${item.symbol} ${getLocalizedOptionField(item, 'name', currentLang.value)}`

const hasEnabledFields = computed(() => Object.values(enabled.value).some(Boolean))

const toggleField = (field, checked) => {
  enabled.value[field] = checked
}

const openDatePicker = (event) => {
  const input = event?.currentTarget
  if (typeof input?.showPicker !== 'function') return
  try {
    input.showPicker()
  } catch (_) {}
}

</script>
