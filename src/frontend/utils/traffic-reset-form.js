export const DEFAULT_TRAFFIC_BILLING_ZONE = 'Asia/Shanghai'

export function trafficBillingZone(savedRuleZone, savedLegacyZone) {
  return savedRuleZone || savedLegacyZone || DEFAULT_TRAFFIC_BILLING_ZONE
}

// A form's preset is not a migration of an old implicit Agent-local schedule.
export function isUnchangedLegacyTrafficReset(form, mode = form.traffic_recurrence_mode) {
  const old = form.traffic_recurrence_legacy
  const clock = String(form.traffic_recurrence_clock || '')
  const normalizedClock = clock.length === 5 ? clock + ':00' : clock
  return old?.day > 0 && mode === 'months' && Number(form.traffic_recurrence_interval) === 1 &&
    !form.traffic_recurrence_date && normalizedClock === old.clock &&
    trafficBillingZone(form.traffic_recurrence_zone) === trafficBillingZone(old.zone)
}
