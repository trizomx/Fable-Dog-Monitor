import { expect, test } from "vitest";
import { projectNode, updateNodes } from "@/lib/monitor-metrics";
import type { MonitorNode } from "@/lib/monitor-api";
import { trafficResetDaysRemaining } from "@/lib/traffic-reset-display";

test("a live reset observation is accepted only when it matches the displayed rule", () => {
	const node: MonitorNode = { id:"node", name:"Node", reset_day:1, traffic_reset_time:"08:00:00", traffic_reset_timezone:"UTC" };
	const nodes = new Map([["node", node]]);
	const ts = Date.parse("2030-04-01T08:00:00Z");
	const next = ts + 30 * 86_400_000;
	const sample = (key:string) => [{serverId:"node", samples:[{ts,data:{traffic_reset_key:key, traffic_period_started_at_ms:ts, traffic_next_reset_at_ms:next}}]}];
	updateNodes(nodes, sample("1|09:00:00|UTC"));
	expect(node.traffic_next_reset_at_ms).toBeUndefined();
	updateNodes(nodes, sample("1|08:00:00|UTC"));
	expect(node.traffic_next_reset_at_ms).toBe(next);
});

test("a one-time reset distinguishes unsupported, awaiting, missed and completed", () => {
	const first = Date.parse("2030-04-01T08:00:00Z");
	const node: MonitorNode = { id:"node", name:"Node", traffic_limit:100, agent_version:"1.1.5n",
		traffic_reset_recurrence:`r1|once|${first/1000}|UTC|0` };
	const status = () => projectNode(node,first,{show_tf:true}).trafficQuota?.recurrenceStatus;
	expect(status()).toBe("unsupported");
	node.agent_version = "1.1.5o";
	expect(status()).toBeUndefined();
	node.traffic_next_reset_at_ms = 0;
	node.traffic_period_started_at_ms = 0;
	expect(status()).toBe("missed");
	node.traffic_period_started_at_ms = first;
	expect(status()).toBe("completed");
});

test("traffic cards use the exact next reset timestamp, rounded up like Halo", () => {
	const nextResetAt = Date.parse("2026-12-23T01:50:00+08:00");
	const rule = { preciseReset: true, nextResetAt };
	expect(trafficResetDaysRemaining(rule, Date.parse("2026-12-17T13:53:00+08:00"))).toBe(6);
	expect(trafficResetDaysRemaining(rule, nextResetAt - 86_400_000)).toBe(1);
	expect(trafficResetDaysRemaining(rule, nextResetAt - 1)).toBe(1);
	expect(trafficResetDaysRemaining(rule, nextResetAt)).toBe(0);
	expect(trafficResetDaysRemaining(rule, nextResetAt + 1)).toBeUndefined();
	expect(trafficResetDaysRemaining({preciseReset:true,resetDay:23}, nextResetAt)).toBeUndefined();
});

test("legacy countdown keeps its UTC rule, short-month clamping and rollover", () => {
	expect(trafficResetDaysRemaining({resetDay:31}, Date.parse("2030-02-01T00:00:00Z"))).toBe(27);
	expect(trafficResetDaysRemaining({resetDay:31}, Date.parse("2030-02-27T23:59:00Z"))).toBe(1);
	expect(trafficResetDaysRemaining({resetDay:31}, Date.parse("2030-02-28T00:00:00Z"))).toBe(31);
	expect(trafficResetDaysRemaining({}, Date.parse("2030-02-28T00:00:00Z"))).toBeUndefined();
});
