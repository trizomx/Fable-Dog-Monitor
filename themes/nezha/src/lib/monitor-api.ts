import { sampleLatencySeedClock, type SampledLatencySeedClock } from './task-latency-clock';
import type { TrafficPreviewPoint } from "@/types/nezha-api";
import { readServiceLinkSubscription, type ServiceLinkSubscription } from "./service-link-subscription";
import { ApiError, requestJson } from "./http";
import { readCloudflareUsage } from "./cloudflare-usage";
import { safeLocalStorage } from "./storage";
import type { OnlineHistoryData } from "@/types/nezha-api";

export const monitorOrigin = new URL(
	document
		.querySelector<HTMLMetaElement>('meta[name="apiBase"]')
		?.content.split(",")[0]
		?.trim() || window.location.origin,
	window.location.origin,
).origin;
const verificationKey = "turnstile_verified";
export const adminUrl = new URL("/admin#/admin", monitorOrigin).href;
export const verificationExpired = "monitor:verification-expired";

export const accessExpired = "monitor:access-expired";
export type SiteConfig = {
	features?: { monitor_latency?: boolean; fable_public_notices?: unknown; fable_notice_events?: unknown; fable_cloudflare_usage?: boolean; fable_cloudflare_timezone?: string };
	/** Local identity generation; never sent to the Worker. */
	historySession?: number;
	/** Browser clock at the start of the config request, for ordering notice read acknowledgments. */
	noticeRequestStartedAt?: number;
	plugins?: {
		service_links?: { enabled?: boolean };
		advanced_history?: {
			enabled?: boolean;
			online_history_days?: number[];
			metric_history_max_hours?: number;
		};
	};
	version: string;
	is_public: boolean;
	authorization: boolean;
	site_title: string;
	default_language: string;
	preferred_theme: "auto" | "dark" | "light";
	turnstile_enabled: boolean;
	turnstile_site_key: string;
	verified: boolean;
	turnstile_verified?: string;
	frontend_ws_timeout_minutes: number;
	custom_ct_name?: string;
	custom_cu_name?: string;
	custom_cm_name?: string;
	custom_bd_name?: string;
	node_1_name?: string;
	node_2_name?: string;
	node_3_name?: string;
	node_4_name?: string;
};

export type MonitorRow = Record<string, unknown>;
export type MonitorNode = MonitorRow & { id: string; name: string };
export type MonitorSample = {
	ts: number;
	trafficPairValid?: false;
	data?: MonitorRow;
	payload?: MonitorRow;
	metrics?: MonitorRow;
};
export type MonitorUpdate = { serverId: string; samples: MonitorSample[] };

export type DashboardDisplay = {
	show_tf?: boolean;
	show_price?: boolean;
	show_expire?: boolean;
};

type NodeSnapshot = {
	latencySeedClock?: SampledLatencySeedClock | null;
	servers: MonitorNode[];
	latestReportUpdates?: MonitorUpdate[];
	trafficPreview?: { serverId: string; points: TrafficPreviewPoint[] }[];
	sysConfig?: DashboardDisplay;
};

let turnstileEnabled = true;

async function read<T>(path: string, signal?: AbortSignal, challenge?: string, updateAccess = true) {
	const headers = new Headers();
	const token = safeLocalStorage.getItem("jwt_token");
	if (token) headers.set("Authorization", `Bearer ${token}`);
	const verified =
		(turnstileEnabled || path === "/api/config") &&
		safeLocalStorage.getItem(verificationKey);
	if (challenge) headers.set("X-Turnstile-Token", challenge);
	else if (verified) headers.set("X-Turnstile-Verified", verified);

	try {
		return await requestJson<T>(new URL(path, monitorOrigin).href, {
			headers,
			signal,
			credentials: "include",
		});
	} catch (error) {
		if (!updateAccess || signal?.aborted) throw error;
		if (error instanceof ApiError && error.status === 403 && turnstileEnabled) {
			safeLocalStorage.removeItem(verificationKey);
			if (path !== "/api/config")
				window.dispatchEvent(new Event(verificationExpired));
		}
		if (
			error instanceof ApiError &&
			error.status === 401 &&
			token === safeLocalStorage.getItem("jwt_token")
		) {
			safeLocalStorage.removeItem("jwt_token");
			if (path !== "/api/config")
				window.dispatchEvent(
					new CustomEvent(accessExpired, { detail: "session" }),
				);
		}
		if (
			error instanceof ApiError &&
			error.status === 404 &&
			error.message === "Advanced history plugin disabled"
		)
			window.dispatchEvent(
				new CustomEvent(accessExpired, { detail: "plugin" }),
			);
		throw error;
	}
}

