import { useEffect, useRef } from "react";
import {
	HomeDashCollapse,
	type TrafficChartRow,
} from "./cali-homedash-collapse.js";

export type TrafficSample = { at: string; speed: number };

export function trafficWindowSecs(rows: TrafficChartRow[], now = Date.now()) {
	if (rows.length < 2) return 30;
	const last = rows[rows.length - 1].time;
	const prev = rows[rows.length - 2].time;
	// Preserve Cali's 30-second window for frequent reports, but leave time
	// for both real samples to stay visible at Fable's slower report intervals.
	const gap = (last - prev) / 1000;
	return Math.min(600, Math.max(30, gap * 2.5, (now - prev) / 1000 + 3));
}

export function CaliLinkTrafficChart({
	points,
	label,
}: {
	points: TrafficSample[];
	label: string;
}) {
	const target = useRef<HTMLCanvasElement>(null);
	const chart = useRef<HomeDashCollapse | null>(null);
	const input = useRef<TrafficChartRow[]>([]);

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
		const root = document.documentElement;
		const media = window.matchMedia("(prefers-reduced-motion: reduce)");
		let onscreen = !("IntersectionObserver" in window);
		const updateTheme = () => {
			const dark = root.classList.contains("dark");
			inst.setOptions({
				theme: dark ? "dark" : "light",
				color: dark ? "#f5f5f4" : "#1c1917",
			});
			if (media.matches) inst.render(performance.now());
		};
		const updatePlayback = () => {
			if (!onscreen || document.hidden || media.matches) {
				inst.stop();
				if (onscreen && !document.hidden && media.matches) {
					const rows = input.current;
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
			chart.current = null;
			inst.destroy();
		};
	}, []);

	useEffect(() => {
		const rows = points.flatMap(({ at, speed }) => {
			const time = Date.parse(at);
			return Number.isFinite(time) && Number.isFinite(speed) && speed >= 0
				? [{ time, download: (speed * 8) / 1_000_000 }]
				: [];
		});
		input.current = rows;
		const inst = chart.current;
		if (!inst) return;
		inst.setOptions({
			loading: rows.length < 2,
			windowSecs: trafficWindowSecs(rows),
		});
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			inst.switchData(rows);
			inst.setOptions({ loading: rows.length < 2 });
			inst.render(performance.now());
		} else inst.setData(rows);
	}, [points]);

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
