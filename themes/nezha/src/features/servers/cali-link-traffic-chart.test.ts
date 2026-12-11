import { describe, expect, it } from "vitest";
import { trafficWindowSecs } from "./cali-link-traffic-chart";

const now = 1_800_000_000_000;
const rows = (...ages: number[]) => ages.map((age) => ({ time: now - age * 1000, download: 1 }));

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
