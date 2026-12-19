import { expect, test } from "vitest";
import { buildMonitorSeries, calculatePacketLoss } from "@/features/network-monitor/monitor-series";
import {
	appendTaskLatency,
	averageChartPacketLoss,
	singleChartPacketLoss,
	withSingleChartLoss,
} from "@/features/network-monitor/task-latency";
import type { TaskLatencyResponse } from "@/lib/monitor-api";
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
	expect(chartDataKey.map((key) => chartData[key]?.[0]?.avg_delay)).toEqual([
		20, 21, 22,
	]);
	expect(chartDataKey.map((key) => formattedData[0]?.[key])).toEqual([
		20, 21, 22,
	]);
});

test("single-chart loss preserves a true ICMP zero, blank history, and unchanged overview", () => {
	const base = 1796859600000;
	const result: TaskLatencyResponse = {
		id: "test",
		hours: 24,
		bucket_seconds: 0,
		series: [
			{
				task_id: "icmp",
				name: "ICMP sample",
				kind: "icmp",
				points: [0, undefined, 12.5, -1, 101, null, 100, NaN].map(
					(packet_loss_pct, i) => ({
						bucket_start: base + i * 1000,
						avg_latency_ms: i === 7 ? null : 82.37,
						packet_loss_pct,
					}),
				),
			},
		],
	};
	const { chartData, formattedData } = buildMonitorSeries(
		appendTaskLatency([], result, "test", "Test Node"),
	);
	const samples = chartData["ICMP sample"];
	expect(singleChartPacketLoss(samples)).toEqual({
		estimated: false,
		loss: [0, null, 12.5, null, null, null, 100, null],
	});
	expect(samples.every((point) => point.packet_loss === undefined)).toBe(true);
	expect(formattedData[0]).toEqual({
		created_at: base,
		"ICMP sample": 82.37,
		"ICMP sample_packet_loss": undefined,
	});
	expect(
		singleChartPacketLoss([
			{ created_at: base, avg_delay: 82.37, packet_loss: 0 },
		]),
	).toEqual({ estimated: false, loss: [0] });
});

test("the Nezha estimate applies only to explicitly identified TCP series", () => {
	const result: TaskLatencyResponse = {
		id: "test",
		hours: 24,
		bucket_seconds: 0,
		series: [
			{
				task_id: "tcp",
				name: "TCP",
				kind: "tcp",
				points: [0, 10, null, 3000, 5000, 10000, 35000].map(
					(avg_latency_ms, i) => ({
						bucket_start: 1796859600000 + i * 1000,
						avg_latency_ms,
						packet_loss_pct: 5,
					}),
				),
			},
			{
				task_id: "old",
				name: "Unknown protocol",
				points: [{ bucket_start: 1796859600000, avg_latency_ms: 50 }],
			},
		],
	};
	const { chartData } = buildMonitorSeries(
		appendTaskLatency([], result, "test", "Test Node"),
	);
	expect(singleChartPacketLoss(chartData.TCP)).toEqual({
		estimated: true,
		loss: [0, 0, 30, 21, 17.7, 30.39, 46.77],
	});
	expect(singleChartPacketLoss(chartData["Unknown protocol"])).toEqual({
		estimated: false,
		loss: [null],
	});
});

test("top cards average valid period samples without converting missing loss to zero", () => {
	const series = (values: (number | null)[], estimate = false) =>
		values.map((value, index) => ({
			created_at: index + 1,
			avg_delay: index === 1 ? null : 15,
			taskLoss: { estimate, value },
		}));
	expect(averageChartPacketLoss(series([0, null, 40]))).toBe(20);
	expect(averageChartPacketLoss(series([0, null]))).toBe(0);
	expect(averageChartPacketLoss(series([null, null]))).toBeNull();
	expect(averageChartPacketLoss([])).toBeNull();
	const tcp = series([null, null, null], true);
	const expected = singleChartPacketLoss(tcp).loss.filter((value): value is number => typeof value === "number");
	expect(averageChartPacketLoss(tcp)).toBeCloseTo(expected.reduce((total, value) => total + value, 0) / expected.length);
	expect(averageChartPacketLoss([{ created_at: 1, avg_delay: 12, packet_loss: 7 }])).toBe(7);
});

