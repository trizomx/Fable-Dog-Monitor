const fields = [
	["d1Read", "rowsRead"],
	["d1Write", "rowsWritten"],
	["workersRequests", "workersRequests"],
	["doRequests", "durableObjectsRequests"],
	["doDuration", "durableObjectsDuration"],
] as const;

type UsageMetric = typeof fields[number][0];

type UsageSnapshot = {
	observedAt: number;
	utcDay: string;
	rows: {metric: UsageMetric; used?: number; limit?: number; estimated: boolean}[];
};

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown> : {};
}

function number(value: unknown, min: number): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= min ? value : undefined;
}

export function readCloudflareUsage(value: unknown): UsageSnapshot | null {
	const envelope = record(value);
	if (envelope.success !== true || envelope.enabled !== true || envelope.snapshot === null) return null;
	const {observed_at: observedAt, utc_day: utcDay, usage, limits} = record(envelope.snapshot);
	if (typeof observedAt !== "number" || !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > 8.64e15 ||
		typeof utcDay !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(utcDay) ||
		!Number.isFinite(Date.parse(utcDay)) || new Date(utcDay).toISOString().slice(0, 10) !== utcDay) return null;
	const measured = record(usage);
	const quotas = record(limits);
	const rows = fields.map(([metric, field]) => ({
		metric,
		used: number(measured[field], 0),
		limit: number(quotas[metric], 1),
		estimated: metric === "doRequests" && measured.durableObjectsRequestsEstimated !== false,
	}));
	return {observedAt, utcDay, rows};
}

const defaultCloudflareDisplayZone = "Asia/Shanghai";

export function formatCloudflareQueryTime(at: number | Date, locale: string,
	{ exact = false, zone = defaultCloudflareDisplayZone, showOffset = false }: {exact?: boolean; zone?: string; showOffset?: boolean} = {}) {
	let timeZone = defaultCloudflareDisplayZone;
	try { timeZone = new Intl.DateTimeFormat("en", {timeZone:zone}).resolvedOptions().timeZone; } catch { /* Older browsers fall back to UTC+8. */ }
	const time = new Intl.DateTimeFormat(locale, {
		year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit",
		...(exact ? {second:"2-digit"} : {}), hourCycle:"h23", timeZone,
	}).format(at);
	if (!showOffset) return time;
	const label = new Intl.DateTimeFormat("en", {timeZone,timeZoneName:"shortOffset"}).formatToParts(at)
		.find(part=>part.type === "timeZoneName")?.value.replace(/^GMT/, "UTC").replace("−", "-").replace(/^UTC[+-]0(?::00)?$/, "UTC");
	return label ? time + " (" + label + ")" : time;
}

// Usage counters belong to a UTC calendar day, regardless of the display zone.
export function cloudflareUsageResetAt(utcDay: string): number | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) return null;
	const start = Date.parse(utcDay + "T00:00:00Z");
	if (!Number.isFinite(start) || new Date(start).toISOString().slice(0,10) !== utcDay) return null;
	return start + 86_400_000;
}
