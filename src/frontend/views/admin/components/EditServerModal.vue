<template>
  <div id="editModal" class="modal-overlay" :class="{ active: show }">
    <div class="modal-dialog edit-server-modal" role="dialog" aria-modal="true"
      :aria-label="currentServerName || trans.edit" tabindex="-1">
      <div class="modal-header">
        <div class="modal-title">{{ currentServerName }}</div>
        <button class="modal-close" @click="$emit('close')">×</button>
      </div>
      <input type="hidden" v-model="editForm.id">

      <div class="form-row">
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.hostnameLabel }} <span class="required">*</span></label>
          <input type="text" name="edit_node_label" autocomplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" data-form-type="other" v-model="editForm.name" class="form-input" placeholder="e.g. My Server">
        </div>

        <div class="form-group flex-1">
          <label class="form-label">{{ trans.groupName }}</label>
          <input type="text" name="edit_server_group" autocomplete="off" v-model="editForm.server_group" class="form-input" placeholder="e.g. US VPS">
        </div>
      </div>
      <div class="form-row">
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.tags }}</label>
          <input type="text" name="edit_tags" autocomplete="off" v-model="editForm.tags" class="form-input" :placeholder="trans.tagsPlaceholder">
        </div>

        <div class="form-group flex-1">
          <label class="form-label">{{ trans.region }} CN/US/GB</label>
          <input type="text" name="edit_region" autocomplete="off" v-model.trim="editForm.region" class="form-input" :placeholder="trans.regionPlaceholder">
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">{{ trans.note }}</label>
        <textarea name="edit_note" autocomplete="off" v-model="editForm.note" class="form-textarea" rows="2" :placeholder="trans.notePlaceholder"></textarea>
      </div>

      <div class="form-row mobile-two-row">
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.currency }}</label>
          <select v-model="editForm.currency" class="form-select">
            <option v-for="item in currencySelectOptions" :key="item.symbol" :value="item.symbol">{{ currencyLabel(item) }}</option>
          </select>
        </div>

        <div class="form-group flex-1">
          <label class="form-label">{{ trans.price }}</label>
          <input type="text" name="edit_price" autocomplete="off" inputmode="decimal" v-model="editForm.price" class="form-input" placeholder="40.00" @blur="normalizePriceInput">
        </div>

        <div class="form-group flex-1">
          <label class="form-label">{{ trans.billingCycle }}</label>
          <select v-model="editForm.billing_cycle" class="form-select">
            <option v-for="item in billingCycleOptions" :key="item.value" :value="item.value">{{ cycleLabel(item) }}</option>
          </select>
        </div>

        <div class="form-group flex-1">
          <div class="manual-renewal-heading">
            <label class="form-label" for="edit-expire-date">{{ trans.expirationDate }}</label>
            <ManualRenewalBadge :record="editForm.manual_renewal" :trans="trans" />
          </div>
          <input type="date" id="edit-expire-date" name="edit_expire_date" autocomplete="off" v-model="editForm.expire_date" class="form-input" @change="markExpiryEdited" @click="openDatePicker">
        </div>
      </div>

      <div v-if="editForm.expire_date" class="form-row mobile-two-row">
        <label class="form-group flex-1">
          <span class="form-label">{{ trans.expireClockTime }}</span>
          <input type="time" step="1" name="edit_expire_time" v-model="editForm.expire_time" class="form-input" @input="markExpiryEdited">
        </label>
        <div class="form-group flex-1">
          <label for="fable-expiry-zone" class="form-label">{{ trans.expireProviderZone }}</label>
          <NotificationTimezoneInput id="fable-expiry-zone" :model-value="editForm.expire_timezone" :zones="expiryZones" :label="trans.expireProviderZone" @update:model-value="changeExpiryTimezone" />
        </div>
        <label v-if="ambiguousExpiry" class="form-group flex-1">
          <span class="form-label">{{ trans.expireRepeatedTime }}</span>
          <select v-model="editForm.expire_disambiguation" class="form-select">
            <option disabled value="">{{ trans.expireChooseOccurrence }}</option>
            <option value="earlier">{{ trans.expireEarlierOccurrence }}</option>
            <option value="later">{{ trans.expireLaterOccurrence }}</option>
          </select>
        </label>
      </div>

      <div v-if="!manualPanel" class="manual-renewal-actions manual-renewal-start">
        <button type="button" name="manual_renewal_open" class="btn" :disabled="manualSaving" @click="openManualRenewal">{{ trans.manualRenewalAction }}</button>
      </div>
      <section v-if="manualPanel || editForm.manual_renewal" class="manual-renewal-box" aria-labelledby="manual-renewal-title">
        <div class="manual-renewal-heading">
          <strong id="manual-renewal-title">{{ trans.manualRenewalRecord }}</strong>
          <button v-if="editForm.manual_renewal?.can_undo && manualPanel !== 'undo'" type="button" name="manual_renewal_undo" class="btn" :disabled="manualSaving" @click="manualPanel = 'undo'">{{ trans.manualRenewalUndo }}</button>
        </div>
        <template v-if="manualPanel === 'record'">
          <p class="text-muted text-sm">{{ trans.manualRenewalHint }}</p>
          <label class="form-group">
            <span class="form-label">{{ trans.manualRenewalPeriod }}</span>
            <select name="manual_renewal_period" v-model="manualPeriod" class="form-select" :disabled="manualSaving" @change="applyManualPeriod">
              <option value="custom">{{ trans.manualRenewalCustom }}</option>
              <option value="month" :disabled="!manualPresets.month">{{ trans.manualRenewalMonth }}</option>
              <option value="days" :disabled="!manualPresets.days">{{ trans.manualRenewalDays }}</option>
              <option v-for="cycle in billingCycleOptions.slice(1)" :key="cycle.value" :value="cycle.value" :disabled="!manualPresets[cycle.value]">
                {{ cycleLabel(cycle) }}
              </option>
            </select>
          </label>
          <fieldset class="form-row mobile-two-row manual-renewal-fields" :disabled="manualPeriod !== 'custom' || manualSaving">
            <label class="form-group flex-1">
              <span class="form-label">{{ trans.manualRenewalNewExpiry }}</span>
              <input name="manual_renewal_date" type="date" v-model="manualDraft.date" class="form-input" @change="manualDraft.choice = ''" @click="openDatePicker">
            </label>
            <label class="form-group flex-1">
              <span class="form-label">{{ trans.expireClockTime }}</span>
              <input name="manual_renewal_time" type="time" step="1" v-model="manualDraft.clock" class="form-input" @input="manualDraft.choice = ''">
            </label>
            <div class="form-group flex-1">
              <label for="manual-renewal-zone" class="form-label">{{ trans.expireProviderZone }}</label>
              <NotificationTimezoneInput id="manual-renewal-zone" :model-value="manualDraft.zone" :zones="expiryZones" :label="trans.expireProviderZone" @update:model-value="manualDraft.zone = $event.trim(); manualDraft.choice = ''" />
            </div>
            <label v-if="ambiguousManualRenewal" class="form-group flex-1">
              <span class="form-label">{{ trans.expireRepeatedTime }}</span>
              <select v-model="manualDraft.choice" class="form-select">
                <option disabled value="">{{ trans.expireChooseOccurrence }}</option>
                <option value="earlier">{{ trans.expireEarlierOccurrence }}</option>
                <option value="later">{{ trans.expireLaterOccurrence }}</option>
              </select>
            </label>
          </fieldset>
          <p class="manual-renewal-preview text-sm" aria-live="polite">
            <strong>{{ trans.manualRenewalExpected }}</strong>
            <output>{{ manualExpiry ? formatServerExpiry(manualExpiry) : '—' }}</output>
          </p>
          <p v-if="manualExpiry && !manualDraftValid" class="text-muted text-sm">{{ trans.manualRenewalFuture }}</p>
          <div class="manual-renewal-actions">
            <button type="button" class="btn" :disabled="manualSaving" @click="manualPanel = ''">{{ trans.cancel }}</button>
            <button type="button" name="manual_renewal_save" class="btn btn-primary" :disabled="manualSaving || !manualDraftValid" @click="emitManualRenewal">{{ trans.manualRenewalSave }}</button>
          </div>
        </template>
        <template v-else-if="manualPanel === 'undo'">
          <p class="text-muted text-sm">{{ trans.manualRenewalUndoHint }}</p>
          <div class="manual-renewal-actions">
            <button type="button" class="btn" :disabled="manualSaving" @click="manualPanel = ''">{{ trans.cancel }}</button>
            <button type="button" name="manual_renewal_confirm_undo" class="btn btn-primary" :disabled="manualSaving || !editForm.manual_renewal?.can_undo" @click="$emit('undo-renewal', editForm.manual_renewal.id)">{{ trans.manualRenewalUndo }}</button>
          </div>
        </template>
        <p v-else class="text-muted text-sm">{{ editForm.manual_renewal?.can_undo ? trans.manualRenewalSaved : trans.manualRenewalConflict }}</p>
      </section>

      <div class="form-row mobile-two-row">
        <label class="form-group flex-1 renewal-rule-field">
          <span class="form-label">{{ trans.renewalRule }} <HelpTooltip :text="trans.renewalRuleHint" /></span>
          <select name="renewal_mode" :value="editForm.renewal_mode || 'legacy'" class="form-select" @change="changeRenewalRule">
            <option value="legacy">{{ trans.renewalLegacy }}</option>
            <option value="manual">{{ trans.renewalManual }}</option>
            <option value="days">{{ trans.renewalDays }}</option>
            <option value="months">{{ trans.renewalMonths }}</option>
          </select>
        </label>
        <div v-if="['days','months'].includes(editForm.renewal_mode)" class="form-group flex-1">
          <label for="fable-renewal-interval" class="form-label">{{ editForm.renewal_mode === 'days' ? trans.renewalIntervalDays : trans.renewalIntervalMonths }}</label>
          <SuggestionInput v-if="editForm.renewal_mode === 'months'" id="fable-renewal-interval" name="renewal_interval" type="number"
            min="1" max="1200" step="1" :label="trans.renewalIntervalMonths" :presets="[1,3,6,12,24,36,48,60]"
            :model-value="editForm.renewal_interval" @update:model-value="editForm.renewal_interval = $event === '' ? '' : Number($event)" />
          <input v-else id="fable-renewal-interval" name="renewal_interval" v-model.number="editForm.renewal_interval" type="number" min="1" max="36500" step="1" class="form-input">
        </div>
        <label v-if="editForm.renewal_mode === 'months'" class="form-group flex-1">
          <span class="form-label">{{ trans.renewalMonthDay }}</span>
          <input name="renewal_day" v-model.number="editForm.renewal_day" type="number" min="1" max="31" step="1" :placeholder="trans.renewalFromExpiryDay" class="form-input">
        </label>
      </div>
      <div class="form-row">
        <div class="checkbox-item renewal-summary">
          <label class="renewal-summary-control">
            <input type="checkbox" name="edit_auto_renewal"
              :checked="editForm.renewal_mode !== 'manual' && editForm.auto_renewal" :disabled="editForm.renewal_mode === 'manual'"
              @change="editForm.auto_renewal = $event.target.checked">
            <b>{{ trans.autoRenewal }}</b>
          </label>
          <p v-if="renewalPreview" class="renewal-summary-preview text-muted text-sm">{{ trans.renewalPreview }}：{{ renewalPreview }}</p>
        </div>
      </div>

      <div class="form-row mobile-two-row">
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.trafficLimit }} (GB)</label>
          <input type="number" name="edit_traffic_limit" autocomplete="off" v-model="editForm.traffic_limit" class="form-input" placeholder="e.g. 1000" min="0" step="1">
        </div>
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.trafficCalcType }}</label>
          <select v-model="editForm.traffic_calc_type" class="form-select">
            <option value="total">{{ trans.trafficCalcTotal }}</option>
            <option value="ul">{{ trans.trafficCalcUl }}</option>
            <option value="dl">{{ trans.trafficCalcDl }}</option>
            <option value="max">{{ trans.trafficCalcMax }}</option>
          </select>
        </div>
        <div class="form-group flex-1">
          <label class="form-label">
            {{ trans.trafficAlertPercent }} (%)
            <HelpTooltip :text="trans.trafficAlertPercentTip" />
          </label>
          <input type="number" name="edit_traffic_alert_percent" autocomplete="off" v-model="editForm.traffic_alert_percent" class="form-input" min="0" max="100" step="1">
        </div>
      </div>

      <div class="form-row mobile-two-row">
        <label class="form-group flex-1">
          <span class="form-label">{{ trans.trafficRecurrenceMode }}</span>
          <select v-model="editForm.traffic_recurrence_mode" name="traffic_recurrence_mode" class="form-select" @change="changeTrafficRecurrenceMode">
            <option value="never">{{ trans.trafficRecurrenceNever }}</option>
            <option value="once">{{ trans.trafficRecurrenceOnce }}</option>
            <option value="days">{{ trans.trafficRecurrenceDays }}</option>
            <option value="months">{{ trans.trafficRecurrenceMonths }}</option>
            <option value="expiry">{{ trans.trafficRecurrenceExpiry }}</option>
          </select>
        </label>
        <div v-if="usingTrafficRecurrence && editForm.traffic_recurrence_mode !== 'once'" class="form-group flex-1">
          <label for="fable-traffic-recurrence-every" class="form-label">{{ trans.trafficRecurrenceInterval }}</label>
          <SuggestionInput id="fable-traffic-recurrence-every" name="traffic_recurrence_interval" type="number" min="1" step="1"
            :max="editForm.traffic_recurrence_mode === 'days' ? 36500 : 1200" :label="trans.trafficRecurrenceInterval"
            :presets="editForm.traffic_recurrence_mode === 'days' ? [7,30,60,90,365] : [1,3,6,12,24,36]"
            :model-value="editForm.traffic_recurrence_interval" @update:model-value="editForm.traffic_recurrence_interval = $event === '' ? '' : Number($event)" />
        </div>
      </div>
      <div v-if="usingTrafficRecurrence" class="form-row mobile-two-row">
        <label class="form-group flex-1">
          <span class="form-label">{{ trans.trafficRecurrenceFirst }}</span>
          <input v-model="editForm.traffic_recurrence_date" name="traffic_recurrence_date" type="date" class="form-input" @click="openDatePicker">
        </label>
        <label class="form-group flex-1">
          <span class="form-label">{{ trans.trafficResetClock }}</span>
          <input v-model="editForm.traffic_recurrence_clock" name="traffic_recurrence_clock" type="time" step="1" class="form-input">
        </label>
        <div class="form-group flex-1">
          <label for="fable-traffic-recurrence-zone" class="form-label">{{ trans.trafficResetTimezone }}</label>
          <NotificationTimezoneInput id="fable-traffic-recurrence-zone" v-model.trim="editForm.traffic_recurrence_zone" :zones="expiryZones" :label="trans.trafficResetTimezone" :placeholder="unmodifiedTrafficRecurrence && !editForm.traffic_recurrence_zone ? trans.trafficLegacyServerTime : 'Asia/Shanghai'" />
        </div>
        <label v-if="ambiguousTrafficFirst" class="form-group flex-1">
          <span class="form-label">{{ trans.expireRepeatedTime }}</span>
          <select v-model="editForm.traffic_recurrence_choice" class="form-select">
            <option disabled value="">{{ trans.expireChooseOccurrence }}</option>
            <option value="earlier">{{ trans.expireEarlierOccurrence }}</option>
            <option value="later">{{ trans.expireLaterOccurrence }}</option>
          </select>
        </label>
      </div>
      <p v-if="editForm.traffic_recurrence_mode === 'expiry'" class="text-muted text-sm">
        {{ trafficFollowPreview ? trans.trafficRecurrenceExpiryPoint.replace('{time}',trafficFollowPreview) : trans.trafficRecurrenceExpiryWaiting }}
      </p>
      <p v-else-if="unmodifiedTrafficRecurrence" class="text-muted text-sm">{{ trans.trafficLegacyLocalClock.replace('{day}',editForm.traffic_recurrence_legacy.day).replace('{zone}', editForm.traffic_recurrence_legacy.zone || trans.trafficLegacyServerTime) }}</p>
      <p v-else-if="usingTrafficRecurrence" class="text-muted text-sm">{{ trans.trafficRecurrenceHint }}</p>

      <div class="form-row mobile-two-row">
        <div class="form-group flex-1">
          <label class="form-label">
            {{ trans.collectInterval }}
            <HelpTooltip :text="trans.collectIntervalHint" />
          </label>
          <select v-model="editForm.collect_interval" class="form-select">
            <option :value="0">0</option>
            <option :value="1">1</option>
            <option :value="2">2</option>
            <option :value="5">5</option>
            <option :value="10">10</option>
          </select>
        </div>
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.reportInterval }}</label>
          <select v-model="editForm.report_interval" class="form-select">
            <option :value="30">30</option>
            <option :value="60">60</option>
            <option :value="120">120</option>
            <option :value="180">180</option>
          </select>
        </div>
        <div class="form-group flex-1">
          <label class="form-label">
            {{ trans.connectionMode }}
            <HelpTooltip v-if="!isWssReportEnabled" :text="trans.wssReportDisabledConnectionHint" />
          </label>
          <select v-model="editForm.connection_mode" class="form-select" :disabled="!isWssReportEnabled">
            <option value="auto">{{ trans.connectionModeAuto }}</option>
            <option value="http">{{ trans.connectionModeHttp }}</option>
          </select>
        </div>
        <div v-if="isWssReportEnabled && editForm.connection_mode === 'auto'" class="form-group flex-1">
          <label class="form-label">{{ trans.wssReportInterval }}</label>
          <select v-model="editForm.wss_report_interval" class="form-select">
            <option v-for="second in 5" :key="second" :value="second">{{ second }}</option>
          </select>
        </div>
      </div>

      <div class="form-row mobile-two-row">
        <div class="form-group flex-1">
          <label class="form-label">
            {{ trans.networkInterface }}
            <HelpTooltip :text="trans.networkInterfaceHint" />
          </label>
          <input type="text" name="edit_interface" autocomplete="off" v-model.trim="editForm.interface" class="form-input" placeholder="eth0">
        </div>
        <div class="form-group flex-1">
          <label class="form-label">
            {{ trans.rxCorrection }} (GB)
            <HelpTooltip :text="trans.correctionHint" />
          </label>
          <input type="number" name="edit_rx_correction" autocomplete="off" v-model="editForm.rx_correction" class="form-input" placeholder="0" min="0" step="0.1">
        </div>
        <div class="form-group flex-1">
          <label class="form-label">
            {{ trans.txCorrection }} (GB)
            <HelpTooltip :text="trans.correctionHint" />
          </label>
          <input type="number" name="edit_tx_correction" autocomplete="off" v-model="editForm.tx_correction" class="form-input" placeholder="0" min="0" step="0.1">
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <div class="checkbox-item no-margin">
            <input type="checkbox" :checked="editForm.auto_update" @change="handleAutoUpdateChange">
            <label>
              <b>{{ trans.autoUpdate }}</b>
            </label>
          </div>
        </div>

        <div class="form-group">
          <div class="checkbox-item no-margin">
            <input type="checkbox" v-model="editForm.is_hidden">
            <label>
              <b>{{ trans.hideFromPublic }}</b>
            </label>
          </div>
        </div>

        <div class="form-group">
          <label class="checkbox-item no-margin">
            <input type="checkbox" v-model="editForm.offline_history">
            <b>{{ trans.offlineHistoryEnabled || 'Offline history replay' }}</b>
          </label>
        </div>

        <div v-if="hasNodeNotificationOptions" class="form-group">
          <div class="checkbox-item no-margin">
            <input type="checkbox" v-model="editForm.offline_notify_disabled">
            <label>
              <b>{{ trans.disableOfflineNotify }}</b>
            </label>
          </div>
        </div>
      </div>
      <div class="modal-footer flex-justify-between">
        <button @click="$emit('save')" class="btn btn-primary">{{ trans.save }}</button>
        <button @click="$emit('close')" class="btn">{{ trans.cancel }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import ManualRenewalBadge from './ManualRenewalBadge.vue'
import NotificationTimezoneInput from './NotificationTimezoneInput.vue'
import SuggestionInput from './SuggestionInput.vue'
import HelpTooltip from '../../../components/HelpTooltip.vue'
import { currentLang } from '../../../utils/i18n.js'
import { manualRenewalPreset } from '../../../utils/manual-renewal.js'
import { expiryWallTime, formatServerExpiry, normalizeExpiryZone, parseExpiryWallTime, resolveExpiryWallTime } from '../../../../shared/expiry-schedule.js'
import { makeRenewalSchedule, nextRenewal, parseRenewalSchedule } from '../../../../features/renewal/schedule.js'
import { BILLING_CYCLES, CURRENCY_OPTIONS, getLocalizedOptionField, normalizePrice } from '../../../utils/server.js'

const editForm = defineModel('editForm', { type: Object, required: true })
const manualPanel = ref('')
const manualPeriod = ref('custom')
const manualDraft = ref({date:'',clock:'00:00:00',zone:'UTC',choice:''})
const manualWall = computed(() => `${manualDraft.value.date}T${manualDraft.value.clock}`)
const manualExpiry = computed(() => parseExpiryWallTime(manualWall.value,manualDraft.value.zone,manualDraft.value.choice))
const manualDraftValid = computed(() => !!manualExpiry.value && manualExpiry.value.expire_at_ms > Date.now())
const manualFallbackZone = computed(() => {
  const f = editForm.value
  const schedule = parseRenewalSchedule(f.renewal_original)
  return (schedule?.resume || schedule)?.zone || normalizeExpiryZone(f.traffic_follow_zone) ||
    normalizeExpiryZone(props.settings.expire_notification_timezone || props.settings.notification_timezone) || 'UTC'
})
const manualPresets = computed(() => Object.fromEntries(
  ['days', ...BILLING_CYCLES.map(cycle => cycle.value)].map(period => [
    period, manualRenewalPreset(editForm.value.original_expiry, period, manualFallbackZone.value)
  ])
))
function applyManualPeriod() {
  const preset = manualPresets.value[manualPeriod.value]
  if (preset) manualDraft.value = {...preset}
}
const ambiguousManualRenewal = computed(() => {
  const a=parseExpiryWallTime(manualWall.value,manualDraft.value.zone,'earlier')
  const b=parseExpiryWallTime(manualWall.value,manualDraft.value.zone,'later')
  return !!a && !!b && a.expire_at_ms!==b.expire_at_ms
})
watch(() => editForm.value.original_expiry, () => { manualPanel.value = '' })
function openManualRenewal() {
  if (manualPanel.value === 'record') { manualPanel.value = ''; return }
  const f = editForm.value
  const old=f.original_expiry || {}
  const wall=expiryWallTime(old.expire_at_ms,old.expire_timezone)
  manualPeriod.value='custom'
  manualDraft.value={date:'',clock:wall.slice(11) || '00:00:00',zone:old.expire_timezone || manualFallbackZone.value,choice:''}
  manualPanel.value='record'
}
function emitManualRenewal() {
  if (manualDraftValid.value) emit('record-renewal', {
    expire_at_local:manualWall.value,expire_timezone:manualDraft.value.zone,expire_disambiguation:manualDraft.value.choice
  })
}
const expiryZones = [...new Set(['UTC','Asia/Shanghai','Asia/Taipei','Asia/Tokyo','America/Los_Angeles',...(Intl.supportedValuesOf?.('timeZone') || [])])]
const usingTrafficRecurrence = computed(() => ['once','days','months'].includes(editForm.value.traffic_recurrence_mode))
const unmodifiedTrafficRecurrence = computed(() => {
  const f = editForm.value, old = f.traffic_recurrence_legacy
  const clock = f.traffic_recurrence_clock || ''
  return old?.day > 0 && f.traffic_recurrence_mode === 'months' && Number(f.traffic_recurrence_interval) === 1 &&
    !f.traffic_recurrence_date && (clock.length === 5 ? clock + ':00' : clock) === old.clock &&
    (f.traffic_recurrence_zone || '') === old.zone
})
const ambiguousTrafficFirst = computed(() => {
  const f = editForm.value
  const wall = `${f.traffic_recurrence_date}T${f.traffic_recurrence_clock}`
  const a = parseExpiryWallTime(wall,f.traffic_recurrence_zone,'earlier')
  const b = parseExpiryWallTime(wall,f.traffic_recurrence_zone,'later')
  return a && b && a.expire_at_ms !== b.expire_at_ms
})
function changeTrafficRecurrenceMode() {
  editForm.value.traffic_recurrence_interval = editForm.value.traffic_recurrence_mode === 'days' ? 30 : 1
  if (usingTrafficRecurrence.value && !editForm.value.traffic_recurrence_clock) editForm.value.traffic_recurrence_clock = '00:00:00'
  if (usingTrafficRecurrence.value && !editForm.value.traffic_recurrence_zone && !editForm.value.traffic_recurrence_legacy?.day) editForm.value.traffic_recurrence_zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}
const ambiguousExpiry = computed(() => {
  const f = editForm.value
  const wall = `${f.expire_date}T${f.expire_time}`
  const a = parseExpiryWallTime(wall,f.expire_timezone,'earlier')
  const b = parseExpiryWallTime(wall,f.expire_timezone,'later')
  return !!a && !!b && a.expire_at_ms !== b.expire_at_ms
})

const props = defineProps({
  trans: { type: Object, required: true },
  show: { type: Boolean, default: false },
  currentServerName: { type: String, default: '' },
  settings: { type: Object, required: true },
  manualSaving: {type:Boolean,default:false}
})

const billingCycleOptions = BILLING_CYCLES
const currencyOptions = CURRENCY_OPTIONS
const currencySelectOptions = computed(() => {
  const currentCurrency = String(editForm.value.currency || '').trim()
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

const normalizeTgNotifySetting = (value) => {
  if (value === true || value === 'true') return '5'
  if (value === false || value === 'false' || value === undefined || value === null || value === '') return '0'

  const minutes = Number(value)
  if (Number.isInteger(minutes) && (minutes === 0 || (minutes >= 2 && minutes <= 30))) {
    return String(minutes)
  }

  return '0'
}

const isOfflineNotifyEnabled = computed(() => normalizeTgNotifySetting(props.settings.tg_notify) !== '0')
const hasNodeNotificationOptions = computed(() => (
  !!props.settings.tg_bot_token &&
  isOfflineNotifyEnabled.value
))
const isWssReportEnabled = computed(() => props.settings.wss_report_enabled === true)

const normalizePriceInput = () => {
  editForm.value.price = normalizePrice(editForm.value.price)
}

const openDatePicker = (event) => {
  const input = event?.currentTarget
  if (typeof input?.showPicker !== 'function') return
  try {
    input.showPicker()
  } catch (_) {}
}

function markExpiryEdited() {
  editForm.value.expire_mode = editForm.value.expire_date ? 'precise' : 'date'
  editForm.value.expire_disambiguation = ''
}

function changeExpiryTimezone(value) {
  const zone = value.trim()
  if (zone !== editForm.value.expire_timezone) {
    editForm.value.expire_timezone = zone
    markExpiryEdited()
  }
}

function changeRenewalRule(event) {
  const next = event.target.value
  if (editForm.value.renewal_mode !== next) {
    editForm.value.renewal_mode = next
    if (next === 'days') editForm.value.renewal_interval = 30
    if (next === 'months') editForm.value.renewal_interval = 1
  }
}


const currentExpiryLabel = computed(() => {
  const f = editForm.value
  if (!f.expire_date) return ''
  if (f.expire_mode !== 'precise') return `${f.expire_date} 00:00:00`
  const expiry = parseExpiryWallTime(`${f.expire_date}T${f.expire_time}`, f.expire_timezone, f.expire_disambiguation)
  return expiry ? formatServerExpiry(expiry) : ''
})

const trafficFollowPreview = computed(() => {
  const f = editForm.value
  if (!f.expire_date) return ''
  if (f.expire_mode === 'precise') return currentExpiryLabel.value
  const paused = f.renewal_mode === 'manual' ? parseRenewalSchedule(f.renewal_original)?.resume : null
  const zone = (['days','months'].includes(f.renewal_mode) ? f.renewal_zone : paused?.zone) || f.traffic_follow_zone || 'UTC'
  const instant = resolveExpiryWallTime(`${f.expire_date}T00:00:00`,zone)
  return instant === null ? '' : `${expiryWallTime(instant,zone).replace('T',' ')} (${zone})`
})

const renewalPreview = computed(() => {
  const f = editForm.value
  if (!f.auto_renewal || !['days','months'].includes(f.renewal_mode) || !f.expire_date) return ''
  const explicit = f.expire_mode === 'precise'
  const zone = explicit ? f.expire_timezone : f.renewal_zone
  const instant = parseExpiryWallTime(`${f.expire_date}T${explicit ? f.expire_time : '12:00:00'}`,zone,explicit ? f.expire_disambiguation : 'earlier')
  if (!instant) return ''
  const current = explicit ? instant : {expire_date:f.expire_date,expire_at_ms:null,expire_timezone:null}
  const raw = makeRenewalSchedule({mode:f.renewal_mode, enabled:true, interval:f.renewal_interval,
    day:f.renewal_day === '' ? null : f.renewal_day, zone},current,f.original_expiry,f.renewal_original)
  const next = raw && nextRenewal(current,raw,instant.expire_at_ms)
  return next ? formatServerExpiry({...next,expire_timezone:explicit ? instant.expire_timezone : null}) : ''
})

watch(
  isWssReportEnabled,
  (enabled) => {
    if (!enabled) {
      editForm.value.connection_mode = 'http'
    }
  },
  { immediate: true }
)

const emit = defineEmits(['save', 'close', 'toggle-auto-update', 'record-renewal', 'undo-renewal'])

const handleAutoUpdateChange = (event) => {
  const nextValue = event.target.checked
  if (nextValue) {
    event.target.checked = false
  }
  emit('toggle-auto-update', nextValue)
}
</script>


<style scoped>
.renewal-rule-field {
  grid-column: 1 / -1;
}

#admin-content .renewal-summary {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 14px;
  cursor: default;
  background: var(--nz-card);
}

#admin-content .renewal-summary-control {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  flex: 0 0 auto;
}

.renewal-summary-preview {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>

<style scoped>
.manual-renewal-heading { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; min-height: 1.75rem; }
.manual-renewal-heading .form-label { margin: 0; }
.manual-renewal-heading .btn { margin-inline-start: auto; padding: .2rem .55rem; font-size: .75rem; min-height: auto; }
.manual-renewal-box { display: grid; gap: .55rem; padding: .7rem .8rem; margin-block: .5rem; border: 1px solid var(--border-color,currentColor); border-radius: .75rem; }
.manual-renewal-box p { margin: 0; }
.manual-renewal-fields { border: 0; padding: 0; min-width: 0; }
.manual-renewal-preview { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .35rem .75rem; }
.manual-renewal-actions { display: flex; justify-content: flex-end; gap: .5rem; }
.manual-renewal-start { margin-block: .3rem .65rem; }
.manual-renewal-start .btn { padding: .2rem .65rem; font-size: .75rem; }
</style>
