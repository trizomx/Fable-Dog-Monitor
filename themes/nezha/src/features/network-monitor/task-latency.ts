import type { TaskLatencyResponse } from "@/lib/monitor-api";
import type { NezhaMonitor } from "@/types/nezha-api";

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
			.slice(-800)
			.filter(
				(point) =>
					Number.isSafeInteger(point?.bucket_start) &&
					point.bucket_start > 0 &&
					(point.avg_latency_ms === null ||
						(typeof point.avg_latency_ms === "number" &&
							Number.isFinite(point.avg_latency_ms) &&
							point.avg_latency_ms >= 0)),
			);
		if (!points.some((point) => point.avg_latency_ms !== null)) continue;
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
			// Empty prevents the legacy renderer from inferring loss from delay gaps.
			packet_loss: [],
		});
	}
	return next;
}
