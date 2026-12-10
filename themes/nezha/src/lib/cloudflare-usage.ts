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
