import { expect, test } from "vitest";
import { haloDisplayStep, haloPlotSamples, haloTrafficReading } from "@/lib/halo-traffic-display";
import type { NezhaServer } from "@/types/nezha-api";

const at = 1_800_000_000_000;
const member = (time: number, speed: number | null, online = true) => ({
	online,
	trafficReports: [{ at: time, rates: speed === null ? null : { up: speed, down: 0 } }],
}) as unknown as NezhaServer;

test("Halo readings stop at 45s and require fresh members in strict mode", () => {
	const a = member(at, 4), b = member(at + 3_000, 6);
	expect(haloTrafficReading([a, b], false, at + 45_000)).toEqual({ at: at + 3_000, until: at + 45_000, speed: 10 });
	expect(haloTrafficReading([a, b], false, at + 45_001)).toBeNull();
	expect(haloTrafficReading([a, b], true, at + 45_001)?.speed).toBe(6);
	expect(haloTrafficReading([a, member(at, null)], false, at)).toBeNull();
	expect(haloTrafficReading([member(at, 4, false)], true, at)).toBeNull();
	expect(haloTrafficReading([member(at + 5_000, 4)], true, at)).toBeNull();
	expect(haloTrafficReading([member(at, 0)], true, at)?.speed).toBe(0);
});

test("wall-clock samples only append and never invent missed ticks or seed points", () => {
	const initial = [{ at: new Date(at).toISOString(), speed: 4 }];
	const first = haloTrafficReading([member(at, 4)], false, at)!;
	const updated = haloTrafficReading([member(at + 12_000, 8)], false, at + 12_000)!;
	expect(haloDisplayStep([], initial, first, at + 2_500)).toEqual(initial);
	const next = haloDisplayStep(initial, [], first, at + 3_000);
	const resumed = haloDisplayStep(next, [{ ...initial[0], speed: 200 }], updated, at + 13_000);
	expect(resumed.map(p => p.speed)).toEqual([4, 4, 8]);
	expect(resumed.map(p => Date.parse(p.at) - at)).toEqual([0, 3_000, 13_000]);
	expect(haloDisplayStep(resumed, [], first, at + 46_000)).toEqual(resumed);
	expect(haloPlotSamples(initial).map(p => Date.parse(p.at) - at)).toEqual([-1_000, 0]);
	expect(initial).toHaveLength(1);
});

test("first paint prepares the visible held interval without inventing an earlier observation", () => {
	const initial = [{ at: new Date(at - 50_000).toISOString(), speed: 1 }];
	const now = at + 36_000;
	const current = haloTrafficReading([member(at, 4)], false, now);
	const preview = haloDisplayStep([], initial, current, now, true);
	const visible = preview.slice(1);
	expect(visible).toHaveLength(11);
	expect(visible[0]).toEqual({ at: new Date(at + 6_000).toISOString(), speed: 4 });
	expect(visible[10]).toEqual({ at: new Date(now).toISOString(), speed: 4 });
	expect(haloDisplayStep([], initial, current, at + 46_000, true)).toEqual([]);
	const justReported = haloTrafficReading([member(now, 8)], false, now);
	expect(haloDisplayStep([], initial, justReported, now, true)).toEqual([
		initial[0], { at: new Date(now).toISOString(), speed: 8 },
	]);
});

test("a new document seeds a 30 second curve from the shared preview before its first live tick", async () => {
	const { haloPreviewSeed } = await import("@/lib/halo-traffic-display");
	const last = at + 36_000;
	const a = {
		...member(last - 1_000, 9),
		trafficPreview: [[at, 1, 0], [at + 15_000, 3, 0], [at + 30_000, 5, 0]] as const,
	};
	const b = {
		...member(last - 1_000, 8),
		trafficPreview: [[at, 2, 0], [at + 21_000, null, null], [at + 30_000, 6, 0]] as const,
	};
	const seeded = haloPreviewSeed([a, b], false, last);
	expect(seeded.length).toBeGreaterThanOrEqual(7);
	expect(seeded.map(p => p.speed)).toContain(3);
	expect(seeded.map(p => p.speed)).toContain(11);
	expect(seeded.some(p => Date.parse(p.at) >= at + 21_000 && Date.parse(p.at) < at + 30_000)).toBe(false);
	expect(seeded[seeded.length-1].speed).toBe(17);
	expect(haloPreviewSeed([a, undefined], false, last)).toEqual([]);
	expect(haloPreviewSeed([a, undefined], true, last).length).toBeGreaterThanOrEqual(10);
});

test("a between-grid report appears on the first curve without changing earlier values", async () => {
	const { haloPreviewSeed } = await import("@/lib/halo-traffic-display");
	const now = at + 31_000;
	const a = { ...member(at + 30_500, 80), trafficPreview: [[at,1,0], [at+15_000,1,0]] as const };
	const curve = haloPreviewSeed([a], false, now);
	expect(curve.slice(0,-1).every(p => p.speed === 1)).toBe(true);
	expect(curve[curve.length - 1]).toEqual({ at: new Date(at+30_500).toISOString(), speed:80 });
});

test("a known invalid pair wins over an older backend's normalized zero and future points wait", async () => {
	const { haloPreviewSeed } = await import("@/lib/halo-traffic-display");
	const now = at + 31_000;
	const a = {
		...member(at+31_500,999),
		trafficReports: [
			{ at: at+30_000, rates:{ up:85, down:0 } },
			{ at: at+31_500, rates:{ up:999, down:0 } },
		],
		trafficPreview: [[at,1,2], [at+30_000,null,null]] as const,
	};
	expect(haloTrafficReading([a],false,now)).toBeNull();
	expect(haloPreviewSeed([a],false,now).every(p=>p.speed===3)).toBe(true);
});
