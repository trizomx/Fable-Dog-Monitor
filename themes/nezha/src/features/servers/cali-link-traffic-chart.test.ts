import { heldTrafficTime } from "./cali-homedash-collapse.js";
import { describe, expect, it } from "vitest";
import {
	mergeTrafficSamples,
	trafficWindowSecs,
} from "./cali-link-traffic-chart";

const now = 1_800_000_000_000;
const rows = (...ages: number[]) =>
	ages.map((age) => ({ time: now - age * 1000, download: 1 }));

describe("Cali traffic chart window", () => {
	it("preserves the original 30 seconds for frequent samples", () => {
		expect(trafficWindowSecs(rows(12, 3), now)).toBe(30);
		expect(trafficWindowSecs(rows(0), now)).toBe(30);
	});
	it("keeps multiple real samples visible for slower Fable intervals", () => {
		expect(trafficWindowSecs(rows(61, 1), now)).toBe(150);
		expect(trafficWindowSecs(rows(245, 185), now)).toBe(248);
		expect(trafficWindowSecs(rows(1000, 1), now)).toBe(600);
	});
});

describe("Cali traffic sample continuity", () => {
	it("orders history and new points and keeps the last live value for the same timestamp", () => {
		const sample = (age: number, speed: number) => ({
			at: new Date(now - age * 1000).toISOString(),
			speed,
		});
		expect(
			mergeTrafficSamples(
				[sample(60, 3), sample(120, 1), sample(900, 99)],
				[sample(60, 4), sample(0, 5), sample(-60, 90), sample(2, -2)],
				now,
			),
		).toEqual([sample(120, 1), sample(60, 4), sample(0, 5)]);
	});
	it("does not snap back to 30 seconds when a fast catch-up follows a slow report", () => {
		expect(trafficWindowSecs(rows(61, 1, 0), now)).toBe(150);
	});
});

describe("Fable suspension and resume", () => {
	it("keeps the chart clock live while fresh", () => {
		expect(heldTrafficTime(201, 30, 194, 200)).toBe(201);
	});
	it("retains the old plot when a tab is backgrounded", () => {
		expect(heldTrafficTime(400, 30, 194, 200)).toBeCloseTo(206.6);
	});
	it("retains at least two samples at a 60-second cadence", () => {
		const clock = heldTrafficTime(400, 150, 140, 200);
		expect(clock - 150 * 0.985).toBeLessThan(140);
		expect(clock).toBeGreaterThanOrEqual(200);
	});
});
