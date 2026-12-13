import type { NezhaServer, TrafficPreviewPoint } from "@/types/nezha-api";
import type { TrafficSample } from "./link-traffic-feed";
import { trafficReport } from "./monitor-metrics";

export const HALO_SAMPLE_MS = 3_000;
export const HALO_FRESH_MS = 45_000;
export const HALO_VISIBLE_MS = 30_000 + 2_000; // Original chart retains a 2 s edge margin.
const plotHistoryMs = 90_000;
export type HaloReading = { at: number; until: number; speed: number };

// Use only the freshest authorized report of each member. A missing pair
// invalidates that member; history and synthetic points never refresh it.
export function haloTrafficReading(
	nodes: readonly (NezhaServer | undefined)[],
	partial: boolean,
	now = Date.now(),
): HaloReading | null {
	let at = 0, until = Infinity, speed = 0;
	for (const node of nodes) {
		const reports = node?.trafficReports;
		const current = reports ? [...reports].reverse().find(r => r.at <= now) : undefined;
		const observed = node?.trafficPreview?.filter(p => p[0] <= now);
		const newest = observed?.[observed.length - 1];
		let report = current ??
			(node && !node.trafficReports ? trafficReport(Date.parse(node.last_active), node.state) : undefined);
		if (newest && (!report || newest[0] > report.at || (
			newest[0] === report.at && (newest[1] === null || newest[2] === null)
		))) {
			report = { at: newest[0], rates: newest[1] === null || newest[2] === null
				? null : { up: newest[1], down: newest[2] } };
		}
		if (!node?.online || !report?.rates || !Number.isFinite(report.at) || report.at <= 0 ||
			report.at > now || report.at + HALO_FRESH_MS < now) {
			if (!partial) return null;
			continue;
		}
		at = Math.max(at, report.at);
		until = Math.min(until, report.at + HALO_FRESH_MS);
		speed += report.rates.up + report.rates.down;
	}
	return at && Number.isFinite(speed) ? { at, until, speed } : null;
}

// Rebuild only from authorized observations. Use each node's value as of
// each fixed grid time, never a newer value retroactively. A missing pair
// ends that member's contribution just as it does in the live feed.
export function haloPreviewSeed(
	nodes: readonly (NezhaServer | undefined)[],
	partial: boolean,
	now: number,
): TrafficSample[] {
	if (!nodes.some(node => node?.online && node.trafficPreview?.length)) return [];
	const members = nodes.map(node => {
		if (!node?.online) return [];
		const known = new Map<number, TrafficPreviewPoint>();
		for (const p of node.trafficPreview ?? []) known.set(p[0],p);
		for (const r of node.trafficReports ?? []) {
			const prior = known.get(r.at);
			if (!prior || (prior[1] !== null && prior[2] !== null))
				known.set(r.at, [r.at, r.rates?.up ?? null, r.rates?.down ?? null]);
		}
		return [...known.values()]
			.filter(p => Number.isSafeInteger(p[0]) && p[0] >= now - HALO_FRESH_MS && p[0] <= now)
			.sort((a,b) => a[0]-b[0]);
	});
	const cursors = members.map(() => -1);
	const samples: TrafficSample[] = [];
	const firstTick = Math.ceil((now - HALO_VISIBLE_MS) / HALO_SAMPLE_MS) * HALO_SAMPLE_MS;
	for (let t = firstTick; t <= now; t += HALO_SAMPLE_MS) {
		let total = 0, present = 0;
		for (const [i, rows] of members.entries()) {
			while (rows[cursors[i] + 1]?.[0] <= t) ++cursors[i];
			const p = rows[cursors[i]];
			if (!p || p[0] + HALO_FRESH_MS < t || p[1] === null || p[2] === null) continue;
			total += p[1] + p[2];
			present++;
		}
		if (present && (partial || present === members.length) && Number.isFinite(total))
			samples.push({ at: new Date(t).toISOString(), speed: total });
	}
	const latest = haloTrafficReading(nodes, partial, now);
	const last = samples[samples.length - 1];
	// First paint includes a report that arrived after the last 3 s grid
	// boundary. Never replace or backdate a sample at an earlier time.
	if (last && latest && latest.at > Date.parse(last.at))
		samples.push({ at: new Date(latest.at).toISOString(), speed: latest.speed });
	return samples;
}

export function haloDisplayStep(
	previous: readonly TrafficSample[],
	seed: readonly TrafficSample[],
	reading: HaloReading | null,
	now: number,
	warmStart = false,
): TrafficSample[] {
	// Seed from original history only until the live render stream starts.
	// A delayed batch must not rewrite a displayed segment.
	const source = previous.length ? previous : seed;
	const points = source.filter(p => {
		const t = Date.parse(p.at);
		return t >= now - plotHistoryMs && t <= now;
	});
	// Halo starts with a short pre-sampled history. For first paint, restore
	// only the known held-rate interval after the fresh observed report.
	// Do not reconstruct a stale gap or alter any cached measurements.
	if (warmStart && reading && reading.at <= now && now <= reading.until) {
		const last = points[points.length - 1];
		const after = last ? Date.parse(last.at) + HALO_SAMPLE_MS : 0;
		const start = Math.max(reading.at, after, now - HALO_VISIBLE_MS);
		const count = Math.max(0, Math.floor((now - start) / HALO_SAMPLE_MS));
		for (let i = count; i > 0; i--) {
			const t = now - i * HALO_SAMPLE_MS;
			points.push({ at: new Date(t).toISOString(), speed: reading.speed });
		}
	}
	const last = points[points.length - 1];
	if (reading && reading.at <= now && now <= reading.until &&
		(!last || now - Date.parse(last.at) > HALO_SAMPLE_MS - 500)) {
		points.push({ at: new Date(now).toISOString(), speed: reading.speed });
	}
	return points.slice(-60);
}


// Cali gives a single displayed sample a one-second lead-in. This point
// belongs only to the renderer, never to the cache or source history.
export function haloPlotSamples(points: TrafficSample[]): TrafficSample[] {
	if (points.length !== 1) return points;
	const point = points[0];
	return [{ at: new Date(Date.parse(point.at) - 1_000).toISOString(), speed: point.speed }, point];
}
