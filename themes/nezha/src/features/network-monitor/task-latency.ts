import type { TaskLatencyResponse } from "@/lib/monitor-api";
import { calculatePacketLoss } from "./monitor-series";
import type { NezhaMonitor, ServerMonitorChart } from "@/types/nezha-api";

const MAX_LATENCY_BUCKETS = 24 * 120 + 2;

export const isPacketLoss = (value: unknown): value is number =>
	typeof value === "number" &&
	Number.isFinite(value) &&
	value >= 0 &&
	value <= 100;

export function singleChartPacketLoss(samples: ServerMonitorChart[string]) {
	// Do not generate missing buckets or turn unknown legacy/ICMP points into zero.
	const estimated = samples[0]?.taskLoss?.estimate === true;
	const loss = estimated
		? calculatePacketLoss(samples.map((point) => point.avg_delay), false)
		: samples.map((point) =>
				point.taskLoss ? point.taskLoss.value : point.packet_loss,
			);
	return { estimated, loss };
}

export function withSingleChartLoss(
	samples: ServerMonitorChart[string],
	loss: readonly (number | null | undefined)[],
) {
	return samples.map((sample, index) => {
		const packetLoss = loss[index];
		return {
			created_at: sample.created_at,
			avg_delay: sample.avg_delay,
			packet_loss: packetLoss,
			sample_delay: sample.avg_delay,
			sample_packet_loss: packetLoss,
			...(sample.taskLoss?.resolution === 3600 ? { sample_resolution: 3600 } : {}),
		};
	});
}

export function averageChartPacketLoss(samples: ServerMonitorChart[string]) {
	const { loss } = singleChartPacketLoss(samples);
	let total = 0;
	let count = 0;
	for (const value of loss) {
		if (!isPacketLoss(value)) continue;
		total += value;
		count += 1;
	}
	return count ? total / count : null;
}

function failedProbeRatio(point: TaskLatencyResponse['series'][number]['points'][number]) {
	const {probe_count:n,success_count:yes}=point;
	return typeof n==="number" && Number.isSafeInteger(n) && n>0 &&
		typeof yes==="number" && Number.isSafeInteger(yes) && yes>=0 && yes<=n
		? (n-yes)*100/n : null;
}

export function appendTaskLatency(
	legacy: readonly NezhaMonitor[],
	result: TaskLatencyResponse | undefined,
	id: string,
	name: string,
): NezhaMonitor[] {
	if (result?.id !== id || !Array.isArray(result.series)) return [...legacy];
	const labels = new Set([
		"created_at",
		"avg_delay",
		"packet_loss",
		"__proto__",
		"constructor",
	]);
	for (const monitor of legacy) labels.add(monitor.monitor_name);
	const ids = new Set<string>();
	const next = [...legacy];
	for (const item of result.series.slice(0, 12)) {
		if (
			typeof item?.task_id !== "string" ||
			ids.has(item.task_id) ||
			typeof item.name !== "string" ||
			!item.name.trim() ||
			!Array.isArray(item.points)
		)
			continue;
		const points = item.points
			.slice(-MAX_LATENCY_BUCKETS)
			.filter(
				(point) =>
					Number.isSafeInteger(point?.bucket_start) &&
					point.bucket_start > 0 &&
					(point.avg_latency_ms === null ||
						(typeof point.avg_latency_ms === "number" &&
							Number.isFinite(point.avg_latency_ms) &&
							point.avg_latency_ms >= 0)),
			);
		const isTrace = item.kind?.startsWith("nexttrace_") === true;
		// A timestamped TCP or ICMP attempt still exists when latency is null.
		const isProbe = item.kind === "tcp" || item.kind === "icmp";
		if (!points.length || (!isTrace && !isProbe && !points.some((point) => point.avg_latency_ms !== null)))
			continue;
		const base = item.name.trim();
		let label = base;
		// The existing chart's horizontal axis and packet-loss keys are reserved.
		for (let n = 2; labels.has(label) || label.endsWith("_packet_loss"); n++)
			label = `${base} (${n})`;
		labels.add(label);
		ids.add(item.task_id);
		next.push({
			// The API supplies panel order. Sequential chart IDs preserve it in
			// both the network buttons and legend without sorting by name.
			monitor_id: 100 + next.length,
			monitor_name: label,
			server_id: id,
			server_name: name,
			created_at: points.map((point) => point.bucket_start),
			avg_delay: points.map((point) => point.avg_latency_ms),
			// Keep task loss separate from legacy data and the combined chart.
			packet_loss: [],
			taskLoss: {
				estimate: item.kind === "tcp" && result.bucket_seconds!==300,
				...(isTrace ? { latest: isPacketLoss(item.latest_packet_loss_pct) ? item.latest_packet_loss_pct : null, latestDelay: item.latest_latency_ms } : {}),
				resolutions: points.map((point) => point.resolution_seconds),
				values: points.map((point) =>
					item.kind === "tcp" ? (result.bucket_seconds===300 ? failedProbeRatio(point) : null)
						: isPacketLoss(point.packet_loss_pct) ? point.packet_loss_pct : null,
				),
			},
		});
	}
	return next;
}