test("single-chart yellow area and tooltip use the same ICMP or TCP samples", () => {
	const samples = [
		{ created_at: 1, avg_delay: 15 },
		{ created_at: 2, avg_delay: null },
		{ created_at: 3, avg_delay: 18 },
	];
	for (const estimate of [false, true]) {
		const task = samples.map((point, i) => ({
			...point,
			taskLoss: { estimate, value: [0, 35, null][i] },
		}));
		const { loss } = singleChartPacketLoss(task);
		const rows = withSingleChartLoss(task, loss);
		expect(rows.map((row) => row.packet_loss)).toEqual(loss);
		expect(rows.map((row) => row.sample_packet_loss)).toEqual(loss);
		expect(rows.map((row) => row.sample_delay)).toEqual([15, null, 18]);
		if (!estimate) expect(loss).toEqual([0, 35, null]);
	}
});

test("the theme keeps all daily 30-second samples and identifies legacy hourly points", () => {
	const points = Array.from({ length: 2880 }, (_, i) => ({
		bucket_start: 1796859600000 + 30000 * i,
		avg_latency_ms: 12,
		...(i === 0 ? { resolution_seconds: 3600 } : {}),
	}));
	const { chartData } = buildMonitorSeries(appendTaskLatency([], {
		id: "test", hours: 24, bucket_seconds: 30,
		series: [{ task_id: "a", name: "Sample", kind: "icmp", points }],
	}, "test", "Test Node"));
	const rows = withSingleChartLoss(chartData.Sample, singleChartPacketLoss(chartData.Sample).loss);
	expect(rows).toHaveLength(2880);
	expect(rows[0].sample_resolution).toBe(3600);
	expect(rows[1].sample_resolution).toBeUndefined();
});

test("NextTrace endpoint loss is a latest result rather than a chart estimate", () => {
	const data: TaskLatencyResponse = {
		id: "test",
		hours: 24,
		bucket_seconds: 30,
		series: [0, 50, null].map((value, i) => ({
			task_id: `trace-${i}`,
			kind: "nexttrace_tcp",
			name: `Trace ${i}`,
			latest_packet_loss_pct: value,
			points: [{ bucket_start: 1000, avg_latency_ms: value === null ? null : 22 }],
		})),
	};
	const monitors = appendTaskLatency([], data, "test", "Test node");
	expect(monitors.map((m) => m.taskLoss?.latest)).toEqual([0, 50, null]);
	expect(monitors.map((m) => m.taskLoss?.values)).toEqual([[null], [null], [null]]);
	const built = buildMonitorSeries(monitors);
	expect(built.chartData["Trace 1"][0]?.taskLoss?.latest).toBe(50);
	expect(averageChartPacketLoss(built.chartData["Trace 1"])).toBeNull();
});


test.each(["tcp", "icmp"] as const)("fully timed-out %s keeps its existing loss-area data", kind => {
	const times = Array.from({ length: 288 }, (_, i) => 1796859600000 + 300_000 * i);
	const add = (name: string, partial = false) => ({
		task_id: name, name, kind, points: times.map((bucket_start, i) => {
			const success = partial && i === times.length - 1;
			return { bucket_start, avg_latency_ms: success ? 10 : null,
				packet_loss_pct: kind === "icmp" ? (success ? 0 : 100) : null };
		}),
	});
	const { chartData, chartDataKey } = buildMonitorSeries(appendTaskLatency([], {
		id: "node", hours: 24, bucket_seconds: 30, series: [
			add("Full"), add("Partial", true), { ...add("Empty"), points: [] },
			{ task_id: "u", name: "Unmeasured ICMP", kind: "icmp",
				points: times.map((bucket_start) => ({ bucket_start, avg_latency_ms: null })) },
		],
	}, "node", "Node"));
	expect(chartDataKey).toEqual(["Full", "Partial", "Unmeasured ICMP"]);
	const full = singleChartPacketLoss(chartData.Full).loss;
	const partial = singleChartPacketLoss(chartData.Partial).loss;
	expect(full).toEqual(times.map(() => 100));
	expect(full.slice(0, -1)).toEqual(partial.slice(0, -1));
	expect(withSingleChartLoss(chartData.Full, full).map(row => row.created_at)).toEqual(times);
	expect(singleChartPacketLoss(chartData["Unmeasured ICMP"]).loss).toEqual(times.map(() => null));
});

test("a typed TCP success at 0 ms is not the legacy zero-as-timeout sentinel", () => {
	const typed = [0, null].map((avg_delay, i) => ({
		created_at: 1796859600000 + i * 60_000, avg_delay,
		taskLoss: { estimate: true, value: null },
	}));
	expect(singleChartPacketLoss(typed).loss).toEqual([0, 30]);
	expect(calculatePacketLoss([0, null])).toEqual([100, 100]);
});
