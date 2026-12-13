import { useQueryClient } from "@tanstack/react-query";
import { Liveline, type LivelinePoint } from "liveline";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { LinkCollapseGroup } from "./link-collapse-group";
import { HALO_SAMPLE_MS, HALO_VISIBLE_MS, haloDisplayStep, haloPreviewSeed, haloTrafficReading } from "@/lib/halo-traffic-display";
import type { NezhaServer } from "@/types/nezha-api";
import type { TrafficSample } from "@/lib/link-traffic-feed";
import { TRAFFIC_HISTORY_MS, TRAFFIC_MAX_POINTS } from "@/lib/monitor-metrics";

export type { TrafficSample } from "@/lib/link-traffic-feed";

export { TRAFFIC_HISTORY_MS };

export function mergeTrafficSamples(
	current: TrafficSample[],
	added: TrafficSample[],
	now = Date.now(),
) {
	const series = new Map<number, TrafficSample>();
	for (const { at, speed } of [...current, ...added]) {
		const time = Date.parse(at);
		if (
			!Number.isFinite(time) ||
			time < now - TRAFFIC_HISTORY_MS ||
			time > now + 3_000 ||
			!Number.isFinite(speed) ||
			speed < 0
		)
			continue;
		series.set(time, { at: new Date(time).toISOString(), speed });
	}
	return [...series.entries()]
		.sort(([a], [b]) => a - b)
		.slice(-TRAFFIC_MAX_POINTS)
		.map(([, point]) => point);
}

type TrafficChartRow = { time: number; download: number };

export function trafficWindowSecs(rows: TrafficChartRow[], now: number) {
	if (rows.length < 2) return 30;
	const last = rows[rows.length - 1].time;
	const prev = rows[rows.length - 2].time;
	// Preserve the 30-second logical peak lookback for frequent reports, but
	// allow it to span both real samples at Fable's slower report intervals.
	// A fast catch-up point must not instantly replace a wider existing span.
	const recentGaps = rows
		.slice(-4)
		.slice(1)
		.map(
			(row, i) =>
				(row.time - rows[Math.max(0, rows.length - 4) + i].time) / 1000,
		);
	const gap = Math.max(0, (last - prev) / 1000, ...recentGaps);
	return Math.min(600, Math.max(30, gap * 2.5, (now - prev) / 1000 + 3));
}

function chartRows(samples: TrafficSample[]) {
	return samples.flatMap(({ at, speed }) => {
		const time = Date.parse(at);
		return Number.isFinite(time) && Number.isFinite(speed) && speed >= 0
			? [{ time, download: (speed * 8) / 1_000_000 }]
			: [];
	});
}

const TRACK_PADDING = { top: 4, right: 0, bottom: 2, left: 4 };
const SCALE_FUTURE_RATIO = 0.015;

// Keep the existing raw-data peak/3 Mbps baseline independent of Liveline's
// 30-second display window. Repeated held display values cannot choose a peak.
export function trafficPlotRange(raw: TrafficChartRow[], value: number, now: number) {
	if (raw.length < 2) return undefined;
	const latest = raw[raw.length - 1].time;
	const previous = raw[raw.length - 2].time;
	const span = Math.max(trafficWindowSecs(raw, now), (latest - previous + 2000) / (1000 * (1 - SCALE_FUTURE_RATIO))) * 1000;
	const lastTime = Math.min(Math.max(now, latest), Math.max(latest, previous + span * (1 - SCALE_FUTURE_RATIO) - 1000), latest + span * 0.22);
	const right = lastTime + span * SCALE_FUTURE_RATIO;
	const visible = raw.filter(row => row.time >= right - span - 2000 && row.time <= right);
	if (visible.length < 2) return undefined;
	const peak = raw.reduce((max, row) => row.time >= latest - span ? Math.max(max, row.download) : max, 0);
	const reference = peak <= 3 ? 3 : 0;
	let min = reference;
	let max = reference;
	for (const row of visible) {
		min = Math.min(min, row.download);
		max = Math.max(max, row.download);
	}
	// A valid plot value can arrive before the raw history batch does.
	min = Math.min(min, value);
	max = Math.max(max, value);
	const padding = (max - min) * 0.12 || 0.2;
	return { min: min - padding, max: max + padding };
}

function linkCurveColor(dark: boolean, warning?: "warn" | "bad" | null) {
	return warning === "bad" ? (dark ? "#e06a60" : "#c34238")
		: warning === "warn" ? (dark ? "#e0a33a" : "#b27a17")
		: dark ? "#f5f5f4" : "#1c1917";
}

