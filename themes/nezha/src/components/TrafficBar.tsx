import { type CSSProperties, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Progress } from "@/components/ui/progress";
import { formatExpiryInstant } from "@/lib/expiry";
import { formatBytes } from "@/lib/format";
import type { TrafficQuota } from "@/types/nezha-api";

const dayMs = 86_400_000;
const summaryIntervalMs = 3000;
const summaryFadeMs = 500;

function daysUntilReset(now: number, day?: number) {
	if (day === undefined || !Number.isInteger(day) || day < 1 || day > 31)
		return undefined;

	// The agent resets at midnight UTC and uses the last day of shorter months.
	const date = new Date(now);
	const year = date.getUTCFullYear();
	const month = date.getUTCMonth();
	const resetAt = (month: number) => {
		const end = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
		return Date.UTC(year, month, Math.min(day, end));
	};
	const current = resetAt(month);
	return Math.ceil(
		((current > now ? current : resetAt(month + 1)) - now) / dayMs,
	);
}

// Usage colors and the rotating summary are adapted from BITJEBE/nezha-BITJEBE (Apache-2.0).
export default function TrafficBar({ quota }: { quota: TrafficQuota }) {
	const { t, i18n } = useTranslation();
	const [summaryIndex, setSummaryIndex] = useState(0);
	const [summaryFading, setSummaryFading] = useState(false);
	useEffect(() => {
		const reducedMotion = window.matchMedia?.(
			"(prefers-reduced-motion: reduce)",
		);
		let fadeTimer: number | undefined;
		const showNextSummary = () => {
			setSummaryIndex((index) => (index + 1) % 3);
			setSummaryFading(false);
		};
		const timer = window.setInterval(() => {
			window.clearTimeout(fadeTimer);
			if (reducedMotion?.matches) {
				showNextSummary();
				return;
			}
			setSummaryFading(true);
			fadeTimer = window.setTimeout(showNextSummary, summaryFadeMs);
		}, summaryIntervalMs);
		return () => {
			window.clearInterval(timer);
			window.clearTimeout(fadeTimer);
		};
	}, []);

	const used = quota.used === undefined ? undefined : Math.max(0, quota.used);
	const percent = used === undefined ? null : (used / quota.limit) * 100;
	const fill = percent === null ? null : Math.min(100, percent);
	const now=Date.now();
	const resetDays = daysUntilReset(now, quota.resetDay);
	const exactReset = quota.nextResetAt !== undefined && quota.nextResetAt > now
		? formatExpiryInstant(quota.nextResetAt,quota.resetTimezone,i18n.resolvedLanguage ?? "en") : undefined;
	const amounts = `${used === undefined ? "—" : formatBytes(used)} / ${formatBytes(quota.limit)}`;
	const summary = [
		percent === null ? t("trafficQuota.waiting") : `${percent.toFixed(2)}%`,
		quota.recurrenceStatus
			? t(`trafficQuota.${quota.recurrenceStatus}`)
			: quota.preciseReset
			? (exactReset ? t("trafficQuota.preciseResetAt", {time: exactReset}) : t("trafficQuota.preciseResetPending"))
			: resetDays === undefined ? t("trafficQuota.noReset") : t("trafficQuota.resetIn", { days: resetDays }),
		t(`trafficQuota.modes.${quota.mode}`),
	];

	return (
		<div className="w-full space-y-1 text-[11px] tabular-nums">
			<div className="flex flex-wrap justify-between gap-x-2">
				<span>
					<span className="sr-only">{t("trafficQuota.label")} </span>
					{amounts}
				</span>
				<span
					className="min-w-0 text-right break-words text-muted-foreground transition-opacity motion-reduce:transition-none"
					title={summaryIndex === 1 && exactReset ? quota.resetTimezone : undefined}
					style={{
						opacity: summaryFading ? 0 : 1,
						transitionDuration: `${summaryFadeMs}ms`,
					}}
				>
					{summary[summaryIndex]}
				</span>
			</div>
			<Progress
				className="h-1.5"
				indicatorClassName="bg-[var(--traffic-color)] motion-reduce:transition-none"
				style={
					{
						"--traffic-color": `hsl(${(100 - (fill ?? 0)) * 1.4} 70% 50%)`,
					} as CSSProperties
				}
				aria-label={t("trafficQuota.label")}
				aria-valuetext={
					percent === null
						? t("trafficQuota.waiting")
						: `${amounts} (${summary[0]})`
				}
				value={fill}
			/>
		</div>
	);
}
