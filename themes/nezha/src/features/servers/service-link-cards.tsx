import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	type CSSProperties,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";
import { WebSocketContext } from "@/context/websocket-context";
import { ApiError } from "@/lib/http";
import {
	fetchLinkTrafficHistory,
	fetchServiceLinks,
	monitorOrigin,
	type ServiceLink,
	type StandaloneSubscriptionLink,
} from "@/lib/monitor-api";
import { subscriptionTraffic, subscriptionTrafficHistory } from "@/lib/subscription-traffic-history";
import type { NezhaServer } from "@/types/nezha-api";

import "./cali-link-cards.css";
import { ServiceLinkPoolQuota } from "./service-link-pool";
import { ServiceLinkSubscriptionQuota } from "./service-link-subscription-quota";

import {
	CaliLinkTrafficChart,
	mergeTrafficSamples,
	type TrafficSample,
} from "./cali-link-traffic-chart";

function resetInDays(day: number | undefined, now: Date) {
	if (!day || !Number.isInteger(day) || day > 31 || day < 1) return null;
	const year = now.getFullYear(),
		month = now.getMonth();
	const at = (m: number) =>
		new Date(year, m, Math.min(day, new Date(year, m + 1, 0).getDate()));
	const current = at(month);
	return Math.ceil(
		((current > now ? current : at(month + 1)).getTime() - now.getTime()) /
			86_400_000,
	);
}

function Metric({ label, value }: { label: string; value: number | null }) {
	return (
		<div className="link-metric">
			<span className="link-metric-label">{label}</span>
			<span className="link-metric-value">
				<strong>
					{value === null ? "—" : ((value * 8) / 1_000_000).toFixed(2)}
				</strong>
				<small>Mbps</small>
			</span>
		</div>
	);
}

