import { useQuery } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";
import {
	fetchServiceLinks,
	monitorOrigin,
	type ServiceLink,
} from "@/lib/monitor-api";
import type { NezhaServer } from "@/types/nezha-api";

import "./cali-link-cards.css";

type Sample = { at: string; speed: number };

// Monotone curve from Cali-Lite's preloadCurve. Feed only measured samples.
function curvePath(points: [number, number][]) {
	const slopes = points
		.slice(1)
		.map(([x, y], i) => (y - points[i][1]) / (x - points[i][0]));
	const tangent = points.map((_, i) =>
		i === 0
			? slopes[0]
			: i === points.length - 1
				? slopes[i - 1]
				: slopes[i - 1] * slopes[i] <= 0
					? 0
					: (slopes[i - 1] + slopes[i]) / 2,
	);
	const position = (x: number, y: number) => `${x.toFixed(2)} ${y.toFixed(2)}`;
	let path = `M${position(...points[0])}`;
	if (points.length === 2) return `${path} L${position(...points[1])}`;
	for (const [i, slope] of slopes.entries()) {
		if (slope === 0) {
			tangent[i] = tangent[i + 1] = 0;
		} else {
			const a = tangent[i] / slope,
				b = tangent[i + 1] / slope;
			const sum = a * a + b * b;
			if (sum > 9) {
				const scale = 3 / Math.sqrt(sum);
				tangent[i] = scale * a * slope;
				tangent[i + 1] = scale * b * slope;
			}
		}
	}
	for (let i = 0; i < points.length - 1; i++) {
		const [x, y] = points[i],
			[nx, ny] = points[i + 1],
			span = (nx - x) / 3;
		path += ` C${position(x + span, y + tangent[i] * span)} ${position(nx - span, ny - tangent[i + 1] * span)} ${position(nx, ny)}`;
	}
	return path;
}

function Trend({ points, label }: { points: Sample[]; label: string }) {
	const gradient = useId();
	if (points.length < 2) return null;
	const peak = Math.max(1, ...points.map((point) => point.speed));
	const coordinates: [number, number][] = points.map(({ speed }, index) => [
		(index * 100) / (points.length - 1),
		34 - (26 * speed) / peak,
	]);
	const line = curvePath(coordinates);
	return (
		<svg
			viewBox="0 0 100 40"
			preserveAspectRatio="none"
			role="img"
			aria-label={label}
		>
			<defs>
				<linearGradient id={gradient} x1="0%" y1="0%" x2="0%" y2="100%">
					<stop stopColor="currentColor" stopOpacity=".19" />
					<stop offset="1" stopColor="currentColor" stopOpacity=".015" />
				</linearGradient>
			</defs>
			<path d={`${line} L100 40 L0 40 Z`} fill={`url(#${gradient})`} />
			<path
				d={line}
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				vectorEffect="non-scaling-stroke"
			/>
		</svg>
	);
}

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
	const [samples, setSamples] = useState<Sample[]>([]);
	const online = server.online === true;
	const up = server.state.net_out_speed;
	const down = server.state.net_in_speed;
	const { last_active } = server;
	useEffect(() => {
		if (!online || !Number.isFinite(up) || !Number.isFinite(down)) return;
		setSamples((current) =>
			current[current.length - 1]?.at === last_active
				? current
				: [...current.slice(-29), { at: last_active, speed: up + down }],
		);
	}, [last_active, online, up, down]);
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
	const reset = quota?.nextResetAt;
	const days =
		typeof reset === "number" && reset > 0
			? Math.max(0, Math.ceil((reset - now.getTime()) / 86_400_000))
			: !quota?.preciseReset
				? resetInDays(quota?.resetDay, now)
				: null;
	const offline = server.online === false && Date.parse(last_active) > 0;
	const name = link.name ?? server.name;
	const [balance, unit] =
		remaining === null
			? ["", ""]
			: remaining >= 1024 ** 4
				? [(remaining / 1024 ** 4).toFixed(2), "TiB"]
				: [(remaining / 1024 ** 3).toFixed(1), "GiB"];
	return (
		<article className={offline ? "link-card is-offline" : "link-card"}>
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
					{offline && (
						<span className="link-status-badge" data-state="offline">
							<span className="link-status-dot" aria-hidden="true" />
							<span className="link-status-label">
								{t("serviceLinks.offline")}
							</span>
						</span>
					)}
				</div>
				{remaining !== null && (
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
				<div className="link-chart">
					{online && <Trend points={samples} label={t("serviceLinks.trend")} />}
				</div>
				{offline && <span className="link-offline-empty">—</span>}
			</div>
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
		queryFn: ({ signal }) => fetchServiceLinks(signal),
		retry: false,
		gcTime: 0,
		refetchInterval: 60_000,
	});
	const nodes = new Map(servers.map((server) => [server.id, server]));
	const cards = (query.data ?? []).flatMap((link) => {
		const server = nodes.get(link.node.uuid);
		return server
			? [<LinkCard key={server.id} link={link} server={server} />]
			: [];
	});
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
			{query.isError || !cards.length ? (
				<p className="col-span-full py-3 text-center text-sm text-muted-foreground">
					{t(query.isError ? "serviceLinks.unavailable" : "serviceLinks.empty")}
				</p>
			) : (
				<div className="link-cards">{cards}</div>
			)}
		</section>
	);
}
