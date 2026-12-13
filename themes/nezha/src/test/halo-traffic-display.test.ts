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
