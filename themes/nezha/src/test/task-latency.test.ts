import { expect, test } from "vitest";
import { buildMonitorSeries } from "@/features/network-monitor/monitor-series";
import { appendTaskLatency } from "@/features/network-monitor/task-latency";
import type { NezhaMonitor } from "@/types/nezha-api";

test("new task latency appears alongside legacy history, without inferring packet loss or colliding with old names", () => {
	const old: NezhaMonitor = {
		monitor_id: 1,
		monitor_name: "线路一",
		server_id: "test",
		server_name: "Test Node",
		created_at: [1000],
		avg_delay: [66],
		packet_loss: [0],
	};
	const newLatency = {
		id: "test",
		hours: 24,
		bucket_seconds: 3600,
		series: [
			{
				task_id: "one",
				name: "线路一",
				points: [
					{ bucket_start: 1000, avg_latency_ms: 0 },
					{ bucket_start: 2000, avg_latency_ms: null },
				],
			},
			{
				task_id: "two",
				name: "超时",
				points: [{ bucket_start: 1000, avg_latency_ms: null }],
			},
		],
	};
	const monitors = appendTaskLatency([old], newLatency, "test", "Test Node");
	expect(monitors).toHaveLength(2);
	expect(monitors[0]).toBe(old);
	expect(monitors[1]?.monitor_name).toBe("线路一 (2)");
	expect(monitors[1]?.avg_delay).toEqual([0, null]);
	expect(monitors[1]?.packet_loss).toEqual([]);
	expect(appendTaskLatency([old], newLatency, "another", "Other Node")).toEqual(
		[old],
	);
});

test("network labels and chart values preserve task order rather than alphabetical or ID order", () => {
	const labels = ["上海移动", "上海电信", "上海联通"];
	const result = {
		id: "test",
		hours: 24,
		bucket_seconds: 3600,
		series: labels.map((name, i) => ({
			task_id: String(100 - i),
			name,
			points: [{ bucket_start: 1000, avg_latency_ms: 20 + i }],
		})),
	};
	const { chartDataKey, chartData, formattedData } = buildMonitorSeries(
		appendTaskLatency([], result, "test", "Test Node"),
	);
	expect(chartDataKey).toEqual(labels);
	expect(chartDataKey.map((key) => chartData[key]?.[0]?.avg_delay)).toEqual([20, 21, 22]);
	expect(chartDataKey.map((key) => formattedData[0]?.[key])).toEqual([20, 21, 22]);
});
