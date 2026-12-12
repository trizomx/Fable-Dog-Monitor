import { describe, expect, test } from "vitest";
import { readServiceLinkSubscription } from "@/lib/service-link-subscription";

const usable = {
	available: true, quota: 500, remaining: 212.5,
	approximate: true, incomplete: false, expiresAt: 1_800_000_000_000,
} as const;

describe("subscription quota snapshots", () => {
	test("distinguishes old unbound cards from unavailable bound cards", () => {
		expect(readServiceLinkSubscription(undefined)).toBeUndefined();
		expect(readServiceLinkSubscription({ available: false })).toEqual({ available: false });
		for (const broken of [null, {}, { ...usable, quota: 0 }, { ...usable, remaining: 501 }, { ...usable, remaining: NaN }])
			expect(readServiceLinkSubscription(broken)).toEqual({ available: false });
	});
	test("omits private or malformed fields without hiding valid aggregate data", () => {
		const details = { officialUsed: 200, estimatedIncrement: 87.5, observedAt: 1_799_000_000_000 };
		expect(readServiceLinkSubscription({
			...usable, details: { ...details, token: "fixture" }, proxy: "fixture",
		})).toEqual({ ...usable, details });
		expect(readServiceLinkSubscription({ ...usable, details: { ...details, officialUsed: -1 } })).toEqual(usable);
	});
});
