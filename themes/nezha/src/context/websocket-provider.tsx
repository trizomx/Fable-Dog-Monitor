import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useMatch } from "react-router-dom";
import { useSiteConfig } from "@/context/site-config";
import { ApiError } from "@/lib/http";
import {
	adminUrl,
	fetchNodes,
	historyQuery,
	liveUrl,
	type MonitorNode,
	type MonitorUpdate,
} from "@/lib/monitor-api";
import {
	onlineWindow,
	projectNode,
	projectSnapshot,
	updateNodes,
} from "@/lib/monitor-metrics";
import type { NezhaWebsocketResponse } from "@/types/nezha-api";
import { WebSocketContext } from "./websocket-context";

type CachedSnapshot = {
	nodes: Map<string, MonitorNode>;
	showTrafficQuota: boolean;
};

export function WebSocketProvider({ children }: { children: ReactNode }) {
	const detailId = useMatch("/server/:id")?.params.id ?? null;
	const home = !!useMatch("/");
	const scope = detailId ?? (home ? "all" : null);
	const config = useSiteConfig();
	const snapshots = useRef(new Map<string, CachedSnapshot>());
	const [frame, setFrame] = useState<NezhaWebsocketResponse | null>(null);
	const [siteOnlineCount, setSiteOnlineCount] = useState<number | null>(null);
	const [frames, setFrames] = useState<NezhaWebsocketResponse[]>([]);
	const [connected, setConnected] = useState(false);
	const [paused, setPaused] = useState(false);
	const [loadError, setLoadError] = useState<Error | null>(null);
	const resume = useRef<() => void>(() => {});
	const history = useQuery({
		...historyQuery(detailId ?? "", "realtime"),
		enabled: !!detailId,
	});

	const seededFrames = useMemo(() => {
		const base =
			detailId && frame?.servers.find((node) => node.id === detailId);
		if (!base || !history.data) return [];
		return history.data
			.slice(-30)
			.map((row) => {
				const now = Number(row.timestamp);
				const node = projectNode({ id: base.id, name: base.name, ...row }, now);
				return { now, servers: [node] };
			})
			.filter((point) => Number.isFinite(point.now))
			.reverse();
	}, [detailId, frame?.servers, history.data]);

	useEffect(() => {
		setPaused(false);
		setLoadError(null);
		setFrame(null);
		setFrames([]);
		if (!scope) return;

		let active = true;
		let expired = false;
		let ws: WebSocket | undefined;
		let fetching: AbortController | undefined;
		let retryTimer: number | undefined;
		let publishTimer: number | undefined;
		let lifetimeTimer: number | undefined;
		let statusTimer: number | undefined;
		let attempts = 0;
		let received = false;
		let cached = snapshots.current.get(scope);

		const publish = () => {
			window.clearTimeout(publishTimer);
			window.clearTimeout(statusTimer);
			publishTimer = statusTimer = undefined;
			if (!cached) return;
			const snapshot = projectSnapshot(
				cached.nodes.values(),
				cached.showTrafficQuota,
			);
			setFrame(snapshot);
			if (scope === "all") setSiteOnlineCount(snapshot.online ?? null);
			const expires = snapshot.servers.reduce(
				(earliest, server) =>
					server.online
						? Math.min(earliest, Date.parse(server.last_active) + onlineWindow)
						: earliest,
				Infinity,
			);
			if (Number.isFinite(expires))
				statusTimer = window.setTimeout(
					publish,
					Math.max(10, expires - snapshot.now),
				);
			if (detailId && received) {
				setFrames((previous) => [snapshot, ...previous].slice(0, 30));
				received = false;
			}
		};

		function stop() {
			window.clearTimeout(retryTimer);
			window.clearTimeout(publishTimer);
			window.clearTimeout(lifetimeTimer);
			window.clearTimeout(statusTimer);
			retryTimer = publishTimer = lifetimeTimer = statusTimer = undefined;
			fetching?.abort();
			fetching = undefined;
			if (ws) {
				ws.onclose = ws.onopen = ws.onmessage = null;
				ws.close();
				ws = undefined;
			}
			setConnected(false);
		}

		function retry() {
			if (!active || expired || document.hidden || attempts >= 8) return;
			const delay = Math.min(30_000, 1000 * 2 ** attempts++);
			retryTimer = window.setTimeout(() => {
				retryTimer = undefined;
				void start(false);
			}, delay);
		}

		async function start(refresh: boolean) {
			if (!active || expired || document.hidden || ws || fetching) return;
			setLoadError(null);
			if (!cached || refresh) {
				const request = new AbortController();
				fetching = request;
				try {
					const result = await fetchNodes(detailId, request.signal);
					if (!active || request.signal.aborted) return;
					const nodes = new Map(result.servers.map((node) => [node.id, node]));
					updateNodes(nodes, result.latestReportUpdates ?? []);
					cached = {
						nodes,
						showTrafficQuota: result.sysConfig?.show_tf === true,
					};
					snapshots.current.set(scope!, cached);
				} catch (cause) {
					if (request.signal.aborted || !active) return;
					if (cause instanceof ApiError && cause.status === 401)
						window.location.assign(adminUrl);
					if (cause instanceof Error) setLoadError(cause);
					return;
				} finally {
					if (fetching === request) fetching = undefined;
				}
			}
			if (!active || expired || document.hidden) return;
			publish();
			const ids = [...cached.nodes.keys()];
			if (ids.length === 0) return;

			const socket = new WebSocket(liveUrl(detailId));
			ws = socket;
			socket.onopen = () => {
				setConnected(true);
				if (!detailId)
					socket.send(
						JSON.stringify({
							type: "subscribe",
							scope: "all",
							ids: ids.slice(0, 500),
						}),
					);
				if (config.frontend_ws_timeout_minutes > 0) {
					lifetimeTimer = window.setTimeout(() => {
						expired = true;
						stop();
						setPaused(true);
					}, config.frontend_ws_timeout_minutes * 60_000);
				}
			};
			socket.onclose = () => {
				stop();
				retry();
			};
			socket.onmessage = ({ data }) => {
				if (typeof data !== "string" || !cached) return;
				let message: { type?: string; updates?: MonitorUpdate[] };
				try {
					message = JSON.parse(data);
				} catch {
					return;
				}
				if (message.type === "hello" || message.type === "subscribed") {
					attempts = 0;
					return;
				}
				if (message.type !== "batchUpdate" || !Array.isArray(message.updates))
					return;
				attempts = 0;
				updateNodes(cached.nodes, message.updates);
				received = true;
				publishTimer ??= window.setTimeout(publish, 1000);
			};
		}

		resume.current = () => {
			expired = false;
			attempts = 0;
			setPaused(false);
			stop();
			void start(true);
		};

		const onVisibility = () => {
			if (document.hidden) {
				stop();
			} else if (!expired) {
				attempts = 0;
				void start(true);
			}
		};
		const onOnline = () => {
			if (!retryTimer) void start(false);
		};
		document.addEventListener("visibilitychange", onVisibility);
		window.addEventListener("online", onOnline);
		void start(false);
		return () => {
			active = false;
			stop();
			resume.current = () => {};
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("online", onOnline);
		};
	}, [config.frontend_ws_timeout_minutes, detailId, scope]);

	return (
		<WebSocketContext.Provider
			value={{
				lastData: frame,
				siteOnlineCount,
				connected,
				messageHistory:
					frames.length < 30
						? [...frames, ...seededFrames].slice(0, 30)
						: frames,
				reconnect: () => resume.current(),
				paused,
				loadError,
			}}
		>
			{children}
		</WebSocketContext.Provider>
	);
}