function LinkCard({
	link,
	server,
}: {
	link: ServiceLink;
	server: NezhaServer;
}) {
	const { t } = useTranslation();
	const { authorization, historySession } = useSiteConfig();
	const queryClient = useQueryClient();
	const key = useMemo(
		() =>
			[
				"link-traffic-buffer",
				monitorOrigin,
				authorization,
				historySession,
				server.id,
			] as const,
		[authorization, historySession, server.id],
	);
	const [samples, setSamples] = useState<TrafficSample[]>(
		() => mergeTrafficSamples([], queryClient.getQueryData<TrafficSample[]>(key) ?? []),
	);
	const hasCachedCurve = useRef(samples.length >= 2);
	const { subscribeLinkTraffic } = useContext(WebSocketContext);
	const receivedRawTraffic = useRef(false);
	const saveSamples = useCallback(
		(history: TrafficSample[], live: TrafficSample[]) => {
			const cached = queryClient.getQueryData<TrafficSample[]>(key) ?? [];
			const next = mergeTrafficSamples(history, [...cached, ...live]);
			if (
				cached.length === next.length &&
				cached.every(
					(point, index) =>
						point.at === next[index].at && point.speed === next[index].speed,
				)
			)
				return;
			queryClient.setQueryData(key, next);
			setSamples(next);
		},
		[key, queryClient],
	);
	useEffect(
		() =>
			subscribeLinkTraffic(server.id, (batch) => {
				saveSamples([], batch);
				receivedRawTraffic.current = true;
			}),
		[saveSamples, server.id, subscribeLinkTraffic],
	);
	const [inView, setInView] = useState(!("IntersectionObserver" in window));
	const card = useRef<HTMLElement>(null);
	useEffect(() => {
		if (!card.current || !("IntersectionObserver" in window)) return;
		const observer = new IntersectionObserver((items) => {
			if (items.some((item) => item.isIntersecting)) {
				setInView(true);
				observer.disconnect();
			}
		});
		observer.observe(card.current);
		return () => observer.disconnect();
	}, []);
	const online = server.online === true;
	const up = server.state.net_out_speed;
	const down = server.state.net_in_speed;
	const { last_active } = server;
	const history = useQuery({
		queryKey: [
			"link-traffic-history",
			monitorOrigin,
			authorization,
			historySession,
			server.id,
		],
		queryFn: ({ signal }) => fetchLinkTrafficHistory(server.id, signal),
		enabled: inView && online,
		refetchOnWindowFocus: true,
		refetchOnReconnect: false,
		staleTime: 90_000,
		retry: false,
	});
	useEffect(() => {
		if (!online || !Number.isFinite(up) || !Number.isFinite(down)) return;
		const historic = Array.isArray(history.data)
			? history.data.flatMap((row) => {
					const at = Number(row.timestamp);
					const numeric = (v: unknown) =>
						typeof v === "number" || (typeof v === "string" && v.trim() !== "")
							? Number(v)
							: NaN;
					const input = numeric(row.net_in_speed),
						output = numeric(row.net_out_speed);
					return Number.isFinite(at) &&
						at > 0 &&
						at <= 8.64e15 &&
						Number.isFinite(input) &&
						input >= 0 &&
						Number.isFinite(output) &&
						output >= 0
						? [{ at: new Date(at).toISOString(), speed: input + output }]
						: [];
				})
			: [];
		// A delayed history response cannot replace already received live data.
		// Once raw data is available, avoid plotting the same reading again
		// with the snapshot's last-report timestamp.
		const fallback = receivedRawTraffic.current
			? []
			: [{ at: last_active, speed: up + down }];
		saveSamples([...historic, ...fallback], []);
	}, [last_active, online, up, down, history.data, saveSamples]);
	const limit = link.node.traffic_limit;
	const quota = server.trafficQuota;
	const mode =
		quota?.mode === "total"
			? "sum"
			: quota?.mode === "ul"
				? "up"
				: quota?.mode === "dl"
					? "down"
					: quota?.mode;
	const remaining =
		typeof limit === "number" &&
		limit > 0 &&
		typeof quota?.used === "number" &&
		mode === link.node.traffic_limit_type
			? Math.max(0, limit - quota.used)
			: null;
	const fraction =
		remaining !== null && limit ? Math.min(1, remaining / limit) : 0;
	const now = new Date();
	const reset = link.pool
		? (link.pool.available ? link.pool.nextResetAt : link.pool.billingWindow?.nextResetAt)
		: quota?.nextResetAt;
	const days =
		typeof reset === "number" && reset > 0
			? Math.max(0, Math.ceil((reset - now.getTime()) / 86_400_000))
			: !link.pool && !quota?.preciseReset
				? resetInDays(quota?.resetDay, now)
				: null;
	const presentation = link.presentation;
	const offline = presentation?.sourceOffline === true || (server.online === false && Date.parse(last_active) > 0);
	const warning = presentation?.warning;
	const badge = offline ? "offline" : warning;
	const name = link.name ?? server.name;
	const [balance, unit] =
		remaining === null
			? ["", ""]
			: remaining >= 1024 ** 4
				? [(remaining / 1024 ** 4).toFixed(2), "TiB"]
				: [(remaining / 1024 ** 3).toFixed(1), "GiB"];
	return (
		<article
			ref={card}
			className={offline ? "link-card is-offline" : "link-card"}
		>
			<header>
				<div className="link-heading">
					<h3 className="link-title">
						{name}
						{days !== null && (
							<span
								className="link-reset"
								title={t("serviceLinks.reset", { days })}
							>
								<svg
									className="link-reset-icon"
									viewBox="0 0 16 16"
									fill="none"
									stroke="currentColor"
									strokeWidth="1.3"
									strokeLinecap="round"
									strokeLinejoin="round"
									aria-hidden="true"
								>
									<rect x="2.2" y="3.2" width="11.6" height="10.6" rx="2" />
									<path d="M2.2 6.4h11.6M5.2 2v3M10.8 2v3M5.2 9.2h1.6M9.2 9.2h1.6M5.2 11.8h1.6M9.2 11.8h1.6" />
								</svg>
								<span>{t("serviceLinks.days", { days })}</span>
							</span>
						)}
					</h3>
					{badge && (
						<span className="link-status-badge" data-state={badge}>
							<span className="link-status-dot" aria-hidden="true" />
							<span className="link-status-label">
								{t(`serviceLinks.status.${badge}`)}
							</span>
						</span>
					)}
				</div>
				{link.pool ? <ServiceLinkPoolQuota pool={link.pool} /> : remaining !== null && (
					<div className="link-usage" title={t("serviceLinks.remaining")}>
						<div className="link-usage-text">
							<span className="link-usage-value">
								<strong>{balance}</strong>
								<small>{unit}</small>
							</span>
						</div>
						<svg
							className="link-ring"
							viewBox="0 0 36 36"
							aria-hidden="true"
							style={
								{ "--ring-hue": Math.round(fraction * 110) } as CSSProperties
							}
						>
							<circle className="link-ring-track" cx="18" cy="18" r="15" />
							<circle
								className="link-ring-fill"
								cx="18"
								cy="18"
								r="15"
								style={{ strokeDashoffset: 94.25 * (1 - fraction) }}
							/>
						</svg>
					</div>
				)}
			</header>
			<div className="link-body">
				<div className="link-metrics">
					<Metric
						label={t("serviceLinks.up")}
						value={online && Number.isFinite(up) ? up : null}
					/>
					<Metric
						label={t("serviceLinks.down")}
						value={online && Number.isFinite(down) ? down : null}
					/>
				</div>
				<div className={warning ? `link-chart is-loss-${warning}` : "link-chart"}>
					{online && (
						<CaliLinkTrafficChart
							points={samples}
							restoreCurve={hasCachedCurve.current}
							label={t("serviceLinks.trend")}
							warning={warning}
						/>
					)}
				</div>
				{offline && <span className="link-offline-empty">—</span>}
			</div>
			{!offline && Boolean(presentation?.checks?.length) && (
				<details className="link-probe">
					<summary>{t("serviceLinks.checks")}</summary>
					<div className="link-checks">
						{presentation?.checks?.map((check,index) => (
							<p key={index}>{check.nodeName} · {check.taskName} · {check.latencyMs === null ? "—" : `${check.latencyMs.toFixed(1)} ms`}</p>
						))}
					</div>
				</details>
			)}
		</article>
	);
}

