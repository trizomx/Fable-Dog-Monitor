import { expect, test } from "vitest";
import { projectNode, updateNodes } from "@/lib/monitor-metrics";
import type { MonitorNode } from "@/lib/monitor-api";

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
