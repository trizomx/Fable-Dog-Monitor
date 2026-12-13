import type { TrafficSample } from "./link-traffic-feed";
import { numeric, trafficReport, TRAFFIC_HISTORY_MS } from "./monitor-metrics";
import type { NezhaServer, TrafficReport } from "@/types/nezha-api";

type TimedReport = TrafficReport & { until: number; live: boolean };
const maxIntervalMs = 180_000; // Agent supports reports every 30 / 60 / 120 / 180 s.
const maxAge = maxIntervalMs * 1.25;
// A connected Agent can send every 5 s, and the dashboard publishes batches
// after 1 s. Reserve 2 s for delivery jitter in the readout only; do not
// widen the as-of join or synthesize chart points.
const minReadoutAgeMs = 5_000 + 1_000 + 2_000;
const freshness = (cadence: number) => Math.max(3_000, Math.min(maxAge, Math.ceil(cadence * 1.25)));

function byTime(reports: readonly TrafficReport[], now?: number): TrafficReport[] {
	const unique = new Map<number, TrafficReport>();
	for (const report of reports) {
		const { at } = report;
		if (!Number.isSafeInteger(at) || at <= 0 || at > 8.64e15) continue;
		if (now !== undefined && (at < now - TRAFFIC_HISTORY_MS || at > now)) continue;
		unique.set(at, report);
	}
	return [...unique.values()].sort((a, b) => a.at - b.at);
}

// Derive the cadence separately for history and live batches. D1 can sample
// once a minute while a connected WSS node reports every couple of seconds.
// A lone outage is not evidence of a slower cadence.
function timed(reports: TrafficReport[], live: boolean, fallbackAge: number) {
	const gaps = reports.slice(1).map(({ at }, i) => at - reports[i].at);
	return reports.map((report, i): TimedReport => {
		const recent = gaps.slice(Math.max(0, i - 5), Math.max(2, i))
			.filter(gap => gap <= maxAge).sort((a, b) => a - b);
		const age = recent.length >= 2
			? freshness(recent[Math.floor((recent.length - 1) / 2)]) : fallbackAge;
		return { ...report, until: report.at + age, live };
	});
}

function memberSeries(history: unknown, node?: NezhaServer, now?: number) {
	const configured = node?.reportIntervalMs ?? 0;
	const age = configured > 0 && configured <= maxIntervalMs ? freshness(configured) : undefined;
	const rows = Array.isArray(history) ? history.map(row =>
		trafficReport(numeric(row?.timestamp) ?? 0, row)) : [];
	const live = node ? node.trafficReports ??
		[trafficReport(Date.parse(node.last_active), node.state)] : [];
	const past = timed(byTime(rows, now), false, age ?? 3_000);
	const current = timed(byTime(live, now), true, age ?? 3_000);
	// A live observation (including an explicit missing pair) beats a
	// delayed history response for the same member and instant.
	const merged = new Map<number, TimedReport>();
	for (const report of [...past, ...current]) merged.set(report.at, report);
	return [...merged.values()].sort((a, b) => a.at - b.at);
}

function sumAt(latest: (TimedReport | undefined)[], at: number, partial: boolean) {
	let up = 0, down = 0, last = 0, until = Infinity;
	for (const report of latest) {
		if (!report?.rates || report.at > at || report.until < at) {
			if (!partial) return null;
			continue;
		}
		up += report.rates.up;
		down += report.rates.down;
		last = Math.max(last, report.at);
		until = Math.min(until, report.until);
	}
	if (!last || !Number.isFinite(up + down)) return null;
	return { rates: { at: new Date(last).toISOString(), up, down }, until };
}

// The same as-of join feeds the chart and the current metrics. Only an
// actual rate report can add a timestamp; a missing pair ends that member's
// contribution without stamping the old total again or plotting a zero.
export function subscriptionTraffic(
	histories: readonly unknown[],
	allowPartial: boolean,
	nodes: readonly (NezhaServer | undefined)[] = [],
	now?: number,
) {
	const series = histories.map((rows, i) => memberSeries(rows, nodes[i], now));
	const timeline = [...new Set(series.flatMap(rows => rows.map(row => row.at)))].sort((a, b) => a - b);
	const indices = series.map(() => -1);
	const latest: (TimedReport | undefined)[] = series.map(() => undefined);
	// History can contain a later peak bucket, not the node's current speed.
	// A missing live pair must also remain missing after history refetches.
	const latestLive: (TimedReport | undefined)[] = series.map(() => undefined);
	const samples: TrafficSample[] = [];
	const live: TrafficSample[] = [];
	for (const at of timeline) {
		let actual = false, raw = false;
		for (const [i, rows] of series.entries()) {
			const report = rows[indices[i] + 1];
			if (report?.at !== at) continue;
			++indices[i];
			latest[i] = report;
			if (report.live && nodes[i]?.online === true) {
				latestLive[i] = { ...report, until: Math.max(report.until, report.at + minReadoutAgeMs) };
			}
			if (report.rates) {
				actual = true;
				raw ||= report.live;
			}
		}
		if (!actual) continue;
		const result = sumAt(latest, at, allowPartial);
		if (!result) continue;
		const { rates } = result;
		const point = { at: rates.at, speed: rates.up + rates.down };
		samples.push(point);
		if (raw) live.push(point);
	}
	const current = now === undefined ? null : sumAt(latestLive, now, allowPartial);
	// Keep original chart/as-of inputs unchanged. Only readouts can use the
	// shared preview between the page snapshot and the next complete report.
	const displayLive = latestLive.slice();
	if (now !== undefined) {
		for (let i = 0; i < displayLive.length; i++) {
			const node = nodes[i];
			if (!node?.online) continue;
			for (const [at, up, down] of node.trafficPreview ?? []) {
				const known = displayLive[i];
				if (!Number.isSafeInteger(at) || at <= 0 || at > now || at + minReadoutAgeMs < now ||
					(known && (at < known.at || (at === known.at && (known.rates === null || (up !== null && down !== null)))))) continue;
				const rates = up !== null && down !== null && up >= 0 && down >= 0 &&
					Number.isFinite(up + down) ? { up, down } : null;
				displayLive[i] = { at, rates, until: at + minReadoutAgeMs, live: true };
			}
		}
	}
	// Cali only excludes confirmed offline members in partial mode. A
	// temporarily missing direction cannot replace a coherent total with an
	// incomplete subtotal. The card decides whether it may retain its pair.
	const contributing = allowPartial ? displayLive.filter((_, index) =>
		!confirmedTrafficOffline(nodes[index])) : displayLive;
	const display = now === undefined || !nodes.every(Boolean) || nodes.length !== histories.length
		? null : sumAt(contributing, now, false);
	return { samples, live, rates: current?.rates ?? null, expiresAt: current?.until, readoutRates: display?.rates ?? null };
}

export function confirmedTrafficOffline(node?: NezhaServer) {
	return node?.online === false && Date.parse(node.last_active) > 0;
}

export function subscriptionTrafficHistory(histories: readonly unknown[], allowPartial: boolean) {
	return subscriptionTraffic(histories, allowPartial).samples;
}