// A fallback error or a change in optional usage permissions must not disrupt ordinary notifications.
export async function fetchCachedCloudflareUsage(signal?: AbortSignal) {
	return readCloudflareUsage(await read<unknown>("/api/cloudflare-usage", signal, undefined, false));
}

export type ServiceLinkPoolWindow = {
	quota: number;
	used: number;
	remaining: number;
	nextResetAt?: number;
};

export type ServiceLinkPool = {
	available: false;
	reason?: string;
	billingWindow?: ServiceLinkPoolWindow;
	monthlyWindow?: ServiceLinkPoolWindow;
	showDetails?: true;
} | {
	available: true;
	remaining: number;
	nextResetAt: number;
	approximate: boolean;
	billingRatio: number;
	monthlyRatio: number;
	details?: {
		quota: number;
		billingUsed: number;
		monthlyUsed: number;
		used: number;
		locked: number;
		billingResetAt: number;
		monthlyResetAt: number;
		limiting: "billing" | "monthly" | "both";
	};
};
export type ServiceLink = {
	kind?: "link";
	presentation?: {
		warning: "warn" | "bad" | null;
		sourceOffline: boolean;
		checks?: { nodeName: string; taskName: string; latencyMs: number | null }[];
	};
	pool?: ServiceLinkPool;
	name: string | null;
	node: { uuid: string; name: string | null; traffic_limit: number | null; traffic_limit_type: "sum" | "max" | "up" | "down" | null };
};

export type StandaloneSubscriptionLink = {
	kind: "subscription";
	id: string;
	name: string;
	subscription: ServiceLinkSubscription;
	serviceNodeIds: string[];
	allowPartialOnline: boolean;
};

function readPoolWindow(value: unknown): ServiceLinkPoolWindow | undefined {
	if (!value || typeof value !== "object") return undefined;
	const { quota, used, remaining, nextResetAt } = value as Record<string, unknown>;
	if (typeof quota !== "number" || !Number.isSafeInteger(quota) || quota <= 0 ||
		typeof used !== "number" || !Number.isSafeInteger(used) || used < 0 ||
		typeof remaining !== "number" || !Number.isSafeInteger(remaining) || remaining !== Math.max(0, quota - used)) return undefined;
	return {
		quota, used, remaining,
		...(typeof nextResetAt === "number" && Number.isSafeInteger(nextResetAt) &&
			nextResetAt > 0 && nextResetAt <= 253402300800000 ? { nextResetAt } : {}),
	};
}

export function readServiceLinkPool(value: unknown): ServiceLinkPool | undefined {
	if (!value || typeof value !== "object") return undefined;
	const pool = value as Record<string, unknown>;
	if (pool.available === true) return value as ServiceLinkPool;
	if (pool.available !== false) return { available: false };
	const billingWindow = readPoolWindow(pool.billingWindow);
	const monthlyWindow = readPoolWindow(pool.monthlyWindow);
	return {
		available: false,
		...(typeof pool.reason === "string" ? {reason: pool.reason} : {}),
		...(billingWindow ? {billingWindow} : {}),
		...(monthlyWindow ? {monthlyWindow} : {}),
		...(pool.showDetails === true && (billingWindow || monthlyWindow) ? {showDetails: true as const} : {}),
	};
}

