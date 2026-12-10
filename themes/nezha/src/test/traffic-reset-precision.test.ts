import { expect, test } from "vitest";
import { updateNodes } from "@/lib/monitor-metrics";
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
