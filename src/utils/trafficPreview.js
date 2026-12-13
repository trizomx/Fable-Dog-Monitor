// Short in-memory plot feed only. It is never sent as current metrics and
// never written to D1 or Durable Object storage.
const STEP = 3_000;
const RETAIN = 300_000;
const PREVIEW = 45_000;
const CAP = 100;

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
    this.nextPrune = 0;
  }
  delete(id) {
    this.nodes.delete(String(id));
    this.latest.delete(String(id));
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
    for (const [bucket, row] of buckets) if (row[0] < now - RETAIN) buckets.delete(bucket);
    for (const sample of samples) {
      const at = Number(sample?.ts);
      if (!Number.isSafeInteger(at) || at < now - RETAIN || at > now) continue;
      const data = sample?.data ?? sample?.payload ?? sample?.metrics;
      if (!data || typeof data !== 'object') continue;
      const up = speed(data.net_out_speed), down = speed(data.net_in_speed);
      const rates = sample?.trafficPairValid === false || up === null || down === null || !Number.isFinite(up + down) ? null : [up, down];
      const bucket = Math.floor(at / STEP);
      const previous = buckets.get(bucket);
      if (!previous || at >= previous[0]) buckets.set(bucket, rates ? [at, ...rates] : [at, null, null]);
    }
    if (!buckets.size) { this.delete(id); return; }
    if (buckets.size > CAP) {
      for (const bucket of [...buckets.keys()].sort((a,b)=>a-b).slice(0,-CAP)) buckets.delete(bucket);
    }
    this.delete(id);
    this.nodes.set(id,buckets);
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