// The subscription can exist without any monitored service. Associated nodes
// contribute only visible/online measurements; no synthetic node or zero sample.
export function aggregateSubscriptionRates(
	link: Pick<StandaloneSubscriptionLink, "serviceNodeIds" | "allowPartialOnline">,
	nodes: ReadonlyMap<string, NezhaServer>,
) {
	const members = link.serviceNodeIds.map(id => nodes.get(id));
	return subscriptionTraffic(members.map(() => undefined), link.allowPartialOnline, members, Date.now()).rates;
}

const subscriptionHistoryTimeoutMs = 5_000;
const noTrendSamples: TrafficSample[] = [];

async function fetchSubscriptionHistory(id: string, signal: AbortSignal) {
	const request = new AbortController();
	const abort = () => request.abort(signal.reason);
	if (signal.aborted) abort();
	else signal.addEventListener("abort", abort, { once: true });
	const timer = window.setTimeout(() => request.abort(), subscriptionHistoryTimeoutMs);
	try {
		return await fetchLinkTrafficHistory(id, request.signal);
	} finally {
		window.clearTimeout(timer);
		signal.removeEventListener("abort", abort);
	}
}

const resumeAfterHiddenMs = 8_000;
const resumeWaitMs = 12_000;

type SubscriptionRates = NonNullable<ReturnType<typeof subscriptionTraffic>["rates"]>;

function useSubscriptionResume(
	rates: SubscriptionRates | null,
	canHold: boolean,
	curvePoints: TrafficSample[],
	showTrend: boolean,
) {
	const last = useRef<{ rates: SubscriptionRates; points: TrafficSample[]; trend: boolean } | null>(null);
	const [deadline, setDeadline] = useState(0);
	const hiddenAt = useRef<number | null>(null);

	const recovering = canHold && deadline > Date.now() &&
		(!rates || (last.current?.trend === true && !showTrend));
	useEffect(() => {
		if (!canHold) last.current = null;
		else if (rates && !recovering) last.current = { rates, points: curvePoints, trend: showTrend };
		if (deadline && !recovering) setDeadline(0);
	}, [canHold, rates, curvePoints, showTrend, deadline, recovering]);

	useEffect(() => {
		const onVisibility = () => {
			if (document.hidden) {
				hiddenAt.current = Date.now();
				setDeadline(0);
				return;
			}
			const since = hiddenAt.current;
			hiddenAt.current = null;
			if (since !== null && Date.now() - since >= resumeAfterHiddenMs && last.current)
				setDeadline(Date.now() + resumeWaitMs);
		};
		document.addEventListener("visibilitychange", onVisibility);
		return () => document.removeEventListener("visibilitychange", onVisibility);
	}, []);

	useEffect(() => {
		if (!deadline) return;
		const timer = window.setTimeout(() => setDeadline(0), Math.max(0, deadline - Date.now()));
		return () => window.clearTimeout(timer);
	}, [deadline]);

	return recovering ? last.current : null;
}

