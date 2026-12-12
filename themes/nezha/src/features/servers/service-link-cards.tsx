import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	type CSSProperties,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";
import { WebSocketContext } from "@/context/websocket-context";
import { ApiError } from "@/lib/http";
import {
	fetchLinkTrafficHistory,
	fetchServiceLinks,
	monitorOrigin,
	type ServiceLink,
} from "@/lib/monitor-api";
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
	const subscriptionExpiry = link.subscription?.available ? link.subscription.expiresAt : undefined;
	const reset = link.subscription ? subscriptionExpiry : link.pool ? (link.pool.available ? link.pool.nextResetAt : undefined) : quota?.nextResetAt;
	const days =
		typeof reset === "number" && reset > 0
			? Math.max(0, Math.ceil((reset - now.getTime()) / 86_400_000))
			: !link.subscription && !link.pool && !quota?.preciseReset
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
								title={t(link.subscription ? "serviceLinks.subscription.expiresIn" : "serviceLinks.reset", { days })}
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
				{link.subscription ? <ServiceLinkSubscriptionQuota subscription={link.subscription} /> : link.pool ? <ServiceLinkPoolQuota pool={link.pool} /> : remaining !== null && (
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
	const nodes = new Map(servers.map((server) => [server.id, server]));
	const cards = (query.data ?? []).flatMap((link) => {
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
