import type { HistoryPeriod, SiteConfig } from "./monitor-api";

/** Only trust the capabilities advertised by the Worker serving this dashboard. */
export function historyAccess(config: SiteConfig) {
	const plugin = config.plugins?.advanced_history;
	const enabled = plugin?.enabled === true;
	const authenticated = config.authorization === true;
	const days =
		enabled && Array.isArray(plugin.online_history_days)
			? [1, 7, 30].filter(
					(day) =>
						plugin.online_history_days?.includes(day) &&
						(day === 1 || authenticated),
				)
			: [];
	const month =
		enabled &&
		authenticated &&
		typeof plugin.metric_history_max_hours === "number" &&
		plugin.metric_history_max_hours >= 720;
	return {
		days,
		month,
		authenticated,
		canQuery: (period: HistoryPeriod) =>
			period === "30d" ? month : period !== "7d" || authenticated,
		// Never use a bearer token as a React Query key.
		scope: [
			config.historySession ?? 0,
			authenticated,
			month,
			days.join(","),
		].join(":"),
	};
}
