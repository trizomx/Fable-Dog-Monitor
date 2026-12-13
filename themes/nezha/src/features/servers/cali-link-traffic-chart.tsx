import { useContext, useEffect, useRef } from "react";
import { LinkCollapseGroup } from "./link-collapse-group";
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

function linkCurveColor(dark: boolean, warning?: "warn" | "bad" | null) {
	return warning === "bad" ? (dark ? "#e06a60" : "#c34238")
		: warning === "warn" ? (dark ? "#e0a33a" : "#b27a17")
		: dark ? "#f5f5f4" : "#1c1917";
}

export function CaliLinkTrafficChart({
	points,
	restoreCurve = false,
	resumeAfterGap = false,
	smoothCatchUp = false,
	countPlaceholderTime = false,
	label,
	warning,
}: {
	points: TrafficSample[];
	restoreCurve?: boolean;
	resumeAfterGap?: boolean;
	smoothCatchUp?: boolean;
	countPlaceholderTime?: boolean;
	label: string;
	warning?: "warn" | "bad" | null;
}) {
	const group = useContext(LinkCollapseGroup);
	const requestReveal = useRef<(() => void) | null>(null);
	const target = useRef<HTMLCanvasElement>(null);
	const chart = useRef<HomeDashCollapse | null>(null);
	const currentWarning = useRef(warning);
	const input = useRef<TrafficChartRow[]>([]);
	const hasRevealed = useRef(false);
	const placeholderStartedAt = useRef(0);
	const restoreOnMount = useRef(restoreCurve);
	const smoothCatchUpOnMount = useRef(smoothCatchUp);
	const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		const canvas = target.current;
		if (!canvas) return;
		let inst: HomeDashCollapse;
		try {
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
			inst.setOptions({ smoothCatchUp: smoothCatchUpOnMount.current && !media.matches });
			if (!onscreen || document.hidden || media.matches) {
				inst.stop();
				if (onscreen && !document.hidden && media.matches) {
					const rows = input.current;
					if (revealTimer.current !== null) clearTimeout(revealTimer.current);
					revealTimer.current = null;
					hasRevealed.current ||= rows.length >= 2;
					inst.switchData(rows);
					inst.setOptions({
						loading: rows.length < 2,
						windowSecs: trafficWindowSecs(rows),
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

	useEffect(() => {
		const rows = points.flatMap(({ at, speed }) => {
			const time = Date.parse(at);
			return Number.isFinite(time) && Number.isFinite(speed) && speed >= 0
				? [{ time, download: (speed * 8) / 1_000_000 }]
				: [];
		});
		// setData([]) lets the engine unwind to reveal=0 while hidden. After
		// an established curve loses its window, resume it, not the intro.
		const resuming = resumeAfterGap && hasRevealed.current && input.current.length < 2;
		input.current = rows;
		const inst = chart.current;
		if (!inst) return;
		inst.setData(rows);
		inst.setOptions({ windowSecs: trafficWindowSecs(rows) });
		if (
			(rows.length >= 2 && (resuming || (restoreOnMount.current && !hasRevealed.current))) ||
			window.matchMedia("(prefers-reduced-motion: reduce)").matches
		) {
			hasRevealed.current ||= rows.length >= 2;
			inst.switchData(rows);
			inst.setOptions({ loading: rows.length < 2 });
			inst.render(performance.now());
			return;
		}
		if (rows.length < 2) {
			requestReveal.current?.();
			return;
		}
		if (hasRevealed.current) {
			inst.setOptions({ loading: false });
		} else {
			requestReveal.current?.();
		}
	}, [points, resumeAfterGap, countPlaceholderTime]);

	// The animated loading wave is not a traffic sample and has no chart label.
	return (
		<canvas
			ref={target}
			className="link-traffic-canvas"
			role={points.length >= 2 ? "img" : undefined}
			aria-label={points.length >= 2 ? label : undefined}
			aria-hidden={points.length < 2 || undefined}
		/>
	);
}
