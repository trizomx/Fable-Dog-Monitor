import { describe, expect, it } from "vitest";
import {sampleLatencySeedClock,latencySeedPrimeAnchor} from "@/lib/task-latency-clock";

describe("latency seed monotonic clock",()=>{
	it("extrapolates a recent worker sample without consulting the browser wall time",()=>{
		const old=Date.now;
		try {
			Date.now=()=>123;
			const sample=sampleLatencySeedClock({v:1,now:1_800_000_001_240},500,620);
			expect(latencySeedPrimeAnchor(sample,620)).toBe(1_800_000_000_000);
			expect(latencySeedPrimeAnchor(sample,9_400)).toBe(1_800_000_010_000);
			expect(latencySeedPrimeAnchor(sample,30_620)).toBeNull();
			expect(latencySeedPrimeAnchor(sample,619)).toBeNull();
		} finally {Date.now=old;}
	});
	it("requires version plus numeric timestamp and accepts no slow or expired sample",()=>{
		expect(sampleLatencySeedClock({v:2,now:100},1,2)).toBeNull();
		expect(sampleLatencySeedClock({v:1,now:"100"},1,2)).toBeNull();
		expect(sampleLatencySeedClock({v:1,now:100},1,4_002)).toBeNull();
		expect(sampleLatencySeedClock(undefined,1,2)).toBeNull();
		expect(latencySeedPrimeAnchor(null,0)).toBeNull();
	});
});