function SubscriptionCard({
	link, nodes, onRefreshing,
}: {
	link: StandaloneSubscriptionLink;
	nodes: ReadonlyMap<string, NezhaServer>;
	onRefreshing: (id: string, refreshing: boolean) => void;
}) {
	const {t} = useTranslation();
	const {authorization, historySession} = useSiteConfig();
	const queryClient = useQueryClient();
	const key = useMemo(() => ["subscription-traffic", monitorOrigin, authorization, historySession, link.id,
		link.allowPartialOnline, link.serviceNodeIds.join(",")] as const,
		[authorization, historySession, link.id, link.allowPartialOnline, link.serviceNodeIds]);
	const histories = useQueries({queries:link.serviceNodeIds.map(id=>({
		queryKey:["link-traffic-history",monitorOrigin,authorization,historySession,id] as const,
		queryFn:({signal}:{signal:AbortSignal})=>fetchSubscriptionHistory(id,signal),
		enabled:nodes.has(id),
		staleTime:90_000,
		retry:false,
		// Returning after a suspended tab may have missed several live reports.
		refetchOnWindowFocus:true,
		refetchOnReconnect:true,
	}))});
	const awaitingHistory = histories.some(query=>query.isLoading);
	const members = link.serviceNodeIds.map(id => nodes.get(id));
	// History access and the current authorized node feed are independent.
	const denied = histories.map(({ error }) =>
		error instanceof ApiError && [401, 403, 404].includes(error.status));
	const historyRows = histories.map((query, i) => members[i] && !denied[i] ? query.data : undefined);
	const now = Date.now();
	const { samples, live, rates, expiresAt } = subscriptionTraffic(
		historyRows, link.allowPartialOnline, members, now,
	);
	// An aggregate cache cannot be decomposed if one member loses access.
	const canReuse = members.every(Boolean) && !denied.some(Boolean);
	const cached = canReuse ? queryClient.getQueryData<TrafficSample[]>(key) ?? [] : [];
	const chartSamples = mergeTrafficSamples(samples, [...cached, ...live], now);
	// Only an in-app return with a previously buffered curve skips the intro.
	// Multiple raw reports in the first REST response are not a prior reveal.
	const [restoreCurve] = useState(() => mergeTrafficSamples(
		subscriptionTrafficHistory(historyRows, link.allowPartialOnline), cached, now,
	).length >= 2);
	const [, refresh] = useState(0);
	useEffect(() => {
		if (expiresAt === undefined) return;
		const timer = window.setTimeout(() => refresh(n => n + 1), Math.max(1, expiresAt - Date.now() + 1));
		return () => window.clearTimeout(timer);
	}, [expiresAt]);
	useEffect(() => {
		if (!canReuse) {
			queryClient.removeQueries({ queryKey: key, exact: true });
			return;
		}
		// Never store a wall-clock projection: e.g. when B ages out, the
		// partial readout changes, but A's last timestamp still belongs to A+B.
		const next = mergeTrafficSamples(cached, live, now);
		if (cached.length === next.length && cached.every((p, i) =>
			p.at === next[i].at && p.speed === next[i].speed)) return;
		queryClient.setQueryData(key, next);
	}, [canReuse, cached, key, live, now, queryClient]);
	const [trendStarted, setTrendStarted] = useState(false);
	const [hadCurve, setHadCurve] = useState(restoreCurve);
	// On a cold start, show the original loading wave, not a live-only
	// curve that would suddenly expand when the older points arrive.
	const curvePoints = !hadCurve && awaitingHistory ? noTrendSamples : chartSamples;
	const ready = curvePoints.length >= 2;
	const showTrend = rates !== null && (ready || !hadCurve);
	useEffect(() => {
		if (showTrend) setTrendStarted(true);
		if (showTrend && ready) setHadCurve(true);
	}, [ready, showTrend]);
	// Only keep a previous aggregate while every member is still visible and
	// none is explicitly offline. Held rates never enter the sample buffer.
	const held = useSubscriptionResume(
		rates, canReuse && members.every(node => node?.online === true),
		curvePoints, showTrend,
	);
	const refreshing = held !== null;
	useEffect(() => {
		if (!refreshing) return;
		onRefreshing(link.id, true);
		return () => onRefreshing(link.id, false);
	}, [link.id, onRefreshing, refreshing]);
	const displayedRates = rates ?? held?.rates;
	const displayedTrend = held?.trend ?? showTrend;
	const expiry = link.subscription.available ? link.subscription.expiresAt : undefined;
	const days = expiry === undefined ? null : Math.max(0, Math.ceil((expiry - Date.now()) / 86_400_000));
	const offline = !rates && link.serviceNodeIds.some(id => {
		const node = nodes.get(id);
		return node?.online === false && Date.parse(node.last_active) > 0;
	});
	return <article className={offline ? "link-card is-offline" : "link-card"} data-subscription-card="">
		<header>
			<div className="link-heading">
				<h3 className="link-title">{link.name}{days !== null &&
					<span className="link-reset" title={t("serviceLinks.subscription.expiresIn", {days})}>
						<svg className="link-reset-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
							<rect x="2.2" y="3.2" width="11.6" height="10.6" rx="2" /><path d="M2.2 6.4h11.6M5.2 2v3M10.8 2v3M5.2 9.2h1.6M9.2 9.2h1.6M5.2 11.8h1.6M9.2 11.8h1.6" />
						</svg>{t("serviceLinks.days", {days})}
					</span>}
				</h3>
				{offline && <span className="link-status-badge" data-state="offline"><span className="link-status-dot" aria-hidden="true"/>{t("serviceLinks.status.offline")}</span>}
			</div>
			<ServiceLinkSubscriptionQuota subscription={link.subscription} />
		</header>
		{link.serviceNodeIds.length > 0 && <div className="link-body">
			<div className="link-metrics" data-refreshing={refreshing && !rates || undefined}>
				<Metric label={t("serviceLinks.up")} value={displayedRates?.up ?? null} />
				<Metric label={t("serviceLinks.down")} value={displayedRates?.down ?? null} />
			</div>
			<div className="link-chart">
				{/* No live reading is not a fresh mount: hide the chart during
				    the gap, but keep its reveal state for the next report. */}
				{(displayedTrend || trendStarted) && <div className="h-full" hidden={!displayedTrend}>
					<CaliLinkTrafficChart points={held?.points ?? curvePoints}
						resumeAfterGap smoothCatchUp paused={refreshing} restoreCurve={restoreCurve} label={t("serviceLinks.trend")} />
				</div>}
			</div>
			{offline && <span className="link-offline-empty">—</span>}
		</div>}
	</article>;
}

