export type ServiceLinkSubscription = { available: false } | {
	available: true;
	quota: number;
	remaining: number;
	approximate: boolean;
	incomplete: boolean;
	expiresAt?: number;
	details?: { officialUsed: number; estimatedIncrement: number; observedAt: number };
};

const bytes = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
const instant = (value: unknown): value is number =>
	typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;

// Absence means an ordinary card. A malformed bound snapshot stays unavailable,
// never falling through into a node's or traffic pool's unrelated quota.
export function readServiceLinkSubscription(value: unknown): ServiceLinkSubscription | undefined {
	if (value === undefined) return undefined;
	if (!value || typeof value !== "object") return { available: false };
	const data = value as Record<string, unknown>;
	const { quota, remaining, approximate, incomplete, expiresAt } = data;
	if (data.available !== true || !bytes(quota) || quota === 0 || !bytes(remaining) || remaining > quota ||
		typeof approximate !== "boolean" || typeof incomplete !== "boolean") return { available: false };
	const details = data.details && typeof data.details === "object" ? data.details as Record<string, unknown> : null;
	return {
		available: true, quota, remaining, approximate, incomplete,
		...(instant(expiresAt) ? { expiresAt } : {}),
		...(details && bytes(details.officialUsed) && bytes(details.estimatedIncrement) && instant(details.observedAt)
			? { details: { officialUsed: details.officialUsed, estimatedIncrement: details.estimatedIncrement, observedAt: details.observedAt } }
			: {}),
	};
}
