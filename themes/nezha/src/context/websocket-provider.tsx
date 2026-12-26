import { latencySeedPrimeAnchor,type SampledLatencySeedClock } from '@/lib/task-latency-clock';
import { useQuery } from "@tanstack/react-query";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useMatch } from "react-router-dom";
import { useSiteConfig } from "@/context/site-config";
import { parseTaskLatencyFrame, type TaskLatencyEvent } from "@/lib/task-latency-stream";
import { ApiError } from "@/lib/http";
import {
	dispatchLinkTraffic,
	type TrafficListener,
} from "@/lib/link-traffic-feed";
import {
	adminUrl,
	type DashboardDisplay,
	fetchNodes,
	historyQuery,
	liveUrl,
	type MonitorNode,
	type MonitorUpdate,
	parseOnlineVisitors,
} from "@/lib/monitor-api";
import {
	attachTrafficPreview,
	keepNewerMeasurements,
	onlineWindow,
	projectNode,
	projectSnapshot,
	updateNodes,
} from "@/lib/monitor-metrics";
import type { NezhaWebsocketResponse } from "@/types/nezha-api";
import { type VisitorFeed, WebSocketContext } from "./websocket-context";

const heartbeatInterval = 20_000;
const maxRetryDelay = 30_000;
const requestTimeout = 15_000;
const resumeStatusGrace = 15_000;
const visitorHelloTimeout = 3_000;
const homeRestoreGrace = 8_000;

function retryDelay(attempt: number) {
	return Math.min(maxRetryDelay, 1000 * 2 ** attempt);
}

type CachedSnapshot = {
	nodes: Map<string, MonitorNode>;
	display?: DashboardDisplay;
};

type ScopedFrame = {
	scope: string | null;
	identity: string;
	data: NezhaWebsocketResponse | null;
	pending?: boolean;
};

