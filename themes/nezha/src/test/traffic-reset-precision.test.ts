import { expect, test } from "vitest";
import { projectNode, updateNodes } from "@/lib/monitor-metrics";
import type { MonitorNode } from "@/lib/monitor-api";
import { trafficResetCalendarDay } from "@/lib/traffic-reset-display";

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

test("traffic cards show only the calendar day in the reset rule's own time zone", () => {
	const nextResetAt = Date.parse("2030-04-14T16:00:00Z");
	const now = Date.parse("2030-04-14T00:00:00Z");
	const rule = { preciseReset: true, nextResetAt, resetTimezone: "Asia/Shanghai" };
	expect(trafficResetCalendarDay(rule, now, "zh-CN")).toBe("15");
	expect(trafficResetCalendarDay({...rule, resetTimezone: "UTC"}, now, "zh-CN")).toBe("14");
	expect(trafficResetCalendarDay({...rule, resetTimezone: "invalid"}, now, "zh-CN")).toBeUndefined();
	expect(trafficResetCalendarDay(rule, nextResetAt, "zh-CN")).toBeUndefined();
	expect(trafficResetCalendarDay({preciseReset:true,resetDay:15}, now, "zh-CN")).toBeUndefined();
});

test("legacy reset display rolls over months and clamps to their last day", () => {
	expect(trafficResetCalendarDay({resetDay:31}, Date.parse("2030-02-01T00:00:00Z"), "zh-CN")).toBe("28");
	expect(trafficResetCalendarDay({resetDay:31}, Date.parse("2030-02-28T00:00:00Z"), "zh-CN")).toBe("31");
	expect(trafficResetCalendarDay({}, Date.parse("2030-02-28T00:00:00Z"), "zh-CN")).toBeUndefined();
});
