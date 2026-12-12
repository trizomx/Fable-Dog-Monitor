// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import { readServiceLinks } from "@/lib/monitor-api";
import { aggregateSubscriptionRates } from "@/features/servers/service-link-cards";
import type { NezhaServer } from "@/types/nezha-api";

const id = "p_" + "a".repeat(32);
const nodeA = "10000000-0000-4000-8000-000000000001";
const nodeB = "10000000-0000-4000-8000-000000000002";
const config = {kind:"subscription",id,name:"Standalone",subscription:{available:false}};

describe("standalone subscription service cards", () => {
	test("uses stable identity and sanitizes associated public node IDs", () => {
		expect(readServiceLinks([
			{...config, serviceNodeIds:[nodeA,nodeA,"broken",nodeB],allowPartialOnline:true},
			config,
			{...config,id:"invalid"},
		])).toEqual([{...config,serviceNodeIds:[nodeA,nodeB],allowPartialOnline:true}]);
	});
	test("does not apply a subscription overlay to a monitoring card", () => {
		const node = {uuid:nodeA,name:"Original", traffic_limit:null, traffic_limit_type:null};
		expect(readServiceLinks([{name:null,node,subscription:{available:false}}])[0]).not.toHaveProperty("subscription");
		expect(readServiceLinks([config])[0]).not.toHaveProperty("node");
	});
	test("does not invent rates for absent linked services; optionally sums only online members", () => {
		const at = "2026-12-12T03:32:00.000Z";
		const nodes = new Map<string, NezhaServer>([
			[nodeA,{online:true,last_active:at,state:{net_out_speed:4,net_in_speed:6}} as NezhaServer],
			[nodeB,{online:false,last_active:at,state:{net_out_speed:50,net_in_speed:60}} as NezhaServer],
		]);
		const link = {serviceNodeIds:[nodeA,nodeB],allowPartialOnline:false};
		expect(aggregateSubscriptionRates({...link,serviceNodeIds:[]},nodes)).toBeNull();
		expect(aggregateSubscriptionRates(link,nodes)).toBeNull();
		expect(aggregateSubscriptionRates({...link,allowPartialOnline:true},nodes)).toEqual({at,up:4,down:6});
		nodes.set(nodeB,{...nodes.get(nodeB)!,online:true});
		expect(aggregateSubscriptionRates(link,nodes)).toEqual({at,up:54,down:66});
	});
});
