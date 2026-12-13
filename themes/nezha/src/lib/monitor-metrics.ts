import type {
	DashboardDisplay,
	MonitorNode,
	MonitorRow,
	MonitorUpdate,
} from "./monitor-api";
import type {
	MetricType,
	NezhaServer,
	NezhaWebsocketResponse,
	NodeBilling,
	TrafficQuota,
	TrafficReport,
	TrafficPreviewPoint,
} from "@/types/nezha-api";

const MiB = 1024 * 1024;
export const onlineWindow = 5 * 60_000;

export function numeric(value: unknown): number | undefined {
	if (typeof value !== "number" && (typeof value !== "string" || !value.trim()))
		return undefined;
	const number = Number(value);
	return Number.isFinite(number) ? number : undefined;
}

const n = (value: unknown) => numeric(value) ?? 0;
const string = (value: unknown) => (typeof value === "string" ? value : "");

function time(value: unknown) {
	const number = numeric(value);
	if (number !== undefined)
		return number > 0 && number < 10_000_000_000 ? number * 1000 : number;
	const date = Date.parse(string(value));
	return Number.isFinite(date) ? date : 0;
}

export function trafficReport(at: number, row?: MonitorRow | NezhaServer["state"]): TrafficReport {
	const up = numeric(row?.net_out_speed);
	const down = numeric(row?.net_in_speed);
	const rates = up !== undefined && down !== undefined &&
		up >= 0 && down >= 0 && Number.isFinite(up + down) ? { up, down } : null;
	return { at, rates };
}

// Keep the original pairs on the scoped node, not on the merged dashboard
// state. This also covers REST replay and batches before a card is mounted.
const reports = Symbol("traffic reports");
const trafficPreview = Symbol("traffic preview");
type LiveNode = MonitorNode & { [reports]?: TrafficReport[]; [trafficPreview]?: TrafficPreviewPoint[] };

export function attachTrafficPreview(nodes: Map<string, LiveNode>, input: unknown) {
	if (!Array.isArray(input)) return;
	for (const entry of input) {
		const node = nodes.get(entry?.serverId);
		if (!node || !Array.isArray(entry.points)) continue;
		node[trafficPreview] = entry.points.slice(-16).filter((p: unknown) =>
			Array.isArray(p) && p.length === 3 && Number.isSafeInteger(p[0]) &&
			((p[1] === null && p[2] === null) || (
				typeof p[1] === "number" && typeof p[2] === "number" &&
				p[1] >= 0 && p[2] >= 0 && Number.isFinite(p[1] + p[2])
			)));
	}
}

function readings(node: LiveNode) {
	return node[reports] ?? [trafficReport(time(node.last_updated) || time(node.timestamp), node)];
}

export const TRAFFIC_HISTORY_MS = 600_000;
export const TRAFFIC_MAX_POINTS = 60;

function bufferReports(previous: TrafficReport[], batch: TrafficReport[]) {
	const byTime = new Map<number, TrafficReport>();
	const now = Date.now();
	for (const report of [...previous, ...batch]) {
		if (Number.isSafeInteger(report.at) && report.at > 0 &&
			report.at >= now - TRAFFIC_HISTORY_MS && report.at <= now + 3_000)
			byTime.set(report.at, report);
	}
	return [...byTime.values()].sort((a, b) => a.at - b.at).slice(-TRAFFIC_MAX_POINTS);
}

function gpuEntries(value: unknown): MonitorRow[] {
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return [];
		}
	}
	return Array.isArray(value)
		? value.filter((gpu) => !!gpu && typeof gpu === "object")
		: [];
}