const publicNodeId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export function readServiceLinks(entries: unknown[]): (ServiceLink | StandaloneSubscriptionLink)[] {
	const seen = new Set<string>();
	return entries.flatMap((entry): (ServiceLink | StandaloneSubscriptionLink)[] => {
		if (!entry || typeof entry !== "object") return [];
		const item = entry as Record<string, unknown>;
		if (item.kind === "subscription") {
			if (typeof item.id !== "string" || !/^p_[a-f0-9]{32}$/.test(item.id) || seen.has(item.id) ||
				typeof item.name !== "string" || !item.name.trim() || item.name.length > 60) return [];
			seen.add(item.id);
			const ids = Array.isArray(item.serviceNodeIds)
				? item.serviceNodeIds.filter((id): id is string => typeof id === "string" && publicNodeId.test(id))
				: [];
			return [{
				kind:"subscription", id:item.id, name:item.name,
				subscription:readServiceLinkSubscription(item.subscription) ?? {available:false},
				serviceNodeIds:[...new Set(ids)].slice(0,8), allowPartialOnline:item.allowPartialOnline === true,
			}];
		}
		const node = item.node as ServiceLink["node"] | undefined;
		if (!node || typeof node.uuid !== "string" || !node.uuid) return [];
		// Ordinary cards remain independent of subscription quotas.
		return [{name:typeof item.name === "string" ? item.name : null, node,
			pool:readServiceLinkPool(item.pool), presentation:item.presentation as ServiceLink["presentation"]}];
	});
}

export async function fetchServiceLinks(signal?: AbortSignal) {
	const result = await read<{ status: string; data: unknown[] }>("/compat/komari/api/nodes?view=service-links&checks=2&pools=1&subscriptions=1", signal, undefined, false);
	if (result.status !== "success" || !Array.isArray(result.data)) throw new Error("Service links unavailable");
	return readServiceLinks(result.data);
}

export function fetchLinkTrafficHistory(id: string, signal?: AbortSignal) {
	// Links use only the existing, authorized 10-minute chart history.
	return read<MonitorRow[]>(`/api/history/all?${new URLSearchParams({ id, hours: "0.167" })}`, signal, undefined, false);
}

export function fetchNoticePage(page: number, signal?: AbortSignal) {
	return read<SiteConfig>(`/api/config?notice_page=${page}`, signal);
}

export async function markDashboardNoticeRead(id: string, signal?: AbortSignal): Promise<number> {
	const headers = new Headers({"Content-Type":"application/json"});
	const token = safeLocalStorage.getItem("jwt_token");
	if (token) headers.set("Authorization", `Bearer ${token}`);
	const result = await requestJson<{success?:boolean; unread?:number}>(new URL("/admin/api", monitorOrigin).href, {
		method:"POST", headers, credentials:"include", signal, body:JSON.stringify({action:"read_public_notice", id})
	});
	if (result.success !== true || typeof result.unread !== "number" || !Number.isSafeInteger(result.unread) || result.unread < 0)
		throw new Error("Notice read was not confirmed");
	return result.unread;
}

export async function fetchConfig(signal?: AbortSignal, challenge?: string) {
	const noticeRequestStartedAt = performance.now();
	try {
		const config = await read<SiteConfig>("/api/config", signal, challenge);
		signal?.throwIfAborted();
		turnstileEnabled = config.turnstile_enabled;
		if (config.turnstile_verified)
			safeLocalStorage.setItem(verificationKey, config.turnstile_verified);
		return { ...config, noticeRequestStartedAt };
	} catch (error) {
		if (!challenge && error instanceof ApiError && error.status === 403)
			return { ...await read<SiteConfig>("/api/config", signal), noticeRequestStartedAt };
		throw error;
	}
}

export function parseOnlineVisitors(value: unknown): number | null {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: null;
}

export async function fetchOnlineVisitors(
	signal: AbortSignal,
): Promise<number | null> {
	// The health route returns a public aggregate. It must not read/send
	// dashboard credentials or invalidate a dashboard session on failure.
	const result = await requestJson<{ ok?: unknown; subscribers?: unknown }>(
		new URL("/__do/health", monitorOrigin).href,
		{ signal, credentials: "omit", cache: "no-store" },
	);
	// "sockets" includes agents; a missing/unhealthy count is not zero.
	return result?.ok === true ? parseOnlineVisitors(result.subscribers) : null;
}

export async function fetchNodes(
	id: string | null,
	signal: AbortSignal,
): Promise<NodeSnapshot> {
	if (id) {
		const started=performance.now();
		const node = await read<MonitorNode & {sysConfig?:{latency_seed_clock?:unknown}}>(
			`/api/server?${new URLSearchParams({ id })}`,
			signal,
		);
		return {
			servers: [node],
			latencySeedClock:node.id===id?sampleLatencySeedClock(node.sysConfig?.latency_seed_clock,started,performance.now()):null,
			// The detail endpoint omits these fields when expiry display is disabled.
			sysConfig: { show_expire: typeof node.expire_at_ms === "number" && !!node.expire_timezone },
			latestReportUpdates: (node.latestReportUpdates ?? []) as MonitorUpdate[],
		};
	}
	return read<NodeSnapshot>("/api/servers?traffic_preview=1", signal);
}

