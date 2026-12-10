import { billingCycleMonths } from "./monitor-metrics";

export type ExpiryNotice = {
	id: string; name: string; expires_on: string; read?: boolean;
	price?: number; currency?: string; billing_cycle?: string;
};

export function formatNoticeBilling(notice: ExpiryNotice, locale: string) {
	const price = notice.price;
	const currency = typeof notice.currency === "string" ? notice.currency.trim() : "";
	const months = billingCycleMonths.get(notice.billing_cycle ?? "");
	let amount: string | undefined;
	if (typeof price === "number" && Number.isFinite(price) && price >= 0) {
		if (/^[A-Z]{3}$/.test(currency)) {
			amount = new Intl.NumberFormat(locale, { style: "currency", currency }).format(price);
		} else {
			amount = (currency.length <= 16 ? currency : "") +
				new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(price);
		}
	}
	const period = months === undefined ? undefined : new Intl.NumberFormat(locale, {
		style: "unit", unit: months % 12 === 0 ? "year" : "month", unitDisplay: "long",
	}).format(months % 12 === 0 ? months / 12 : months);
	return { amount, period };
}

const metrics = ["cpu", "ram", "disk", "tcpConn", "udpConn", "netIn", "netOut"];
export type AlertNotice = { id: string; name: string; kind: "offline" | "resource" | "traffic"; started_at: number; metric?: string; read?: boolean };
export type PublicNotice = ExpiryNotice | AlertNotice;

function isAlertNotice(value: unknown): value is AlertNotice {
	if (!value || typeof value !== "object") return false;
	const n = value as Partial<AlertNotice>;
	return typeof n.id === "string" && /^alert:[a-f0-9]{32}$/.test(n.id) &&
		typeof n.name === "string" && !!n.name.trim() && typeof n.started_at === "number" &&
		Number.isSafeInteger(n.started_at) && n.started_at > 0 && n.started_at <= 8.64e15 &&
		(n.kind === "offline" || n.kind === "traffic" || n.kind === "resource") &&
		(n.metric === undefined || (n.kind === "resource" && metrics.includes(n.metric))) &&
		(n.read === undefined || typeof n.read === "boolean");
}

// Only the Fable v1 capability enables the bell. Old, partial or unknown payloads stay hidden.
export function readPublicNotices(value: unknown): PublicNotice[] | null {
	if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1 ||
		!("items" in value) || !Array.isArray(value.items) || value.items.length > 100) return null;
	const valid = value.items.every((n: unknown): n is ExpiryNotice =>
		typeof n === "object" && n !== null && "id" in n && typeof n.id === "string" && n.id.startsWith("expiry:") &&
		"name" in n && typeof n.name === "string" && Boolean(n.name.trim()) &&
		"expires_on" in n && typeof n.expires_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(n.expires_on) &&
		(!("read" in n) || typeof n.read === "boolean")
	);
	if (!valid) return null;
	if (!("alerts" in value)) return value.items;
	if (!Array.isArray(value.alerts) || value.alerts.length > 100 || !value.alerts.every(isAlertNotice)) return null;
	return [...value.alerts, ...value.items];
}

export function noticeIsUnread(item: PublicNotice, signedIn: boolean, seen: readonly string[]): boolean {
	return signedIn ? item.read !== true : !seen.includes(item.id);
}

export function parseSeen(raw: string | null): string[] {
	try {
		const ids: unknown = JSON.parse(raw || "[]");
		return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string").slice(-200) : [];
	} catch { return []; }
}

export type NoticeEvent = {
	id: string; name: string; kind: "offline" | "resource" | "traffic" | "expiry" | "billing";
	phase: "notice" | "recovery"; started_at: number; read?: boolean; pinned?: boolean;
	metric?: string; expires_on?: string; price?: number; currency?: string; billing_cycle?: string;
	expire_at_ms?: number; expire_timezone?: string;
};

export function readNoticeLedger(value: unknown) {
	if (!value || typeof value !== "object") return null;
	const ledger = value as {version?: unknown; events?:unknown; unread?:unknown; more?:unknown; mode?:unknown};
	if (ledger.version !== 1 || !Array.isArray(ledger.events) || ledger.events.length > 100 || typeof ledger.more !== "boolean") return null;
	const guestDot = ledger.mode === "guest-dot";
	const events = ledger.events.filter((entry): entry is NoticeEvent => {
		if (!entry || typeof entry !== "object") return false;
		const e = entry as Partial<NoticeEvent>;
		return typeof e.id === "string" && typeof e.name === "string" && !!e.name.trim() &&
			["offline", "resource", "traffic", "expiry", "billing"].includes(e.kind ?? "") &&
			(e.phase === "notice" || e.phase === "recovery") && (guestDot ? e.read === undefined : typeof e.read === "boolean") &&
			Number.isSafeInteger(e.started_at) && Number(e.started_at) > 0 && Number(e.started_at) <= 8.64e15 &&
			((e.kind !== "expiry" && e.kind !== "billing") || (typeof e.expires_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.expires_on))) &&
			(e.metric === undefined || metrics.includes(e.metric));
	});
	return {events, guestDot, more:ledger.more, unread:typeof ledger.unread === "number" && Number.isSafeInteger(ledger.unread) && ledger.unread >= 0
		? ledger.unread : events.filter(e => !e.read).length};
}