function projectTrafficQuota(row: MonitorNode): TrafficQuota | undefined {
	const limit = n(row.traffic_limit) * 1024 ** 3;
	if (!Number.isFinite(limit) || limit <= 0) return;

	const rx = numeric(row.net_rx_monthly);
	const tx = numeric(row.net_tx_monthly);
	const mode = row.traffic_calc_type;
	const resetDay = numeric(row.reset_day);
	const recurrence = string(row.traffic_reset_recurrence).split("|");
	const followsExpiry = row.traffic_reset_recurrence === "expiry";
	const recurring = recurrence.length === 5 && recurrence[0] === "r1";
	const next = numeric(row.traffic_next_reset_at_ms);
	const version = string(row.agent_version);
	const followState = row.traffic_expiry_state;
	const recurrenceStatus = followsExpiry
		? (followState === "waiting" ? "followWaiting" : followState === "completed" ? "followCompleted"
			: followState === "unsupported" ? "unsupported" : !next ? "followExpiry" : undefined)
		: !recurring ? undefined
		: version && !/^v?1\.1\.5[o-z]$/i.test(version) ? "unsupported"
		: next === 0 && recurrence[1] === "once"
			? (numeric(row.traffic_period_started_at_ms) === 0 ? "missed" : "completed")
			: undefined;
	const quota: TrafficQuota = {
		limit,
		mode: mode === "max" || mode === "ul" || mode === "dl" ? mode : "total",
		resetDay,
		...(followsExpiry
			? { preciseReset:true, resetTimezone:string(row.traffic_expiry_display_zone), nextResetAt:next, recurrenceStatus }
			: recurring
			? { preciseReset:true, resetTimezone:recurrence[3], nextResetAt:next, recurrenceStatus }
			: (typeof row.traffic_reset_time === "string" && typeof row.traffic_reset_timezone === "string" && row.traffic_reset_timezone
			? {preciseReset:true, resetTimezone:row.traffic_reset_timezone, nextResetAt:numeric(row.traffic_next_reset_at_ms)}
			: {})),
	};
	if (quota.mode === "ul") quota.used = tx;
	else if (quota.mode === "dl") quota.used = rx;
	else if (rx !== undefined && tx !== undefined)
		quota.used = quota.mode === "max" ? Math.max(rx, tx) : rx + tx;
	return quota;
}

export const billingCycleMonths = new Map([
	["month", 1],
	["quarter", 3],
	["half_year", 6],
	["year", 12],
	["two_years", 24],
	["three_years", 36],
	["four_years", 48],
	["five_years", 60],
]);

function projectBilling(
	row: MonitorNode,
	display: DashboardDisplay,
): NodeBilling | undefined {
	const price = display.show_price === true ? numeric(row.price) : undefined;
	const amount =
		price === -1 ? 0 : price !== undefined && price >= 0 ? price : undefined;
	const date =
		display.show_expire === true ? string(row.expire_date).trim() : "";
	const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date) : NaN;
	const expiresOn =
		Number.isFinite(timestamp) &&
		new Date(timestamp).toISOString().slice(0, 10) === date
			? date
			: undefined;
	if (amount === undefined && !expiresOn) return undefined;
	return {
		amount,
		currency: string(row.currency).trim(),
		cycleMonths: billingCycleMonths.get(string(row.billing_cycle)) ?? 1,
		expiresOn,
		...(expiresOn && typeof row.expire_at_ms === "number" && Number.isSafeInteger(row.expire_at_ms) &&
			typeof row.expire_timezone === "string" && row.expire_timezone
			? {expiresAt:row.expire_at_ms, expiryTimeZone:row.expire_timezone}
			: {}),
	};
}

export function projectNode(
	row: MonitorNode,
	now: number,
	display: DashboardDisplay = {},
): NezhaServer {
	const updated = time(row.last_updated) || time(row.timestamp);
	const boot = time(row.boot_time);
	const load = string(row.load_avg).trim().split(/\s+/).map(n);
	const gpus = gpuEntries(row.gpu_info);
	const platform = string(row.os);
	return {
		id: row.id,
		name: row.name,
		group: string(row.server_group),
		public_note: "",
		trafficQuota:
			display.show_tf === true ? projectTrafficQuota(row) : undefined,
		billing: projectBilling(row, display),
		last_active: new Date(updated).toISOString(),
		trafficReports: readings(row),
		trafficPreview: (row as LiveNode)[trafficPreview],
		reportIntervalMs: n(row.report_interval) * 1000,
		online: updated > 0 && now - updated < onlineWindow,
		country_code: /^[A-Za-z]{2}$/.test(string(row.region))
			? string(row.region)
			: "",
		host: {
			platform,
			platform_version: "",
			cpu: [string(row.cpu_info)].filter(Boolean),
			gpu: gpus.map((gpu) => string(gpu.name)),
			mem_total: n(row.ram_total) * MiB,
			disk_total: n(row.disk_total) * MiB,
			swap_total: n(row.swap_total) * MiB,
			arch: string(row.arch),
			boot_time: Math.floor(boot / 1000),
			version: string(row.agent_version),
		},
		state: {
			cpu: n(row.cpu),
			mem_used: n(row.ram_used) * MiB,
			disk_used: n(row.disk_used) * MiB,
			swap_used: n(row.swap_used) * MiB,
			net_in_transfer: n(row.net_rx),
			net_out_transfer: n(row.net_tx),
			net_in_speed: n(row.net_in_speed),
			net_out_speed: n(row.net_out_speed),
			uptime:
				boot > 0
					? Math.max(0, Math.floor(((updated || now) - boot) / 1000))
					: 0,
			load_1: load[0] ?? 0,
			load_5: load[1] ?? 0,
			load_15: load[2] ?? 0,
			tcp_conn_count: n(row.tcp_conn),
			udp_conn_count: n(row.udp_conn),
			process_count: n(row.processes),
			temperatures: [],
			gpu: gpus.map((gpu) => n(gpu.info)),
		},
	};
}