export async function fetchServerOnlineHistory(
	id: string,
	days: number,
	signal?: AbortSignal,
) {
	const result = await read<OnlineHistoryData>(
		`/api/server/online-history?${new URLSearchParams({ id, days: String(days) })}`,
		signal,
	);
	if (
		!result ||
		result.server_id !== id ||
		result.days !== days ||
		!Array.isArray(result.daily) ||
		!Array.isArray(result.periods) ||
		!Number.isFinite(result.online_rate) ||
		!Number.isFinite(result.total_online_seconds) ||
		!Number.isFinite(Date.parse(result.window_start)) ||
		!Number.isFinite(Date.parse(result.window_end))
	)
		throw new Error("Invalid online history response");
	return result;
}

export type HistoryPeriod = "realtime" | "1d" | "7d" | "30d";
const hours = {
	realtime: "0.167",
	"1d": "24",
	"7d": "168",
	"30d": "720",
} as const;

export const historyQuery = (
	id: string,
	period: HistoryPeriod,
	scope: string,
) => ({
	queryKey: ["history", monitorOrigin, scope, id, period] as const,
	queryFn: ({ signal }: { signal: AbortSignal }) =>
		read<MonitorRow[]>(
			`/api/history/all?${new URLSearchParams({ id, hours: hours[period] })}`,
			signal,
		),
	gcTime: period === "30d" || period === "7d" ? 0 : 5 * 60_000,
	staleTime: period === "realtime" ? 30_000 : 60_000,
	refetchOnMount: true as const,
	refetchOnWindowFocus: false as const,
	refetchOnReconnect: false as const,
	retry: false as const,
});

export function liveUrl(id: string | null) {
	const url = new URL("/api/ws", monitorOrigin);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	url.searchParams.set("subscribe", id ?? "all");
	const token = safeLocalStorage.getItem("jwt_token");
	if (monitorOrigin !== window.location.origin && token)
		url.searchParams.set("token", token);
	return url;
}

export type TaskLatencyView = "window" | "tail" | "repair";
export type TaskLatencyResponse = {
	live_ws_until?: number | null;
	id: string;
	hours: number;
	bucket_seconds: number;
	window?: { mode: TaskLatencyView; through: number; start: number; replace_from: number; has_more?: boolean; repair_hour?: number; seed_part?: number; seed_count?: number; seed_end?: number; seed_prime_version?: number };
	repair_supported?: boolean;
	/** Client-local pending reconciliation, never sent to the server. */
	repair_hours?: number[];
	direct_revisions?: [hour: number, sealedPoints: number | null, dirtyGeneration: number | null][];
	series: {
		task_id: string;
		series_id?: number;
	revision?: number;
		name: string;
		kind?: "tcp" | "icmp" | "nexttrace_tcp" | "nexttrace_icmp" | "nexttrace_udp";
		latest_packet_loss_pct?: number | null;
		latest_latency_ms?: number | null;
		points: {
			bucket_start: number;
			avg_latency_ms: number | null;
			packet_loss_pct?: number | null;
			resolution_seconds?: number;
		}[];
	}[];
};

export type TaskLatencyPeriod = "1d" | "7d" | "30d";
const latencyHours = { "1d": "24", "7d": "168", "30d": "720" } as const;

export function taskLatencyQueryKey(id: string, period: TaskLatencyPeriod, scope: string) {
	return ["monitor-task-latency-v2", monitorOrigin, scope, id, latencyHours[period]] as const;
}

export function fetchTaskLatency(id: string, period: TaskLatencyPeriod, signal: AbortSignal, view?: TaskLatencyView, after?: number, part?: number, anchor?: number, prime=false) {
	const params = new URLSearchParams({ id, hours: latencyHours[period] });
	if (view) params.set("view", part!==undefined && part>0 ? "seed" : view);
	if (after !== undefined) params.set("after", String(after));
	if (part !== undefined) params.set("part", String(part));
	if (anchor !== undefined) params.set("anchor", String(anchor));
	if (prime) params.set("prime","1");
	return read<TaskLatencyResponse>(`/api/monitor/latency?${params}`, signal);
}