export function WebSocketProvider({ children }: { children: ReactNode }) {
	const detailId = useMatch("/server/:id")?.params.id ?? null;
	const home = !!useMatch("/");
	const scope = detailId ?? (home ? "all" : null);
	const config = useSiteConfig();
	const identity = JSON.stringify([config.authorization, config.historySession]);
	// Isolate subscribers by route and session; detail pages keep their original feed.
	const trafficScope = useMemo(
		() => ({
			home,
			authorization: config.authorization,
			historySession: config.historySession,
			listeners: new Map<string, Set<TrafficListener>>(),
		}),
		[home, config.authorization, config.historySession],
	);
	const trafficListeners = trafficScope.listeners;
	const subscribeLinkTraffic = useCallback(
		(id: string, listener: TrafficListener) => {
			if (!trafficScope.home) return () => {};
			const listeners = trafficListeners.get(id) ?? new Set<TrafficListener>();
			listeners.add(listener);
			trafficListeners.set(id, listeners);
			return () => {
				listeners.delete(listener);
				if (!listeners.size) trafficListeners.delete(id);
			};
		},
		[trafficScope, trafficListeners],
	);
	const latencyFeed=useMemo(()=>({
		listeners:new Set<(event:TaskLatencyEvent)=>void>(),
		clock:null as SampledLatencySeedClock | null,
		ready:false,
		sync:()=>{},
	}),[detailId,identity]);
	const getTaskLatencySeedAnchor=useCallback((id:string)=>{
		if (detailId!==id) return null;
		return latencySeedPrimeAnchor(latencyFeed.clock,performance.now());
	},[detailId,latencyFeed]);
	const subscribeTaskLatency=useCallback((id:string,listener:(event:TaskLatencyEvent)=>void)=>{
		if (!detailId||id!==detailId) return ()=>{};
		latencyFeed.listeners.add(listener);
		latencyFeed.sync();
		if (latencyFeed.ready) listener({type:"ready"});
		return ()=>{
			latencyFeed.listeners.delete(listener);
			latencyFeed.sync();
		};
	},[detailId,latencyFeed]);
	const snapshots = useRef({
		authorization: trafficScope.authorization,
		historySession: trafficScope.historySession,
		scopes: new Map<string, CachedSnapshot>(),
		homeFrame: null as NezhaWebsocketResponse | null,
	});
	const [scopedFrame, setScopedFrame] = useState<ScopedFrame | null>(null);
	const currentFrame = scopedFrame?.scope === scope && scopedFrame.identity === identity ? scopedFrame : null;
	const returningHome = !currentFrame && home &&
		snapshots.current.authorization === config.authorization &&
		snapshots.current.historySession === config.historySession ? snapshots.current.homeFrame : null;
	const frame = currentFrame?.data ?? returningHome;
	const homeSnapshotPending = Boolean(currentFrame?.pending || returningHome);
	const [frames, setFrames] = useState<NezhaWebsocketResponse[]>([]);
	const [connected, setConnected] = useState(false);
	const [visitorFeed, setVisitorFeed] = useState<VisitorFeed>("waiting");
	const [loadError, setLoadError] = useState<Error | null>(null);
	const resume = useRef<() => void>(() => {});
	const history = useQuery({
		...historyQuery(
			detailId ?? "",
			"realtime",
			[config.historySession ?? 0, config.authorization].join(":"),
		),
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
		const setFrame = (data: NezhaWebsocketResponse | null, pending = false) =>
			setScopedFrame({ scope, identity, data, pending });
		setLoadError(null);
		setFrames([]);
		if (
			snapshots.current.authorization !== trafficScope.authorization ||
			snapshots.current.historySession !== trafficScope.historySession
		) {
			snapshots.current = {
				authorization: trafficScope.authorization,
				historySession: trafficScope.historySession,
				scopes: new Map(),
				homeFrame: null,
			};
		}
		const previousHome = home ? snapshots.current.homeFrame : null;
		let awaitingFreshHome = previousHome !== null;
		let restoreTimer: number | undefined;
		const finishHomeRestore = () => {
			awaitingFreshHome = false;
			window.clearTimeout(restoreTimer);
			restoreTimer = undefined;
		};
		setFrame(previousHome, awaitingFreshHome);
		if (awaitingFreshHome) {
			restoreTimer = window.setTimeout(() => {
				// Still wait for a current snapshot, but stop presenting old
				// online status if the return request stalls or fails.
				if (awaitingFreshHome) setFrame(null);
			}, homeRestoreGrace);
		}
		if (!scope) return;
		setVisitorFeed(navigator.onLine === false ? null : "waiting");

		let active = true;
		let expired = false;
		let accessDenied = false;
		let ws: WebSocket | undefined;
		let fetching: AbortController | undefined;
		let socketRetry: number | undefined;
		let snapshotRetry: number | undefined;
		let heartbeatTimer: number | undefined;
		let handshakeTimer: number | undefined;
		let visitorTimer: number | undefined;
		let publishTimer: number | undefined;
		let lifetimeTimer: number | undefined;
		let statusTimer: number | undefined;
		let socketAttempts = 0;
		let snapshotAttempts = 0;
		let subscription = "";
		let chartSubscribed=false;
		const notifyLatency=(event:TaskLatencyEvent)=>{for(const listener of latencyFeed.listeners)listener(event);};
		let received = false;
		let previouslyOnline = new Set<string>();
		let keepOnlineUntil = 0;
		let cached = snapshots.current.scopes.get(scope);
		const canRun = () =>
			active &&
			!expired &&
			!accessDenied &&
			!document.hidden &&
			navigator.onLine !== false;

		const publish = () => {
			window.clearTimeout(publishTimer);
			window.clearTimeout(statusTimer);
			publishTimer = statusTimer = undefined;
			if (!cached || awaitingFreshHome) return;
			const snapshot = projectSnapshot(cached.nodes.values(), cached.display);
			if (snapshot.now < keepOnlineUntil) {
				for (const server of snapshot.servers) {
					if (previouslyOnline.has(server.id)) server.online = true;
				}
				snapshot.online = snapshot.servers.filter(
					(server) => server.online,
				).length;
			}
			previouslyOnline = new Set(
				snapshot.servers.filter((server) => server.online).map(({ id }) => id),
			);
			if (home) snapshots.current.homeFrame = snapshot;
			setFrame(snapshot);
			const expires = snapshot.servers.reduce(
				(earliest, server) =>
					server.online
						? Math.min(
								earliest,
								Math.max(
									keepOnlineUntil,
									Date.parse(server.last_active) + onlineWindow,
								),
							)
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

		function freezeOnlineStatus() {
			if (previouslyOnline.size === 0) return;
			// Disconnected browsers cannot confirm that their nodes have gone offline.
			keepOnlineUntil = Infinity;
			window.clearTimeout(statusTimer);
			statusTimer = undefined;
		}

		function resumeOnlineStatus() {
			if (keepOnlineUntil !== Infinity) return;
			keepOnlineUntil = Date.now() + resumeStatusGrace;
		}

		function closeSocket() {
			window.clearTimeout(lifetimeTimer);
			window.clearTimeout(handshakeTimer);
			window.clearTimeout(visitorTimer);
			window.clearInterval(heartbeatTimer);
			lifetimeTimer =
				handshakeTimer =
				heartbeatTimer =
				visitorTimer =
					undefined;
			subscription = "";
			if (ws) {
				ws.onclose = ws.onopen = ws.onmessage = null;
				ws.close();
				ws = undefined;
			}
			chartSubscribed=false;
			if (latencyFeed.ready) {
				latencyFeed.ready=false;
				notifyLatency({type:"disconnected"});
			}
			setConnected(false);
		}

		function clearRetries() {
			window.clearTimeout(socketRetry);
			window.clearTimeout(snapshotRetry);
			socketRetry = snapshotRetry = undefined;
		}

		function stop() {
			clearRetries();
			window.clearTimeout(publishTimer);
			window.clearTimeout(statusTimer);
			publishTimer = statusTimer = undefined;
			fetching?.abort();
			fetching = undefined;
			closeSocket();
		}

		function retrySocket() {
			freezeOnlineStatus();
			closeSocket();
			if (canRun()) setVisitorFeed("fallback");
			if (!canRun() || socketRetry !== undefined) return;
			socketRetry = window.setTimeout(() => {
				socketRetry = undefined;
				connect();
			}, retryDelay(socketAttempts++));
		}

		function send(socket: WebSocket, message: object) {
			try {
				socket.send(JSON.stringify(message));
				return true;
			} catch {
				retrySocket();
				return false;
			}
		}

		function syncSubscription() {
			if (!ws || ws.readyState !== WebSocket.OPEN || !cached) return;
			const ids = detailId
				? [detailId]
				: [...cached.nodes.keys()].slice(0, 500);
			const key = ids.join(",");
			if (
				key !== subscription &&
				send(ws, { type: "subscribe", scope: detailId ?? "all", ids })
			)
				subscription = key;
		}

		function syncLatency() {
			if(!ws||ws.readyState!==WebSocket.OPEN||!detailId||subscription!==detailId)return;
			const wants=latencyFeed.listeners.size>0;
			if(wants===chartSubscribed)return;
			if(send(ws,{type:wants?"taskLatencySubscribe":"taskLatencyUnsubscribe",node:detailId})){
				chartSubscribed=wants;
				if(!wants)latencyFeed.ready=false;
			}
		}
		latencyFeed.sync=syncLatency;
		function connect() {
			if (!canRun() || ws || !cached?.nodes.size) return;
			let socket: WebSocket;
			try {
				socket = new WebSocket(liveUrl(detailId));
			} catch {
				retrySocket();
				return;
			}
			ws = socket;
			handshakeTimer = window.setTimeout(retrySocket, requestTimeout);
			let unanswered = 0;
			let hasVisitorFeed = false;
			socket.onopen = () => {
				window.clearTimeout(handshakeTimer);
				syncSubscription();
				syncLatency();
				if (ws !== socket) return;
				setConnected(true);
				setVisitorFeed("waiting");
				visitorTimer = window.setTimeout(() => {
					if (ws === socket && !hasVisitorFeed) setVisitorFeed("fallback");
				}, visitorHelloTimeout);
				if (keepOnlineUntil === Infinity) {
					resumeOnlineStatus();
					publish();
				}
				if (socketAttempts > 0 && snapshotRetry === undefined)
					void refreshSnapshot();
				heartbeatTimer = window.setInterval(() => {
					if (unanswered === 2) retrySocket();
					else if (send(socket, { type: "ping" })) unanswered++;
				}, heartbeatInterval);
				if (config.frontend_ws_timeout_minutes > 0) {
					lifetimeTimer = window.setTimeout(() => {
						expired = true;
						stop();
						setVisitorFeed("fallback");
					}, config.frontend_ws_timeout_minutes * 60_000);
				}
			};
			socket.onclose = retrySocket;
			socket.onmessage = ({ data }) => {
				if (ws !== socket || typeof data !== "string" || !cached) return;
				let message: {
					type?: string;
					updates?: MonitorUpdate[];
					onlineVisitors?: unknown;
					node?: unknown;
					live?: unknown;
					archive?: unknown;
				} | null;
				try {
					message = JSON.parse(data);
				} catch {
					return;
				}
				if (!message || typeof message !== "object") return;
				if (chartSubscribed&&detailId&&message.node===detailId) {
					if(message.type==="taskLatencyReady"&&!latencyFeed.ready) {
						latencyFeed.ready=true;
						notifyLatency({type:"ready"});
						return;
					}
					if(message.type==="taskLatency"&&latencyFeed.ready) {
						const feed=parseTaskLatencyFrame(message);
						if(feed)notifyLatency(feed);
						return;
					}
				}
				if (message.type === "hello" || message.type === "visitorCount") {
					const count = parseOnlineVisitors(message.onlineVisitors);
					if (count !== null) {
						hasVisitorFeed = true;
						window.clearTimeout(visitorTimer);
						setVisitorFeed(count);
					} else if (!hasVisitorFeed && message.type === "hello") {
						// An old Worker sends hello without an online visitor count.
						window.clearTimeout(visitorTimer);
						setVisitorFeed("fallback");
					}
					return;
				}
				if (message.type === "pong") {
					unanswered = 0;
					socketAttempts = 0;
				}
				if (message.type !== "batchUpdate" || !Array.isArray(message.updates))
					return;
				unanswered = 0;
				socketAttempts = 0;
				dispatchLinkTraffic(message.updates, cached.nodes, trafficListeners);
				updateNodes(cached.nodes, message.updates);
				received = true;
				publishTimer ??= window.setTimeout(publish, 1000);
			};
		}

		async function refreshSnapshot() {
			if (!canRun() || fetching) return;
			const request = new AbortController();
			fetching = request;
			const timeout = window.setTimeout(() => request.abort(), requestTimeout);
			try {
				const result = await fetchNodes(detailId, request.signal);
				if (!canRun() || request.signal.aborted) return;
				latencyFeed.clock=result.latencySeedClock??null;
				const nodes = new Map(result.servers.map((node) => [node.id, node]));
				attachTrafficPreview(nodes, result.trafficPreview);
				const updates = result.latestReportUpdates ?? [];
				dispatchLinkTraffic(updates, nodes, trafficListeners);
				updateNodes(nodes, updates);
				keepNewerMeasurements(nodes, cached?.nodes);
				cached = { nodes, display: result.sysConfig };
				snapshots.current.scopes.set(scope!, cached);
				snapshotAttempts = 0;
				setLoadError(null);
				resumeOnlineStatus();
				finishHomeRestore();
				publish();
				if (nodes.size === 0) {
					closeSocket();
					setVisitorFeed("fallback");
				} else if (ws) syncSubscription();
				else if (socketRetry === undefined) connect();
			} catch (cause) {
				if (!canRun() || fetching !== request) return;
				if (
					cause instanceof ApiError &&
					[401, 403, 404].includes(cause.status)
				) {
					accessDenied = true;
					latencyFeed.clock=null;
					finishHomeRestore();
					if (home) snapshots.current.homeFrame = null;
					stop();
					cached = undefined;
					snapshots.current.scopes.delete(scope!);
					setFrame(null);
					setFrames([]);
					setVisitorFeed("fallback");
					setLoadError(cause);
					if (cause.status === 401) window.location.assign(adminUrl);
					return;
				}
				if (!cached && cause instanceof Error) {
					setLoadError(cause);
					setVisitorFeed("fallback");
				}
				snapshotRetry = window.setTimeout(() => {
					snapshotRetry = undefined;
					void refreshSnapshot();
				}, retryDelay(snapshotAttempts++));
			} finally {
				window.clearTimeout(timeout);
				if (fetching === request) fetching = undefined;
			}
		}

		function start() {
			if (!canRun()) return;
			clearRetries();
			socketAttempts = snapshotAttempts = 0;
			if (cached) publish();
			connect();
			void refreshSnapshot();
		}

		resume.current = () => {
			expired = accessDenied = false;
			freezeOnlineStatus();
			stop();
			start();
		};

		const onVisibility = () => {
			if (document.hidden) {
				freezeOnlineStatus();
				stop();
				setVisitorFeed("waiting");
			} else start();
		};
		const onOffline = () => {
			freezeOnlineStatus();
			stop();
			setVisitorFeed(null);
		};
		document.addEventListener("visibilitychange", onVisibility);
		window.addEventListener("online", start);
		window.addEventListener("offline", onOffline);
		start();
		return () => {
			active = false;
			finishHomeRestore();
			stop();
			resume.current = () => {};
			latencyFeed.sync=()=>{};
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("online", start);
			window.removeEventListener("offline", onOffline);
		};
	}, [
		config.frontend_ws_timeout_minutes,
		detailId,
		home,
		identity,
		scope,
		trafficScope,
		trafficListeners,
		latencyFeed,
	]);

	return (
		<WebSocketContext.Provider
			value={{
				lastData: frame,
				homeSnapshotPending,
				visitorFeed,
				connected,
				messageHistory:
					!detailId || !currentFrame ? [] :
						frames.length < 30
							? [...frames, ...seededFrames].slice(0, 30)
							: frames,
				reconnect: () => resume.current(),
				loadError,
				subscribeLinkTraffic,
				getTaskLatencySeedAnchor,
				subscribeTaskLatency,
			}}
		>
			{children}
		</WebSocketContext.Provider>
	);
}