export function updateNodes(
	nodes: Map<string, MonitorNode>,
	updates: MonitorUpdate[],
) {
	for (const { serverId, samples } of updates) {
		const node: LiveNode | undefined = nodes.get(serverId);
		if (!node || !Array.isArray(samples)) continue;
		node[reports] = bufferReports(readings(node), samples.map(sample =>
			trafficReport(time(sample?.ts), sample?.trafficPairValid === false
				? undefined : sample?.data ?? sample?.payload ?? sample?.metrics),
		));
		for (const sample of samples) {
			const data = sample?.data ?? sample?.payload ?? sample?.metrics;
			if (!data) continue;
			// Cached REST playback may include earlier high-frequency samples. Merge
			// their fields, but keep the actual last report time monotonic.
			const at = time(sample.ts);
			if (
				at <
				Math.max(
					time(node.live_sample_at) || time(node.last_updated),
					time(node.timestamp),
				)
			)
				continue;
			const updated = Math.max(
				time(node.last_updated),
				time(data.last_updated),
				at,
			);
			const { traffic_reset_key, traffic_period_started_at_ms, traffic_next_reset_at_ms, ...values } = data;
			if (
				traffic_reset_key &&
				traffic_reset_key === (node.traffic_reset_recurrence || [node.reset_day, node.traffic_reset_time, node.traffic_reset_timezone].join("|"))
			) {
				node.traffic_next_reset_at_ms = traffic_next_reset_at_ms;
				node.traffic_period_started_at_ms = traffic_period_started_at_ms;
			}
			Object.assign(node, values, { last_updated: updated, live_sample_at: at });
		}
	}
}

const realtimeFields = [
	"last_updated",
	"live_sample_at",
	"cpu",
	"load_avg",
	"gpu_info",
	"os",
	"arch",
	"cpu_info",
	"boot_time",
	"agent_version",
	"ram_total",
	"ram_used",
	"disk_total",
	"disk_used",
	"swap_total",
	"swap_used",
	"net_rx",
	"net_tx",
	"net_in_speed",
	"net_out_speed",
	"processes",
	"tcp_conn",
	"udp_conn",
] as const;

export function keepNewerMeasurements(
	nodes: Map<string, LiveNode>,
	previous: Map<string, LiveNode> | undefined,
) {
	for (const [id, node] of nodes) {
		const old = previous?.get(id);
		// Never replace already observed raw samples with a delayed snapshot.
		if (old) node[reports] = bufferReports(readings(node), readings(old));
		if (
			!old ||
			(time(old.last_updated) || time(old.timestamp)) <=
				(time(node.last_updated) || time(node.timestamp))
		)
			continue;
		for (const field of realtimeFields) {
			if (Object.hasOwnProperty.call(old, field)) node[field] = old[field];
		}
		if (!old.live_sample_at) delete node.live_sample_at;
	}
}

export function projectSnapshot(
	nodes: Iterable<MonitorNode>,
	display?: DashboardDisplay,
	now = Date.now(),
): NezhaWebsocketResponse {
	const servers = Array.from(nodes, (node) => projectNode(node, now, display));
	return { now, servers, online: servers.filter((node) => node.online).length };
}

const metricFields: Partial<Record<MetricType, string>> = {
	cpu: "cpu",
	memory: "ram_used",
	swap: "swap_used",
	disk: "disk_used",
	net_in_speed: "net_in_speed",
	net_out_speed: "net_out_speed",
	net_in_transfer: "net_rx",
	net_out_transfer: "net_tx",
	tcp_conn: "tcp_conn",
	udp_conn: "udp_conn",
	process_count: "processes",
};

const percentageFields: Partial<Record<MetricType, string>> = {
	memory_percent: "ram",
	disk_percent: "disk",
	swap_percent: "swap",
};

export function projectMetric(rows: MonitorRow[], metric: MetricType) {
	const percentPrefix = percentageFields[metric];
	const field = metricFields[metric];
	return rows.flatMap((row) => {
		const ts = time(row.timestamp);
		let value = field ? numeric(row[field]) : undefined;
		if (percentPrefix) {
			const total = numeric(row[`${percentPrefix}_total`]);
			const used = numeric(row[`${percentPrefix}_used`]);
			if (total && used !== undefined) value = (100 * used) / total;
			else if (metric === "swap_percent" && total === 0 && used === 0)
				value = 0;
		} else if (
			value !== undefined &&
			(metric === "memory" || metric === "disk" || metric === "swap")
		) {
			value *= MiB;
		}
		return ts && value !== undefined ? [{ ts, value }] : [];
	});
}
