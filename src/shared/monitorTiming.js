// Intervals are positive whole seconds. The signed-int ceiling is only a
// cross-platform serialization bound (about 68 years), not a UI limit.
export const MAX_MONITOR_INTERVAL_SECONDS = 2_147_483_647
export const LEGACY_MONITOR_MIN_INTERVAL_SECONDS = 60
export const LEGACY_MONITOR_MAX_INTERVAL_SECONDS = 86_400
export const MONITOR_INTERVAL_CAPABILITY_HEADER = 'X-Monitor-Interval-Schema'

export const validMonitorInterval = (seconds) => Number.isSafeInteger(seconds) &&
  seconds >= 1 && seconds <= MAX_MONITOR_INTERVAL_SECONDS
