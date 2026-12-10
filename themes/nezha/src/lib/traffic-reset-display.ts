import type { TrafficQuota } from "@/types/nezha-api";

type ResetDisplayRule = Pick<TrafficQuota, "preciseReset" | "nextResetAt" | "resetTimezone" | "resetDay">;

export function trafficResetCalendarDay(rule: ResetDisplayRule, now: number, locale: string): string | undefined {
	if (rule.preciseReset) {
		const { nextResetAt, resetTimezone } = rule;
		if (typeof nextResetAt !== "number" || !Number.isSafeInteger(nextResetAt) ||
			nextResetAt <= now || nextResetAt >= 253402300800000 || !resetTimezone)
			return undefined;

		try {
			return new Intl.DateTimeFormat(locale, {
				timeZone: resetTimezone,
				calendar: "gregory",
				day: "numeric",
			}).formatToParts(nextResetAt).find(part => part.type === "day")?.value;
		} catch {
			return undefined;
		}
	}

	const day = rule.resetDay;
	if (day === undefined || !Number.isInteger(day) || day < 1 || day > 31)
		return undefined;

	// Preserve the legacy UTC monthly boundary, including short months.
	const date = new Date(now);
	const year = date.getUTCFullYear();
	const month = date.getUTCMonth();
	const resetAt = (month: number) => {
		const end = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
		return Date.UTC(year, month, Math.min(day, end));
	};
	const current = resetAt(month);
	const next = current > now ? current : resetAt(month + 1);
	return new Intl.NumberFormat(locale, { useGrouping: false }).format(new Date(next).getUTCDate());
}
