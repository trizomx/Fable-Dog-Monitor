import { expect, it } from "vitest";
import { readCloudflareUsage } from "../lib/cloudflare-usage";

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
