import type { TrafficQuota } from "@/types/nezha-api";

type ResetDisplayRule = Pick<TrafficQuota, "preciseReset" | "nextResetAt" | "resetDay">;

const dayMs = 86_400_000;

export function trafficResetDaysRemaining(rule: ResetDisplayRule, now: number): number | undefined {
	if (!Number.isFinite(now)) return undefined;
	if (rule.preciseReset) {
		const { nextResetAt } = rule;
		if (typeof nextResetAt !== "number" || !Number.isSafeInteger(nextResetAt) ||
			nextResetAt <= 0 || nextResetAt < now || nextResetAt >= 253402300800000)
			return undefined;

		// Match Halo: count remaining 24-hour periods, rounding up.
		return Math.ceil((nextResetAt - now) / dayMs);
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
	return Number.isFinite(next) ? Math.ceil((next - now) / dayMs) : undefined;
}