export default function ServiceLinkCards({
	servers,
}: {
	servers: NezhaServer[];
}) {
	const { t } = useTranslation();
	const { authorization, historySession } = useSiteConfig();
	const query = useQuery({
		queryKey: ["service-links", monitorOrigin, authorization, historySession],
		queryFn: async ({ signal }) => {
			try {
				return await fetchServiceLinks(signal);
			} catch (error) {
				// A policy change replaces cached cards, unlike a transient failure.
				if (error instanceof ApiError && [401, 403, 404].includes(error.status))
					return null;
				throw error;
			}
		},
		retry: false,
		// Keep successful cards across an in-app return; still revalidate on mount.
		gcTime: 5 * 60_000,
		refetchInterval: 60_000,
	});
	const [refreshingCards, setRefreshingCards] = useState<ReadonlySet<string>>(() => new Set());
	const onRefreshing = useCallback((id: string, refreshing: boolean) => {
		setRefreshingCards(previous => {
			if (previous.has(id) === refreshing) return previous;
			const next = new Set(previous);
			if (refreshing) next.add(id);
			else next.delete(id);
			return next;
		});
	}, []);
	const nodes = new Map(servers.map((server) => [server.id, server]));
	const cards = (query.data ?? []).flatMap((link) => {
		if (link.kind === "subscription") {
			return [<SubscriptionCard key={JSON.stringify([historySession ?? 0, authorization, link.id, link.allowPartialOnline, link.serviceNodeIds])} link={link} nodes={nodes} onRefreshing={onRefreshing} />];
		}
		const server = nodes.get(link.node.uuid);
		return server
			? [
					<LinkCard
						key={`${historySession ?? 0}:${authorization}:${server.id}`}
						link={link}
						server={server}
					/>,
				]
			: [];
	});
	const unavailable = query.data === null || (query.isError && !cards.length);
	if (query.isPending)
		return (
			<div
				className="mt-4 grid place-items-center py-4"
				role="status"
				aria-label={t("serviceLinks.loading")}
			>
				<span
					className="size-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"
					aria-hidden="true"
				/>
			</div>
		);
	return (
		<section
			aria-label={t("serverControls.services")}
			className="cali-link-pane mt-4"
		>
			{refreshingCards.size > 0 && !unavailable && createPortal(
				<>
					<div className="link-resume-flash" aria-hidden="true" />
					<div className="link-resume-capsule" role="status">
						<span className="link-resume-spinner" aria-hidden="true" />
						{t("refreshing")}
					</div>
				</>,
				document.body,
			)}
			{unavailable || !cards.length ? (
				<p className="col-span-full py-3 text-center text-sm text-muted-foreground">
					{t(unavailable ? "serviceLinks.unavailable" : "serviceLinks.empty")}
				</p>
			) : (
				<div className="link-cards">{cards}</div>
			)}
		</section>
	);
}
