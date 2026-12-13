import { useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { LinkCollapseGroup } from "./link-collapse-group";
import { HALO_SAMPLE_MS, HALO_VISIBLE_MS, haloDisplayStep, haloPlotSamples, haloPreviewSeed, haloTrafficReading } from "@/lib/halo-traffic-display";
import type { NezhaServer } from "@/types/nezha-api";
import type { TrafficSample } from "@/lib/link-traffic-feed";
import { TRAFFIC_HISTORY_MS, TRAFFIC_MAX_POINTS } from "@/lib/monitor-metrics";
import {
	HomeDashCollapse,
	type TrafficChartRow,
} from "./cali-homedash-collapse.js";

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

export function trafficWindowSecs(rows: TrafficChartRow[], now = Date.now()) {
	if (rows.length < 2) return 30;
	const last = rows[rows.length - 1].time;
	const prev = rows[rows.length - 2].time;
	// Preserve Cali's 30-second window for frequent reports, but leave time
	// for both real samples to stay visible at Fable's slower report intervals.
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
	resumeAfterGap = false,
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
	resumeAfterGap?: boolean;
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
		if (newestPreviewRef.current !== fingerprint) {
			newestPreviewRef.current = fingerprint;
			const now = Date.now();
			const visible = displayRef.current.filter(point => Date.parse(point.at) >= now - HALO_VISIBLE_MS);
			if (fingerprint && (reseedOnResume.current || visible.length < 2))
				applySnapshot.current?.();
		}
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
				const next = haloDisplayStep(restoring ? [] : previous, seed, reading, now, warmStart);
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
	const requestReveal = useRef<(() => void) | null>(null);
	const target = useRef<HTMLCanvasElement>(null);
	const chart = useRef<HomeDashCollapse | null>(null);
	const currentWarning = useRef(warning);
	const input = useRef<TrafficChartRow[]>([]);
	const rawInput = useRef<TrafficChartRow[]>([]);
	const hasRevealed = useRef(false);
	const placeholderStartedAt = useRef(0);
	const restoreOnMount = useRef(restoreCurve);
	const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		const canvas = target.current;
		if (!canvas) return;
		let inst: HomeDashCollapse;
		try {
			// Use Cali's 30-second display axis, independent of report cadence.
			inst = new HomeDashCollapse(canvas, { autoStart: false });
		} catch {
			return;
		}
		chart.current = inst;
		placeholderStartedAt.current = performance.now();
		hasRevealed.current = false;
		const root = document.documentElement;
		const media = window.matchMedia("(prefers-reduced-motion: reduce)");
		let onscreen = !("IntersectionObserver" in window);
		const startReveal = () => {
			if (revealTimer.current !== null) clearTimeout(revealTimer.current);
			revealTimer.current = null;
			if (input.current.length < 2) return;
			hasRevealed.current = true;
			inst.setOptions({ loading: false });
		};
		const membership = !restoreOnMount.current && group
			? group.register(startReveal) : null;
		requestReveal.current = () => {
			const visible = onscreen && !document.hidden && !media.matches && !hasRevealed.current;
			const ready = input.current.length >= 2 && !hasRevealed.current;
			const grouped = membership?.update(visible, ready);
			if (!ready || media.matches || grouped || revealTimer.current !== null) return;
			const delay = countPlaceholderTime
				? Math.max(0, 500 - (performance.now() - placeholderStartedAt.current)) : 500;
			if (delay > 0) revealTimer.current = setTimeout(startReveal, delay);
			else startReveal();
		};
		const updateTheme = () => {
			const dark = root.classList.contains("dark");
			inst.setOptions({
				theme: dark ? "dark" : "light",
				color: linkCurveColor(dark, currentWarning.current),
			});
			if (media.matches) inst.render(performance.now());
		};
		const updatePlayback = () => {
			requestReveal.current?.();
			if (!onscreen || document.hidden || media.matches) {
				inst.stop();
				if (onscreen && !document.hidden && media.matches) {
					const rows = input.current;
					if (revealTimer.current !== null) clearTimeout(revealTimer.current);
					revealTimer.current = null;
					hasRevealed.current ||= rows.length >= 2;
					inst.switchData(rawInput.current);
					inst.setOptions({
						loading: rows.length < 2,
					});
					inst.render(performance.now());
				}
			} else inst.start();
		};
		const themeObserver = new MutationObserver(updateTheme);
		themeObserver.observe(root, {
			attributes: true,
			attributeFilter: ["class"],
		});
		const intersection =
			"IntersectionObserver" in window
				? new IntersectionObserver((entries) => {
						onscreen = entries[0]?.isIntersecting === true;
						updatePlayback();
					})
				: null;
		const resize =
			"ResizeObserver" in window
				? new ResizeObserver(() => {
						if (media.matches || !onscreen) inst.render(performance.now());
					})
				: null;
		resize?.observe(canvas);
		intersection?.observe(canvas);
		document.addEventListener("visibilitychange", updatePlayback);
		media.addEventListener("change", updatePlayback);
		updateTheme();
		updatePlayback();
		return () => {
			themeObserver.disconnect();
			intersection?.disconnect();
			resize?.disconnect();
			document.removeEventListener("visibilitychange", updatePlayback);
			media.removeEventListener("change", updatePlayback);
			if (revealTimer.current !== null) clearTimeout(revealTimer.current);
			revealTimer.current = null;
			requestReveal.current = null;
			membership?.remove();
			chart.current = null;
			inst.destroy();
		};
	}, [group, countPlaceholderTime]);

	useEffect(() => {
		currentWarning.current = warning;
		const inst = chart.current;
		if (!inst) return;
		inst.setOptions({ color: linkCurveColor(document.documentElement.classList.contains("dark"), warning) });
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) inst.render(performance.now());
	}, [warning]);

	const raw = useMemo(() => chartRows(points), [points]);
	useEffect(() => {
		chart.current?.setOptions({ windowSecs: trafficWindowSecs(raw) });
	}, [raw]);

	useEffect(() => {
		const rows = useHalo ? chartRows(haloPlotSamples(display)) : raw;
		const usable = useHalo ? rows.filter(row => row.time >= Date.now() - HALO_VISIBLE_MS) : rows;
		rawInput.current = raw;
		// setData([]) lets the engine unwind to reveal=0 while hidden. After
		// an established curve loses its window, resume it, not the intro.
		const resuming = resumeAfterGap && hasRevealed.current && input.current.length < 2;
		input.current = usable;
		const inst = chart.current;
		if (!inst) return;
		inst.setData(raw);
		inst.setOptions({ displayRows: useHalo ? rows : undefined });
		if (
			(usable.length >= 2 && (resuming || (restoreOnMount.current && !hasRevealed.current))) ||
			window.matchMedia("(prefers-reduced-motion: reduce)").matches
		) {
			hasRevealed.current ||= usable.length >= 2;
			inst.switchData(raw);
			inst.setOptions({ loading: usable.length < 2 });
			inst.render(performance.now());
			return;
		}
		if (usable.length < 2) {
			requestReveal.current?.();
			return;
		}
		if (hasRevealed.current) {
			inst.setOptions({ loading: false });
		} else {
			requestReveal.current?.();
		}
	}, [raw, display, useHalo, resumeAfterGap, countPlaceholderTime]);

	// The animated loading wave is not a traffic sample and has no chart label.
	const accessible = (useHalo ? haloPlotSamples(display).filter(row => Date.parse(row.at) >= Date.now() - HALO_VISIBLE_MS) : points).length >= 2;
	return (
		<canvas
			ref={target}
			className="link-traffic-canvas"
			role={accessible ? "img" : undefined}
			aria-label={accessible ? label : undefined}
			aria-hidden={!accessible || undefined}
		/>
	);
}
