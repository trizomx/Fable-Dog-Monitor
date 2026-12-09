// Read-side compatibility adapter: keep legacy storage and the original Agent
// descriptor intact. Filter only the public projection of the eight old slots.
import { isDisabledProbeMetric } from '../../utils/metrics.js';

const SLOT_KEYS = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'];
const configField = slot => slot.startsWith('node_') ? slot : `custom_${slot}`;
const explicitOff = value => value === 0 || value === '0';
const isUnset = value => value === undefined || value === null || value === '';
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const comparableTime = value => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? (n < 1e10 ? n * 1000 : n) : 0;
};

export function configuredOffSlots(server, settings) {
  return SLOT_KEYS.filter(slot => {
    const key = configField(slot);
    const value = server?.[key];
    return explicitOff(isUnset(value) ? settings?.[key] : value);
  });
}

export function disabledLegacySlots(server, settings, latest, updates = []) {
  const mask = new Set(configuredOffSlots(server, settings));
  // Prefer the newest actual envelope, not a transient null (which is timeout)
  // or a stale false in persisted metrics after the next successful report.
  let metrics = latest;
  let timestamp = comparableTime(latest?.timestamp);
  for (const update of updates) {
    for (const sample of update?.samples || []) {
      const seen = comparableTime(sample.ts ?? sample.timestamp ?? update.reportTs);
      if (seen >= timestamp) {
        timestamp = seen;
        metrics = sample.data || sample.payload || sample.metrics || metrics;
      }
    }
  }
  for (const slot of SLOT_KEYS) {
    if (isDisabledProbeMetric(metrics?.[`ping_${slot}`]) || isDisabledProbeMetric(metrics?.[`loss_${slot}`])) {
      mask.add(slot);
    }
  }
  return [...mask];
}

function projectMetrics(metrics, slots, drop = false) {
  if (!isRecord(metrics) || slots.length === 0) return metrics;
  const copy = { ...metrics };
  for (const slot of slots) {
    for (const prefix of ['ping_', 'loss_']) {
      const field = prefix + slot;
      if (drop) delete copy[field];
      else copy[field] = false; // existing, backwards-compatible disabled indicator
    }
  }
  return copy;
}

export function projectLegacyLiveUpdates(updates, masks) {
  return updates.map(update => {
    const slots = masks.get(String(update.serverId));
    if (!slots?.length) return update;
    return { ...update, samples: update.samples.map(sample => {
      const copy = { ...sample };
      for (const key of ['data', 'payload', 'metrics']) {
        if (isRecord(copy[key])) copy[key] = projectMetrics(copy[key], slots);
      }
      return copy;
    }) };
  });
}

export function projectLegacyServer(server, slots) {
  if (!slots.length) return server;
  const projected = projectMetrics(server, slots);
  for (const metric of ['ping', 'loss']) {
    if (!Array.isArray(server[metric])) continue;
    projected[metric] = server[metric].map(row => {
      const copy = { ...row };
      for (const slot of slots) delete copy[slot];
      return copy;
    }).filter(row => Object.keys(row).some(key => key !== 'ts'));
  }
  return projected;
}

// Apply the last known explicit configuration to live browser frames until
// the next REST refresh. Inferred disablement is not sticky: a live sample may resume.
export function projectConfiguredLegacyLive(metrics, slots) {
  return Array.isArray(slots) ? projectMetrics(metrics, slots.filter(slot => SLOT_KEYS.includes(slot))) : metrics;
}

export function projectLegacyHistory(rows, slots) {
  return Array.isArray(rows) ? rows.map(row => projectMetrics(row, slots, true)) : rows;
}
