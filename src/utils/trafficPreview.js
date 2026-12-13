// Short in-memory plot feed only. It is never sent as current metrics and
// never written to D1 or Durable Object storage.
const STEP = 3_000;
const RETAIN = 300_000;
const PREVIEW = 45_000;
const CAP = 100;
const MAX_CLOCK_LEAD = 1_000;

function speed(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) && result >= 0 ? result : null;
}

export function hasTrafficPair(data) {
  const up = speed(data?.net_out_speed), down = speed(data?.net_in_speed);
  return up !== null && down !== null && Number.isFinite(up + down);
}

export class TrafficPreview {
  constructor(maxServers) {
    this.maxServers = maxServers;
    this.nodes = new Map();
    this.latest = new Map();
    this.adjusted = new Map();
    this.nextPrune = 0;
  }
  delete(id) {
    this.nodes.delete(String(id));
    this.latest.delete(String(id));
    this.adjusted.delete(String(id));
  }
  prune(now) {
    if (now < this.nextPrune) return;
    this.nextPrune = now + STEP;
    for (const [id, seen] of this.latest) if (seen < now - RETAIN) this.delete(id);
  }
  record(id, samples, now) {
    this.prune(now);
    id = String(id);
    const buckets = this.nodes.get(id) ?? new Map();
    const adjusted = this.adjusted.get(id) ?? new Set();
    for (const [bucket, row] of buckets) if (row[0] < now - RETAIN) { buckets.delete(bucket); adjusted.delete(bucket); }
    for (const sample of samples) {
      const reported = Number(sample?.ts);
      if (!Number.isSafeInteger(reported) || reported < now - RETAIN || reported > now + MAX_CLOCK_LEAD) continue;
      // A slightly fast Agent clock still gave us a real observation now.
      // Use the receipt time for the preview only, not for current/history metrics.
      const isAdjusted = reported > now;
      const at = isAdjusted ? now : reported;
      const data = sample?.data ?? sample?.payload ?? sample?.metrics;
      if (!data || typeof data !== 'object') continue;
      const up = speed(data.net_out_speed), down = speed(data.net_in_speed);
      const rates = sample?.trafficPairValid === false || up === null || down === null || !Number.isFinite(up + down) ? null : [up, down];
      const bucket = Math.floor(at / STEP);
      const previous = buckets.get(bucket);
      // Prefer a correctly dated rate, but never let an older rate hide a
      // later observation that explicitly had no complete traffic pair.
      const previousAdjusted = adjusted.has(bucket);
      const crossesMissingPair = previous && (Boolean(rates) !== (previous[1] !== null));
      if (!previous || (crossesMissingPair
          ? at > previous[0] || (at === previous[0] && !rates)
          : (previousAdjusted && !isAdjusted) || (previousAdjusted === isAdjusted && at >= previous[0]))) {
        buckets.set(bucket, rates ? [at, ...rates] : [at, null, null]);
        if (isAdjusted) adjusted.add(bucket);
        else adjusted.delete(bucket);
      }
    }
    if (!buckets.size) { this.delete(id); return; }
    if (buckets.size > CAP) {
      for (const bucket of [...buckets.keys()].sort((a,b)=>a-b).slice(0,-CAP)) {
        buckets.delete(bucket); adjusted.delete(bucket);
      }
    }
    this.delete(id);
    this.nodes.set(id,buckets);
    if (adjusted.size) this.adjusted.set(id,adjusted);
    this.latest.set(id, Math.max(...[...buckets.values()].map(row=>row[0])));
    while (this.nodes.size > this.maxServers) this.delete(this.nodes.keys().next().value);
  }
  read(ids, now) {
    this.prune(now);
    return ids.flatMap(serverId => {
      const node = this.nodes.get(String(serverId));
      if (!node) return [];
      const points = [...node.values()].filter(row=>row[0]>=now-PREVIEW&&row[0]<=now).sort((a,b)=>a[0]-b[0]);
      return points.length ? [{serverId:String(serverId),points}] : [];
    });
  }
}
