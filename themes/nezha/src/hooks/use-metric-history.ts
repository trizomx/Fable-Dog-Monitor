import { useQuery } from "@tanstack/react-query";
import { useSiteConfig } from "@/context/site-config";
import { historyAccess } from "@/lib/history-access";
import { historyQuery } from "@/lib/monitor-api";
import { projectMetric } from "@/lib/monitor-metrics";
import type { MetricPeriod, MetricType } from "@/types/nezha-api";

export type ChartPeriod = "realtime" | MetricPeriod;
export type MetricPoint = { ts: number; value: number };
export type HistoryStatus = "idle" | "pending" | "error" | "success";

export function useMetricHistory(
	serverId: string,
	metrics: readonly MetricType[],
	period: ChartPeriod,
) {
	const access = historyAccess(useSiteConfig());
	const enabled = period !== "realtime" && access.canQuery(period);
	const query = useQuery({
		...historyQuery(serverId, period, access.scope),
		enabled,
	});
	const status: HistoryStatus = !enabled ? "idle" : query.status;
	return {
		status,
		error: query.error,
		dataPeriod: status === "success" ? period : null,
		data:
			status === "success"
				? metrics.map((metric) => projectMetric(query.data ?? [], metric))
				: [],
		isLoading: status === "pending",
	};
}

export function useHistoricalData<T>(
	serverId: string,
	metric: MetricType,
	period: ChartPeriod,
	transform: (timestamp: number, value: number) => T,
) {
	const history = useMetricHistory(serverId, [metric], period);
	const displayData = (history.data[0] ?? []).map((point) =>
		transform(point.ts, point.value),
	);
	return { ...history, displayData };
}

/** Preserve primary-series order and align the second metric by server timestamp. */
export function combineMetricHistory<T>(
	data: MetricPoint[][],
	transform: (timestamp: number, primary: number, secondary: number) => T,
): T[] {
	if (data.length !== 2) return [];
	const secondary = new Map(data[1].map((point) => [point.ts, point.value]));
	return data[0].map((point) =>
		transform(point.ts, point.value, secondary.get(point.ts) ?? 0),
	);
}
