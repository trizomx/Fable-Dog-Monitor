import { expect, it } from "vitest";
import { cloudflareUsageResetAt, formatCloudflareQueryTime, readCloudflareUsage } from "../lib/cloudflare-usage";

it("projects only usage and quota counters, preserving zero, fractions and over-quota measurements", () => {
	const observedAt = Date.UTC(2026,11,10,10,30);
	const usage = {
		success:true,
		enabled:true,
		snapshot:{
			observed_at:observedAt,
			utc_day:"2026-12-10",
			account_id:"reject even if an old Worker adds this",
			usage:{
				rowsRead:0,rowsWritten:1200,workersRequests:"800",durableObjectsRequests:153.25,
				durableObjectsDuration:Infinity, unknown:"reject", alertThreshold:75,
			},
			limits:{d1Read:1000,d1Write:1000,workersRequests:0,doRequests:3000,doDuration:13000,extra:99},
		},
	};
	expect(readCloudflareUsage(usage)).toEqual({observedAt,utcDay:"2026-12-10",rows:[
		{metric:"d1Read",used:0,limit:1000,estimated:false},
		{metric:"d1Write",used:1200,limit:1000,estimated:false},
		{metric:"workersRequests",used:undefined,limit:undefined,estimated:false},
		{metric:"doRequests",used:153.25,limit:3000,estimated:true},
		{metric:"doDuration",used:undefined,limit:13000,estimated:false},
	]});
	usage.snapshot.usage.durableObjectsDuration=21;
	expect(readCloudflareUsage({...usage,snapshot:{...usage.snapshot,usage:{...usage.snapshot.usage,durableObjectsRequestsEstimated:false}}})?.rows[3].estimated).toBe(false);
});

it("does not project disabled, unavailable or malformed snapshots as zeros", () => {
	for (const fixture of [undefined, {}, {success:true,enabled:false,snapshot:{}}, {success:true,enabled:true,snapshot:null},
		{success:true,enabled:true,snapshot:{utc_day:"2026-02-30",observed_at:100}},
		{success:true,enabled:true,snapshot:{utc_day:"2026-02-25",observed_at:-1}}]) {
		expect(readCloudflareUsage(fixture)).toBeNull();
	}
});

it("shows the query in UTC+8 even when the displayed day crosses midnight", () => {
	const instant = Date.UTC(2026, 11, 10, 18, 23, 45);
	expect(formatCloudflareQueryTime(instant, "en-GB", {exact:true})).toBe("11/12/2026, 02:23:45");
	expect(formatCloudflareQueryTime(instant, "en-GB")).toBe("11/12/2026, 02:23");
});

it("renders configured CF time zones and their offset without changing the supplied instant", () => {
	const winter = Date.UTC(2026, 11, 10, 18, 23);
	const summer = Date.UTC(2026, 6, 10, 18, 23);
	expect(formatCloudflareQueryTime(winter, "en-GB", {zone:"UTC",showOffset:true})).toBe("10/12/2026, 18:23 (UTC)");
	expect(formatCloudflareQueryTime(winter, "en-GB", {zone:"America/Los_Angeles",showOffset:true})).toBe("10/12/2026, 10:23 (UTC-8)");
	expect(formatCloudflareQueryTime(summer, "en-GB", {zone:"America/Los_Angeles",showOffset:true})).toBe("10/07/2026, 11:23 (UTC-7)");
	expect(formatCloudflareQueryTime(winter, "en-GB", {zone:"not/a-zone",showOffset:true})).toBe("11/12/2026, 02:23 (UTC+8)");
});

it("resets quotas at the next UTC midnight independently of display zone", () => {
	const resetAt = cloudflareUsageResetAt("2026-12-10");
	expect(resetAt).toBe(Date.UTC(2026,11,11,0,0));
	expect(formatCloudflareQueryTime(resetAt!, "en-GB", {zone:"Asia/Shanghai",showOffset:true})).toBe("11/12/2026, 08:00 (UTC+8)");
	expect(formatCloudflareQueryTime(resetAt!, "en-GB", {zone:"America/Los_Angeles",showOffset:true})).toBe("10/12/2026, 16:00 (UTC-8)");
	expect(cloudflareUsageResetAt("2026-02-30")).toBeNull();
});
