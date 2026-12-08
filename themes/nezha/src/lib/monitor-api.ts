import { ApiError, requestJson } from "./http";
import { safeLocalStorage } from "./storage";
import type { OnlineHistoryData } from "@/types/nezha-api";

const base = new URL(
	document
		.querySelector<HTMLMetaElement>('meta[name="apiBase"]')
		?.content.split(",")[0]
		?.trim() || window.location.origin,
	window.location.origin,
).origin;
const verificationKey = "turnstile_verified";
export const adminUrl = new URL("/admin#/admin", base).href;
export const verificationExpired = "monitor:verification-expired";

export type SiteConfig = {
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
	servers: MonitorNode[];
	latestReportUpdates?: MonitorUpdate[];
	sysConfig?: DashboardDisplay;
};

let turnstileEnabled = true;

async function read<T>(path: string, signal?: AbortSignal, challenge?: string) {
	const headers = new Headers();
	const token = safeLocalStorage.getItem("jwt_token");
	if (token) headers.set("Authorization", `Bearer ${token}`);
	const verified =
		(turnstileEnabled || path === "/api/config") &&
		safeLocalStorage.getItem(verificationKey);
	if (challenge) headers.set("X-Turnstile-Token", challenge);
	else if (verified) headers.set("X-Turnstile-Verified", verified);

	try {
		return await requestJson<T>(new URL(path, base).href, {
			headers,
			signal,
			credentials: "include",
		});
	} catch (error) {
		if (error instanceof ApiError && error.status === 403 && turnstileEnabled) {
			safeLocalStorage.removeItem(verificationKey);
			if (path !== "/api/config")
				window.dispatchEvent(new Event(verificationExpired));
		}
		if (error instanceof ApiError && error.status === 401)
			safeLocalStorage.removeItem("jwt_token");
		throw error;
	}
}

export async function fetchConfig(signal?: AbortSignal, challenge?: string) {
	try {
		const config = await read<SiteConfig>("/api/config", signal, challenge);
		turnstileEnabled = config.turnstile_enabled;
		if (config.turnstile_verified)
			safeLocalStorage.setItem(verificationKey, config.turnstile_verified);
		return config;
	} catch (error) {
		if (!challenge && error instanceof ApiError && error.status === 403)
			return read<SiteConfig>("/api/config", signal);
		throw error;
	}
}

export async function fetchNodes(
	id: string | null,
	signal: AbortSignal,
): Promise<NodeSnapshot> {
	if (id) {
		const node = await read<MonitorNode>(
			`/api/server?${new URLSearchParams({ id })}`,
			signal,
		);
		return {
			servers: [node],
			latestReportUpdates: (node.latestReportUpdates ?? []) as MonitorUpdate[],
		};
	}
	return read<NodeSnapshot>("/api/servers", signal);
}

export function fetchServerOnlineHistory(
	id: string,
	days: number,
	signal?: AbortSignal,
) {
	return read<OnlineHistoryData>(
		`/api/server/online-history?${new URLSearchParams({ id, days: String(days) })}`,
		signal,
	);
}

export type HistoryPeriod = "realtime" | "1d" | "7d" | "30d";
const hours = {
	realtime: "0.167",
	"1d": "24",
	"7d": "168",
	"30d": "720",
} as const;

export const historyQuery = (id: string, period: HistoryPeriod) => ({
	queryKey: ["history", id, period] as const,
	queryFn: ({ signal }: { signal: AbortSignal }) =>
		read<MonitorRow[]>(
			`/api/history/all?${new URLSearchParams({ id, hours: hours[period] })}`,
			signal,
		),
	staleTime: period === "realtime" ? 30_000 : 60_000,
	refetchOnMount: true as const,
	refetchOnWindowFocus: false as const,
	refetchOnReconnect: false as const,
	retry: false as const,
});

export function liveUrl(id: string | null) {
	const url = new URL("/api/ws", base);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	url.searchParams.set("subscribe", id ?? "all");
	const token = safeLocalStorage.getItem("jwt_token");
	if (base !== window.location.origin && token)
		url.searchParams.set("token", token);
	return url;
}
