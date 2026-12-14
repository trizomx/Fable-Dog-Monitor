import { queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useSiteConfig } from "@/context/site-config";
import { ApiError } from "@/lib/http";
import { fetchServiceLinks, monitorOrigin } from "@/lib/monitor-api";

const warmDelayMs = 350;
const warmFreshMs = 30_000;
const warmRequestTimeoutMs = 5_000;
const visibleRequestTimeoutMs = 6_000;

type Links = Awaited<ReturnType<typeof fetchServiceLinks>>;
type WarmLoad = {
	controller: AbortController;
	result: Promise<{ data: Links; receivedAt: number } | null>;
	expires?: ReturnType<typeof setTimeout>;
};
type ScopeCache = { attempted: boolean; warm?: WarmLoad };
// Speculative results never enter the actual service query cache. Only a
// successful, current first click can adopt one, including across routes.
const warmups = new WeakMap<QueryClient, Map<string, ScopeCache>>();

function scopeFor(client: QueryClient, key: string) {
	let scopes = warmups.get(client);
	if (!scopes) {
		scopes = new Map();
		warmups.set(client, scopes);
	}
	let state = scopes.get(key);
	if (!state) {
		state = { attempted: false };
		scopes.set(key, state);
	}
	return state;
}

function discardWarm(state: ScopeCache) {
	const entry = state.warm;
	state.warm = undefined;
	if (!entry) return;
	clearTimeout(entry.expires);
	entry.controller.abort();
}

function serviceKey(authorization: boolean, historySession?: number) {
	return ["service-links", monitorOrigin, authorization, historySession] as const;
}

async function readBounded(signal: AbortSignal, timeoutMs: number) {
	signal.throwIfAborted();
	const controller = new AbortController();
	const propagate = () => controller.abort(signal.reason);
	signal.addEventListener("abort", propagate, { once: true });
	const timer = setTimeout(() => controller.abort(new DOMException("Service list timed out", "TimeoutError")), timeoutMs);
	let rejectAbort = () => {};
	const abort = new Promise<never>((_, reject) => {
		rejectAbort = () => reject(controller.signal.reason);
		controller.signal.addEventListener("abort", rejectAbort, { once: true });
	});
	try {
		return await Promise.race([fetchServiceLinks(controller.signal), abort]);
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", propagate);
		controller.signal.removeEventListener("abort", rejectAbort);
	}
}

function startWarm(state: ScopeCache) {
	const entry: WarmLoad = { controller: new AbortController(), result: Promise.resolve(null) };
	state.attempted = true;
	state.warm = entry;
	entry.result = readBounded(entry.controller.signal, warmRequestTimeoutMs).then(
		data => {
			if (state.warm !== entry) return null;
			const receivedAt = Date.now();
			entry.expires = setTimeout(() => {
				if (state.warm === entry) discardWarm(state);
			}, warmFreshMs);
			return { data, receivedAt };
		},
		() => {
			if (state.warm === entry) discardWarm(state);
			return null;
		},
	);
}

async function adoptWarm(state: ScopeCache, signal: AbortSignal) {
	const entry = state.warm;
	if (!entry) return null;
	signal.throwIfAborted();
	const cancel = () => {
		if (state.warm === entry) discardWarm(state);
	};
	signal.addEventListener("abort", cancel, { once: true });
	try {
		const value = await entry.result;
		signal.throwIfAborted();
		if (state.warm !== entry || !value || Date.now() - value.receivedAt >= warmFreshMs) return null;
		return value.data;
	} finally {
		signal.removeEventListener("abort", cancel);
		if (state.warm === entry) discardWarm(state);
	}
}

// Mounted above routes, so a policy change on a node detail page can revoke
// an earlier home-page warmup before the visitor returns to it.
export function useServiceLinksPolicy() {
	const { authorization, historySession, plugins } = useSiteConfig();
	const client = useQueryClient();
	const enabled = plugins?.service_links?.enabled === true;
	useEffect(() => {
		const key = serviceKey(authorization, historySession);
		const clearWarm = () => {
			const state = warmups.get(client)?.get(JSON.stringify(key));
			if (state) discardWarm(state);
		};
		if (!enabled) {
			clearWarm();
			client.removeQueries({ queryKey: key, exact: true });
		}
		return clearWarm;
	}, [authorization, client, enabled, historySession]);
}

export function useServiceLinks(enabled: boolean, warmWhenClosed = false, preloadChunk?: () => Promise<unknown>) {
	const { authorization, historySession } = useSiteConfig();
	const client = useQueryClient();
	const key = serviceKey(authorization, historySession);
	const scope = JSON.stringify(key);
	const query = useQuery({
		...queryOptions({
			queryKey: key,
			queryFn: async ({ signal }) => {
				try {
					const speculative = warmups.get(client)?.get(scope);
					const adopted = speculative && await adoptWarm(speculative, signal);
					return adopted ?? await readBounded(signal, visibleRequestTimeoutMs);
				} catch (error) {
					if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return null;
					throw error;
				}
			},
			retry: false,
			// Route remounts can still use the last authorized list while the normal
			// active refetch checks current membership and policy.
			gcTime: 30 * 60_000,
		}),
		enabled,
		refetchInterval: 60_000,
	});
	useEffect(() => {
		if (enabled || !warmWhenClosed) return;
		const handle = window.setTimeout(() => {
			const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
			if (document.hidden || !navigator.onLine || connection?.saveData) return;
			const existing = client.getQueryState(serviceKey(authorization, historySession));
			if (existing && (existing.fetchStatus !== "idle" || existing.status !== "pending")) return;
			const state = scopeFor(client, scope);
			if (state.attempted) return;
			void preloadChunk?.().catch(() => undefined);
			startWarm(state);
		}, warmDelayMs);
		return () => window.clearTimeout(handle);
	}, [authorization, client, enabled, historySession, preloadChunk, scope, warmWhenClosed]);
	return query;
}

export type ServiceLinksQuery = ReturnType<typeof useServiceLinks>;
