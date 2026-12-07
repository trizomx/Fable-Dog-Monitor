import type { MonitorNode, MonitorRow, MonitorUpdate } from "./monitor-api";
import type {
	MetricType,
	NezhaServer,
	NezhaWebsocketResponse,
	TrafficQuota,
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
	const quota: TrafficQuota = {
		limit,
		mode: mode === "max" || mode === "ul" || mode === "dl" ? mode : "total",
		resetDay,
	};
	if (quota.mode === "ul") quota.used = tx;
	else if (quota.mode === "dl") quota.used = rx;
	else if (rx !== undefined && tx !== undefined)
		quota.used = quota.mode === "max" ? Math.max(rx, tx) : rx + tx;
	return quota;
}

export function projectNode(
	row: MonitorNode,
	now: number,
	showTrafficQuota = false,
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
		trafficQuota: showTrafficQuota ? projectTrafficQuota(row) : undefined,
		last_active: new Date(updated).toISOString(),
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
		const node = nodes.get(serverId);
		if (!node || !Array.isArray(samples)) continue;
		for (const sample of samples) {
			const data = sample.data ?? sample.payload ?? sample.metrics;
			if (!data) continue;
			// Cached REST playback may include earlier high-frequency samples. Merge
			// their fields, but keep the actual last report time monotonic.
			const at = time(sample.ts);
			if (at < Math.max(time(node.live_sample_at), time(node.timestamp)))
				continue;
			const updated = Math.max(
				time(node.last_updated),
				time(data.last_updated),
				at,
			);
			Object.assign(node, data, { last_updated: updated, live_sample_at: at });
		}
	}
}

export function projectSnapshot(
	nodes: Iterable<MonitorNode>,
	showTrafficQuota: boolean,
	now = Date.now(),
): NezhaWebsocketResponse {
	const servers = Array.from(nodes, (node) =>
		projectNode(node, now, showTrafficQuota),
	);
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

export function projectMetric(rows: MonitorRow[], metric: MetricType) {
	const percent = metric === "memory_percent" || metric === "disk_percent";
	const field = metricFields[metric];
	return rows.flatMap((row) => {
		const ts = time(row.timestamp);
		let value = field ? numeric(row[field]) : undefined;
		if (percent) {
			const prefix = metric === "memory_percent" ? "ram" : "disk";
			const total = numeric(row[`${prefix}_total`]);
			const used = numeric(row[`${prefix}_used`]);
			if (total && used !== undefined) value = (100 * used) / total;
		} else if (
			value !== undefined &&
			(metric === "memory" || metric === "disk" || metric === "swap")
		) {
			value *= MiB;
		}
		return ts && value !== undefined ? [{ ts, value }] : [];
	});
}
