import { describe, expect, test } from "vitest";
import { subscriptionTrafficHistory } from "@/lib/subscription-traffic-history";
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
