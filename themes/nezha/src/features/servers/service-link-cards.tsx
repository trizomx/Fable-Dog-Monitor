import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	type CSSProperties,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";
import { WebSocketContext } from "@/context/websocket-context";
import { haloTrafficReading } from "@/lib/halo-traffic-display";
import { ApiError } from "@/lib/http";
import {
	fetchLinkTrafficHistory,
	monitorOrigin,
	type ServiceLink,
	type StandaloneSubscriptionLink,
} from "@/lib/monitor-api";
import { confirmedTrafficOffline, subscriptionTraffic, subscriptionTrafficHistory } from "@/lib/subscription-traffic-history";
import type { NezhaServer } from "@/types/nezha-api";

import "./cali-link-cards.css";
import { ServiceLinkPoolQuota } from "./service-link-pool";
import { ServiceLinkSubscriptionQuota } from "./service-link-subscription-quota";
import { SubscriptionResumeRefresh } from "./subscription-resume-refresh";
import type { ServiceLinksQuery } from "./use-service-links";
import { useHeldLinkReadout } from "./use-held-link-readout";
import { ServiceLinksLoading } from "./service-links-loading";
import { createLinkCollapseGroup, LinkCollapseGroup } from "./link-collapse-group";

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
	const { t } = useTranslation();
	return (
		<div className="link-metric">
			<span className="link-metric-label">{label}</span>
			<span className="link-metric-value">
				{value === null ? (
					<span className="link-metric-pending">{t("serviceLinks.awaitingRate")}</span>
				) : (
					<>
						<strong>{((value * 8) / 1_000_000).toFixed(2)}</strong>
						<small>Mbps</small>
					</>
				)}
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
	const offline = presentation?.sourceOffline === true || confirmedTrafficOffline(server);
	const currentReadout = subscriptionTraffic([undefined], false, [server], Date.now()).readoutRates;
	const displayRates = useHeldLinkReadout(currentReadout, !offline, server.id, JSON.stringify(key));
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
						value={displayRates?.up ?? null}
					/>
					<Metric
						label={t("serviceLinks.down")}
						value={displayRates?.down ?? null}
					/>
				</div>
				<div className={warning ? `link-chart is-loss-${warning}` : "link-chart"}>
					{online && (
						<CaliLinkTrafficChart
							points={samples}
							haloMembers={[server]}
							displayScope={JSON.stringify(key)}
							awaitingSeed={history.isLoading && !hasCachedCurve.current}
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
// The dashboard batches live publications for 1s. Reuse a just-prefetched
// reading, otherwise give one normal publish cycle a chance alongside history.
const subscriptionStartupFreshMs = 1_500;
const subscriptionStartupLiveWaitMs = 1_200;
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

function SubscriptionCard({ link, nodes, noteReadout }: {
	link: StandaloneSubscriptionLink;
	nodes: ReadonlyMap<string, NezhaServer>;
	noteReadout: (link: StandaloneSubscriptionLink, held: boolean) => void;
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
	const { samples, live, rates, expiresAt, readoutRates } = subscriptionTraffic(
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
	const [startupAt] = useState(now);
	const [liveWaitElapsed, setLiveWaitElapsed] = useState(false);
	const [historyOnlyIntro, setHistoryOnlyIntro] = useState(false);
	const online = (member?: NezhaServer) => member?.online === true;
	const canAwaitLive = members.length > 0 && (link.allowPartialOnline
		? members.some(online) : members.every(online));
	const freshAfter = startupAt - subscriptionStartupFreshMs;
	const freshStartupLive = !hadCurve && rates !== null && (link.allowPartialOnline
		? Date.parse(rates.at) >= freshAfter
		: members.every(member => {
			const reading = subscriptionTraffic([undefined], false, [member], now).rates;
			return reading !== null && Date.parse(reading.at) >= freshAfter;
		}));
	const awaitingStartupLive = !hadCurve && canAwaitLive && !freshStartupLive && !liveWaitElapsed;
	useEffect(() => {
		if (!awaitingStartupLive) return;
		const timer = window.setTimeout(() => setLiveWaitElapsed(true), subscriptionStartupLiveWaitMs);
		return () => window.clearTimeout(timer);
	}, [awaitingStartupLive]);

	// Keep the real points accumulating while the canvas is still showing
	// the wave; its first collapse gets history and the freshest live batch.
	const awaitingSeed = !hadCurve && (awaitingHistory || awaitingStartupLive);
	const curvePoints = awaitingSeed ? noTrendSamples : chartSamples;
	const ready = curvePoints.length >= 2;
	const seedFromHistory = !rates && canAwaitLive && ready && (historyOnlyIntro || (!hadCurve && liveWaitElapsed));
	const haloReading = haloTrafficReading(members, link.allowPartialOnline, now);
	const showTrend = (trendStarted && canAwaitLive) || rates !== null || haloReading !== null ||
		(awaitingSeed && canAwaitLive) || seedFromHistory;
	useEffect(() => {
		if (showTrend) setTrendStarted(true);
		if (showTrend && ready) setHadCurve(true);
		if (seedFromHistory) setHistoryOnlyIntro(true);
		else if (rates || !canAwaitLive) setHistoryOnlyIntro(false);
	}, [canAwaitLive, rates, ready, seedFromHistory, showTrend]);
	const expiry = link.subscription.available ? link.subscription.expiresAt : undefined;
	const days = expiry === undefined ? null : Math.max(0, Math.ceil((expiry - Date.now()) / 86_400_000));
	const offline = !rates && members.some(confirmedTrafficOffline);
	const contributors = JSON.stringify(link.allowPartialOnline ?
		members.flatMap(node => node && !confirmedTrafficOffline(node) ? [node.id] : []) :
		link.serviceNodeIds);
	const displayRates = useHeldLinkReadout(
		readoutRates, !offline && members.every(Boolean),
		JSON.stringify([link.serviceNodeIds, contributors]),
		JSON.stringify([monitorOrigin, authorization, historySession, "subscription", link.id]),
	);
	const hasDisplayRates = displayRates !== null;
	useLayoutEffect(() => {
		noteReadout(link, hasDisplayRates);
		return () => noteReadout(link, false);
	}, [hasDisplayRates, link, noteReadout]);
	const plotScope = JSON.stringify([...key, members.map(member => member?.id ?? null), denied]);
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
			<div className="link-metrics">
				<Metric label={t("serviceLinks.up")} value={displayRates?.up ?? null} />
				<Metric label={t("serviceLinks.down")} value={displayRates?.down ?? null} />
			</div>
			<div className="link-chart">
				{/* Keep the canvas mounted across readout timeouts. The display
				    window drops stale geometry independently of the live numbers. */}
				{(showTrend || trendStarted) && <div className="h-full" hidden={!showTrend}>
					<CaliLinkTrafficChart key={plotScope} displayScope={plotScope}
						points={curvePoints} haloMembers={members} haloPartial={link.allowPartialOnline} awaitingSeed={awaitingSeed}
						countPlaceholderTime restoreCurve={restoreCurve} holdCachedPlot={canReuse} label={t("serviceLinks.trend")} />
				</div>}
			</div>
			{offline && <span className="link-offline-empty">—</span>}
		</div>}
	</article>;
}

export default function ServiceLinkCards({
	servers,
	query,
}: {
	servers: NezhaServer[];
	query: ServiceLinksQuery;
}) {
	const { t } = useTranslation();
	const { authorization, historySession } = useSiteConfig();
	const [collapseGroup] = useState(createLinkCollapseGroup);
	const heldReadouts = useRef(new Set<string>());
	const subscriptionScope = useCallback((link: StandaloneSubscriptionLink) =>
		JSON.stringify([historySession ?? 0, authorization, link.id, link.allowPartialOnline, link.serviceNodeIds]),
	[authorization, historySession]);
	const noteReadout = useCallback((link: StandaloneSubscriptionLink, held: boolean) => {
		const scope = subscriptionScope(link);
		if (held) heldReadouts.current.add(scope); else heldReadouts.current.delete(scope);
	}, [subscriptionScope]);
	const hasHeldReadout = (link: StandaloneSubscriptionLink) => heldReadouts.current.has(subscriptionScope(link));
	const nodes = new Map(servers.map((server) => [server.id, server]));
	const cards = (query.data ?? []).flatMap((link) => {
		if (link.kind === "subscription") {
			return [<SubscriptionCard key={subscriptionScope(link)} link={link} nodes={nodes} noteReadout={noteReadout} />];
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
	if (query.isPending) return <ServiceLinksLoading />;
	return (
		<section
			aria-label={t("serverControls.services")}
			className="cali-link-pane mt-4"
		>
			{unavailable || !cards.length ? (
				<p className="col-span-full py-3 text-center text-sm text-muted-foreground">
					{t(unavailable ? "serviceLinks.unavailable" : "serviceLinks.empty")}
				</p>
			) : (
				<>
					<SubscriptionResumeRefresh links={query.data ?? []} nodes={nodes} hasHeldReadout={hasHeldReadout} />
					<LinkCollapseGroup.Provider value={collapseGroup}>
						<div className="link-cards">{cards}</div>
					</LinkCollapseGroup.Provider>
				</>
			)}
		</section>
	);
}