export function CaliLinkTrafficChart({
	points,
	haloMembers,
	displayScope,
	haloPartial = false,
	awaitingSeed = false,
	restoreCurve = false,
	countPlaceholderTime = false,
	label,
	warning,
}: {
	points: TrafficSample[];
	displayScope?: string;
	haloMembers?: readonly (NezhaServer | undefined)[];
	haloPartial?: boolean;
	awaitingSeed?: boolean;
	restoreCurve?: boolean;
	countPlaceholderTime?: boolean;
	label: string;
	warning?: "warn" | "bad" | null;
}) {
	const group = useContext(LinkCollapseGroup);
	const useHalo = haloMembers !== undefined;
	const queryClient = useQueryClient();
	const [display, setDisplay] = useState<TrafficSample[]>(() =>
		displayScope ? queryClient.getQueryData<TrafficSample[]>(["halo-plot", displayScope]) ?? [] : []);
	useEffect(() => {
		if (displayScope) {
			if (display.length) queryClient.setQueryData(["halo-plot", displayScope], display);
			else queryClient.removeQueries({ queryKey: ["halo-plot", displayScope], exact: true });
		}
	}, [display, displayScope, queryClient]);
	const feed = useRef({ points, haloMembers, haloPartial, awaitingSeed });
	const displayRef = useRef(display);
	const newestPreviewRef = useRef("");
	const hiddenAt = useRef<number | null>(null);
	const reseedOnResume = useRef(false);
	const applySnapshot = useRef<(() => void) | null>(null);
	useEffect(() => { displayRef.current = display; }, [display]);
	useEffect(() => {
		feed.current = { points, haloMembers, haloPartial, awaitingSeed };
		const fingerprint = (haloMembers ?? []).map(member => {
			const rows = member?.trafficPreview;
			return rows?.length ? JSON.stringify(rows) : "";
		}).join("|");
		const previewChanged = newestPreviewRef.current !== fingerprint;
		newestPreviewRef.current = fingerprint;
		const cutoff = Date.now() - HALO_VISIBLE_MS;
		const recent = (sample: TrafficSample) => Date.parse(sample.at) >= cutoff;
		const shortDisplay = displayRef.current.filter(recent).length < 2;
		// A history cache can fill one commit after the history gate opens.
		// Re-seed a too-short plot in that commit rather than waiting another tick.
		if ((previewChanged && fingerprint && (reseedOnResume.current || shortDisplay)) ||
			(shortDisplay && !awaitingSeed && points.filter(recent).length >= 2))
			applySnapshot.current?.();
	}, [points, haloMembers, haloPartial, awaitingSeed]);
	useEffect(() => {
		if (!useHalo || awaitingSeed) return;
		const sample = (warmStart = false, replace = false) => {
			const current = feed.current;
			if (document.hidden || current.awaitingSeed) return;
			const now = Date.now();
			const members = current.haloMembers ?? [];
			const reading = haloTrafficReading(members, current.haloPartial, now);
			const preview = warmStart ? haloPreviewSeed(members, current.haloPartial, now) : [];
			const restoring = replace && preview.length >= 2;
			if (restoring) reseedOnResume.current = false;
			setDisplay(previous => {
				const usePreview = preview.length > 0 && (restoring || previous.length === 0);
				const seed = usePreview
					? mergeTrafficSamples(current.points.filter(point => Date.parse(point.at) < Date.parse(preview[0].at)), preview, now)
					: current.points;
				const recoverShortPlot = replace && !restoring &&
					previous.filter(row => Date.parse(row.at) >= now - HALO_VISIBLE_MS).length < 2 &&
					seed.filter(row => Date.parse(row.at) >= now - HALO_VISIBLE_MS).length >= 2;
				const next = haloDisplayStep(restoring || recoverShortPlot ? [] : previous, seed, reading, now, warmStart);
				return next.length === previous.length &&
					next.every((row, index) => row.at === previous[index].at && row.speed === previous[index].speed)
					? previous : next;
			});
		};
		applySnapshot.current = () => sample(true, true);
		const tick = () => sample();
		const visibilityChanged = () => {
			if (document.hidden) {
				hiddenAt.current = Date.now();
				return;
			}
			if (hiddenAt.current !== null && Date.now() - hiddenAt.current >= HALO_VISIBLE_MS) {
				reseedOnResume.current = true;
				sample(true, true);
			} else tick();
			hiddenAt.current = null;
		};
		// The history gate can close while hidden, briefly removing the
		// visibility listener and snapshot callback. On reopening the gate,
		// do not let a nonempty but expired curve suppress the fresh snapshot.
		const before = Date.now() - HALO_VISIBLE_MS;
		sample(true, reseedOnResume.current ||
			displayRef.current.filter(point => Date.parse(point.at) >= before).length < 2);
		const timer = window.setInterval(tick, HALO_SAMPLE_MS);
		document.addEventListener("visibilitychange", visibilityChanged);
		return () => {
			applySnapshot.current = null;
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", visibilityChanged);
		};
	}, [useHalo, awaitingSeed]);
	const raw = useMemo(() => chartRows(points), [points]);
	const target = useRef<HTMLDivElement>(null);
	const startedAt = useRef(0);
	const [dark, setDark] = useState(false);
	const [visible, setVisible] = useState(false);
	const [reduced, setReduced] = useState(false);
	const [phase, setPhase] = useState<"loading" | "animated" | "restored">(
		restoreCurve ? "restored" : "loading",
	);
	const now = Date.now();
	const rows = (useHalo ? chartRows(display) : raw).filter(row => row.time <= now);
	const firstVisible = rows.findIndex(row => row.time >= now - HALO_VISIBLE_MS);
	const ready = firstVisible >= 0 && rows.length - firstVisible >= 2 &&
		(!awaitingSeed || phase !== "loading");
	// Keep nearby real points for the native spline's off-edge context;
	// they do not make a stale window ready or change its raw-data scale.
	const series: LivelinePoint[] = ready ? rows.slice(Math.max(0, firstVisible - 2))
		.map(row => ({ time: row.time / 1000, value: row.download })) : [];
	const value = series[series.length - 1]?.value ?? 0;
	const membership = useRef<ReturnType<NonNullable<typeof group>["register"]> | null>(null);
	const start = useRef<() => void>(() => {});
	start.current = () => {
		if (visible && ready) setPhase(current => current === "loading" ? "animated" : current);
	};

	useEffect(() => {
		const element = target.current;
		if (!element) return;
		startedAt.current = performance.now();
		const root = document.documentElement;
		const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
		let onscreen = !("IntersectionObserver" in window);
		const updatePlayback = () => {
			setVisible(onscreen && !document.hidden);
			setReduced(motion.matches);
		};
		const updateTheme = () => setDark(root.classList.contains("dark"));
		const themeObserver = new MutationObserver(updateTheme);
		themeObserver.observe(root, { attributes: true, attributeFilter: ["class"] });
		const observer = "IntersectionObserver" in window ? new IntersectionObserver(entries => {
			onscreen = entries[0]?.isIntersecting === true;
			updatePlayback();
		}) : null;
		observer?.observe(element);
		document.addEventListener("visibilitychange", updatePlayback);
		motion.addEventListener("change", updatePlayback);
		updatePlayback();
		updateTheme();
		return () => {
			observer?.disconnect();
			themeObserver.disconnect();
			document.removeEventListener("visibilitychange", updatePlayback);
			motion.removeEventListener("change", updatePlayback);
		};
	}, []);

	useEffect(() => {
		membership.current = !restoreCurve && group ? group.register(() => start.current()) : null;
		return () => {
			membership.current?.remove();
			membership.current = null;
		};
	}, [group, restoreCurve]);

	useEffect(() => {
		const eligible = visible && !reduced && phase === "loading";
		const grouped = membership.current?.update(eligible, ready);
		if (phase !== "loading") {
			if (phase === "animated" && (!ready || reduced)) setPhase("restored");
			return;
		}
		if (ready && (reduced || restoreCurve)) {
			setPhase("restored");
			return;
		}
		if (!eligible || !ready || grouped) return;
		const delay = countPlaceholderTime ? Math.max(0, 500 - (performance.now() - startedAt.current)) : 500;
		const timer = setTimeout(() => start.current(), delay);
		return () => clearTimeout(timer);
	}, [countPlaceholderTime, group, phase, ready, reduced, restoreCurve, visible]);

	return (
		<div
			ref={target}
			className="link-traffic-canvas"
			style={{ height: "100%" }}
			role={ready ? "img" : undefined}
			aria-label={ready ? label : undefined}
			aria-hidden={!ready || undefined}
		>
			<Liveline
				data={ready && phase !== "loading" ? series : []}
				value={value}
				displayRange={trafficPlotRange(raw, value, now)}
				theme={dark ? "dark" : "light"}
				color={linkCurveColor(dark, warning)}
				window={30}
				grid={false}
				badge={false}
				badgeTail={false}
				momentum={false}
				pulse={false}
				scrub={false}
				cursor="default"
				fill
				quietLine
				lineWidth={1.5}
				padding={TRACK_PADDING}
				loading={phase === "loading" && !reduced}
				suspended={!visible}
				instantReveal={phase === "restored"}
			/>
		</div>
	);
}
