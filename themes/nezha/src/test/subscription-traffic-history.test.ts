import { describe, expect, test } from "vitest";
import { subscriptionTraffic, subscriptionTrafficHistory } from "@/lib/subscription-traffic-history";
import { projectNode } from "@/lib/monitor-metrics";
const t = 1797033600000;
const row=(s:number,rate:number)=>({timestamp:t+s*1000,net_in_speed:rate,net_out_speed:0});
const pts=(s:number,speed:number)=>({at:new Date(t+s*1000).toISOString(),speed});

describe("subscription chart prefetch",()=>{
	test("retains exact timestamps and actual values for one node",()=>{
		expect(subscriptionTrafficHistory([[row(3,8),row(0,2),row(3,9),row(5,-1)]],false))
			.toEqual([pts(0,2),pts(3,9)]);
	});
	test("aligns skewed real reports without meaningfully carrying stale data",()=>{
		expect(subscriptionTrafficHistory([
			[row(0,10),row(60,20),row(120,30),row(240,50)],
			[row(4,1),row(64,2),row(124,3)],
		],false)).toEqual([pts(4,11),pts(60,21),pts(64,22),pts(120,32),pts(124,33)]);
	});
	test("no missing member is treated as a measured zero",()=>{
		expect(subscriptionTrafficHistory([[row(0,10)],undefined],false)).toEqual([]);
		expect(subscriptionTrafficHistory([[row(0,10)],undefined],true)).toEqual([pts(0,10)]);
		expect(subscriptionTrafficHistory([],true)).toEqual([]);
	});
});

describe("subscription report freshness", () => {
	const current = (s: number, rate: number, interval = 180) => projectNode({
		id: String(rate), name: "Test", report_interval: interval, ...row(s, rate),
	}, t);

	test.each([120, 180])("accepts %i s member cadence without stretching across an outage", seconds => {
		const history = [
			[row(-2 * seconds, 2), row(-seconds, 2), row(0, 2)],
			[row(-2 * seconds + 10, 3), row(-seconds + 10, 3), row(10, 3)],
		];
		expect(subscriptionTrafficHistory(history, false)).toEqual([
			pts(-2 * seconds + 10, 5), pts(-seconds, 5), pts(-seconds + 10, 5), pts(0, 5), pts(10, 5),
		]);
		const joined = subscriptionTraffic([[], []], false, [
			current(-seconds + 10, 2, seconds), current(0, 3, seconds),
		], t);
		expect(joined.rates?.down).toBe(5);
		expect(joined.samples).toEqual([pts(0, 5)]);
	});

	test("fresh A cannot drag 240 s old B forward, even within the dashboard's online window", () => {
		const members = [current(0, 4), current(-240, 80)];
		expect(members.every(node => node.online)).toBe(true);
		const strict = subscriptionTraffic([[], []], false, members, t);
		expect(strict.rates).toBeNull();
		expect(strict.samples).toEqual([]);
		const partial = subscriptionTraffic([[], []], true, members, t);
		expect(partial.rates?.down).toBe(4);
		expect(partial.samples).toEqual([pts(-240, 80), pts(0, 4)]);
	});

	test("an unmeasured direction interrupts a member until the next real pair", () => {
		const history = [
			[row(0, 4), row(1, 4), row(2, 4), row(3, 4)],
			[row(0, 3), { timestamp: t + 1000, net_in_speed: 12 }, row(3, 0)],
		];
		expect(subscriptionTrafficHistory(history, false)).toEqual([pts(0, 7), pts(3, 4)]);
		expect(subscriptionTrafficHistory(history, true)).toEqual([pts(0, 7), pts(1, 4), pts(2, 4), pts(3, 4)]);
		const empty = projectNode({ id: "a", name: "Test", last_updated: t }, t);
		expect(subscriptionTraffic([[]], true, [empty], t).rates).toBeNull();
	});

	test("a newer D1 peak seeds the graph but never replaces a live pair or fills a missing pair", () => {
		const history = [[row(0, 999)]];
		const live = subscriptionTraffic(history, false, [current(-1, 7)], t);
		expect(live.samples).toEqual([pts(-1, 7), pts(0, 999)]);
		expect(live.rates).toEqual({ at: pts(-1, 7).at, up: 0, down: 7 });
		const missing = projectNode({ id: "a", name: "Test", last_updated: t - 1000 }, t);
		expect(subscriptionTraffic(history, true, [missing], t).rates).toBeNull();
		const mixed = subscriptionTraffic([history[0], []], true, [missing, current(-1, 4)], t);
		expect(mixed.rates?.down).toBe(4);
		expect(subscriptionTraffic([history[0], []], false, [missing, current(-1, 4)], t).rates).toBeNull();
	});

	test("a scoped preview is fresh readout only, never a chart or freshness input", () => {
		const node = { ...current(-25, 7, 5), trafficPreview: [[t - 4_000, 3, 13]] as const };
		const observed = subscriptionTraffic([[]], false, [node], t);
		expect(observed.readoutRates).toEqual({ at: pts(-4, 16).at, up: 3, down: 13 });
		expect(observed.rates).toBeNull();
		expect(observed.samples).toEqual([pts(-25, 7)]);
		expect(subscriptionTraffic([[]], false, [node], t + 4_001).readoutRates).toBeNull();
		expect(subscriptionTraffic([[]], false, [{ ...node, online: false }], t).readoutRates).toBeNull();
	});

	test("an equal-time missing pair or a newer raw pair wins over preview", () => {
		const node = { ...current(-2, 7, 5), trafficPreview: [[t - 3_000, 3, 13]] as const };
		expect(subscriptionTraffic([[]], false, [node], t).readoutRates?.down).toBe(7);
		const previewMissing = { ...node, trafficPreview: [[t - 2_000, null, null]] as const };
		expect(subscriptionTraffic([[]], false, [previewMissing], t).readoutRates).toBeNull();
		const rawMissing = { ...node, trafficReports: [{ at: t - 2_000, rates: null }],
			trafficPreview: [[t - 2_000, 3, 13]] as const };
		expect(subscriptionTraffic([[]], false, [rawMissing], t).readoutRates).toBeNull();
	});

	test("allows a fresh subtotal only if the missing member is confirmed offline", () => {
		const node = current(-1, 7);
		const missing = { ...current(-1, 4), trafficReports: [{ at: t - 1_000, rates: null }] };
		expect(subscriptionTraffic([[], []], true, [node, missing], t).readoutRates).toBeNull();
		expect(subscriptionTraffic([[], []], true, [node, undefined], t).readoutRates).toBeNull();
		expect(subscriptionTraffic([[], []], true, [node, { ...missing, online: false }], t).readoutRates?.down).toBe(7);
	});

	test("an out-of-window or future report never supplies the current speed", () => {
		const result = subscriptionTraffic([[row(-601, 100), row(-1, 2), row(1, 200)]], false,
			[current(-1, 7)], t);
		expect(result.samples).toEqual([pts(-1, 7)]);
		expect(result.rates?.down).toBe(7);
	});
});
