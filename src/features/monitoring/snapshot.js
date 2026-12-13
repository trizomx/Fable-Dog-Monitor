export const MONITOR_SNAPSHOT_ID = 'fable-monitor-hot-v1';
export const MAX_MONITOR_SNAPSHOT_NODES = 256;

export function monitorSnapshotStub(env) {
  const ns = env?.MONITOR_SNAPSHOT;
  return ns ? ns.get(ns.idFromName(MONITOR_SNAPSHOT_ID)) : null;
}

export class MonitorSnapshotUnavailable extends Error {}

export async function readMonitorFleet(context, ids) {
  if (!context || !ids.length) return new Map();
  try {
    const stub = monitorSnapshotStub(context.env);
    if (!stub) throw new Error('monitor snapshot binding unavailable');
    const response = await stub.fetch('https://monitor-snapshot.internal/read', {
      method:'POST',body:JSON.stringify({ nodes:[...new Set(ids)] }),signal:AbortSignal.timeout(2500)
    });
    if (!response.ok) throw new Error('monitor snapshot unavailable');
    const {nodes} = await response.json();
    if (!nodes || typeof nodes!=='object' || Array.isArray(nodes)) throw new Error('invalid monitor snapshot');
    // No direct per-node fallback here: an outage must not multiply calls.
    return new Map(Object.entries(nodes));
  } catch {
    throw new MonitorSnapshotUnavailable('monitor snapshot unavailable');
  }
}
