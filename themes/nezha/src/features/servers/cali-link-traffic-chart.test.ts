import { describe, expect, it } from "vitest";
import { mergeTrafficSamples, trafficReferenceValue } from "./cali-link-traffic-chart";

const now = 1_800_000_000_000;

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
});

describe("Liveline native vertical reference", () => {
	const point = (time: number, value: number) => ({ time, value });

	it("uses no reference when there is not yet a series to plot", () => {
		expect(trafficReferenceValue([])).toBeUndefined();
	});

	it("uses the original 3 Mbps reference for a calm window, including exactly 3 Mbps", () => {
		expect(trafficReferenceValue([point(100, 1), point(112, 3)])).toBe(3);
	});

	it("uses zero when an intermediate plotted sample spikes even if the latest sample is low", () => {
		expect(trafficReferenceValue([point(100, 1), point(104, 189), point(112, 1)])).toBe(0);
	});

	it("keeps the exact 30-second edge but ignores older spline context for the reference", () => {
		expect(trafficReferenceValue([point(79, 189), point(100, 1), point(110, 1)])).toBe(3);
		expect(trafficReferenceValue([point(80, 189), point(100, 1), point(110, 1)])).toBe(0);
	});
});
