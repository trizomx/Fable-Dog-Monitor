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

const cloudflareMetrics = ["d1Read", "d1Write", "workersRequests", "doRequests", "doDuration"] as const;
export type CloudflareNoticeMetric = typeof cloudflareMetrics[number];
export function isCloudflareNoticeMetric(value: unknown): value is CloudflareNoticeMetric {
	return cloudflareMetrics.some(metric => value === metric);
}

export function cloudflareUsageSeverity(percent: number | undefined) {
	return percent === undefined ? undefined : percent >= 90 ? "red" : percent >= 70 ? "orange" : "green";
}

export const renewalNoticeKinds = ["renewal_manual","renewal_auto","renewal_undo"] as const;
export function isRenewalNoticeKind(kind: unknown): kind is typeof renewalNoticeKinds[number] {
	return renewalNoticeKinds.some(value => kind === value);
}

export type NoticeAlertMetric = {metric: string; value: number; threshold: number};

export function formatNoticeWallTime(at: Date, timeZone?: string) {
	const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB",{
		year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",
		hourCycle:"h23",timeZoneName:"shortOffset",timeZone
	}).formatToParts(at).map(({type,value})=>[type,value]));
	const date = `${parts.year}-${parts.month}-${parts.day}`;
	const time = `${parts.hour}:${parts.minute}:${parts.second}`;
	return {date, dateTime:`${date} ${time}`, withZone:`${date} ${time} (${parts.timeZoneName})`};
}

export type NoticeEvent = {
	id: string; name: string; kind: "offline" | "resource" | "traffic" | "expiry" | "expiry_online" | "billing" | "cloudflare" | "traffic_pool_gap" | typeof renewalNoticeKinds[number];
	phase: "notice" | "recovery"; started_at: number; read?: boolean; pinned?: boolean;
	metric?: string; usage_percent?: number; expires_on?: string; price?: number; currency?: string; billing_cycle?: string;
	expire_at_ms?: number; expire_timezone?: string;
	renewal_from_date?: string; renewal_to_date?: string;
	renewal_from_ms?: number; renewal_to_ms?: number;
	renewal_from_timezone?: string; renewal_to_timezone?: string;
	gap_from?: number; gap_to?: number;
	offline_at?: number; alert_value?: number; alert_threshold?: number; alert_metrics?: NoticeAlertMetric[];
};

export function readNoticeLedger(value: unknown) {
	if (!value || typeof value !== "object") return null;
	const ledger = value as {version?: unknown; events?:unknown; unread?:unknown; more?:unknown; mode?:unknown; guest_details?:unknown};
	if (ledger.version !== 1 || !Array.isArray(ledger.events) || ledger.events.length > 100 || typeof ledger.more !== "boolean") return null;
	const guestDot = ledger.mode === "guest-dot";
	const events = ledger.events.flatMap((entry): NoticeEvent[] => {
		if (!entry || typeof entry !== "object") return [];
		const e = entry as Partial<NoticeEvent>;
		if (typeof e.id !== "string" || typeof e.name !== "string" || !e.name.trim() ||
			(guestDot ? e.read !== undefined : typeof e.read !== "boolean") ||
			typeof e.started_at !== "number" || !Number.isSafeInteger(e.started_at) || e.started_at <= 0 || e.started_at > 8.64e15) return [];
		if (e.kind === "traffic_pool_gap") {
			if (e.phase !== "notice" || e.name !== "Traffic pool" ||
				typeof e.gap_from !== "number" || !Number.isSafeInteger(e.gap_from) || e.gap_from <= 0 ||
				typeof e.gap_to !== "number" || !Number.isSafeInteger(e.gap_to) ||
				e.gap_from >= e.gap_to || e.gap_to > e.started_at) return [];
			return [{id:e.id,name:e.name,kind:e.kind,phase:"notice",started_at:e.started_at,
				gap_from:e.gap_from,gap_to:e.gap_to,
				...(typeof e.read === "boolean" ? {read:e.read} : {}),
				...(typeof e.pinned === "boolean" ? {pinned:e.pinned} : {})}];
		}
		if (isRenewalNoticeKind(e.kind)) {
			const date = (s:unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
			const instant = (ms:unknown): ms is number => typeof ms === "number" && Number.isSafeInteger(ms) && ms > 0 && ms <= 8.64e15;
			const zone = (z:unknown): z is string => typeof z === "string" && z.length > 0 && z.length <= 64;
			if (e.phase !== "notice" || (!date(e.renewal_to_date) && e.kind !== "renewal_undo")) return [];
			return [{
				id:e.id,name:e.name,kind:e.kind,phase:"notice",started_at:e.started_at,
				...(date(e.renewal_from_date) ? {renewal_from_date:e.renewal_from_date} : {}),
				...(date(e.renewal_to_date) ? {renewal_to_date:e.renewal_to_date} : {}),
				...(instant(e.renewal_from_ms) && zone(e.renewal_from_timezone) ? {renewal_from_ms:e.renewal_from_ms,renewal_from_timezone:e.renewal_from_timezone} : {}),
				...(instant(e.renewal_to_ms) && zone(e.renewal_to_timezone) ? {renewal_to_ms:e.renewal_to_ms,renewal_to_timezone:e.renewal_to_timezone} : {}),
				...(typeof e.read === "boolean" ? {read:e.read} : {}),
				...(typeof e.pinned === "boolean" ? {pinned:e.pinned} : {}),
			}];
		}
		if (e.kind === "cloudflare") {
			const metric = isCloudflareNoticeMetric(e.metric) ? e.metric : undefined;
			const percent = typeof e.usage_percent === "number" && Number.isFinite(e.usage_percent) &&
				e.usage_percent >= 0 && e.usage_percent <= 1e6 ? e.usage_percent : undefined;
			if (e.name !== "Cloudflare") return [];
			if (e.phase === "recovery") {
				if (e.metric !== undefined || e.usage_percent !== undefined || e.alert_threshold !== undefined) return [];
				return [{id:e.id,name:"Cloudflare",kind:"cloudflare",phase:"recovery",started_at:e.started_at,
					...(typeof e.read === "boolean" ? {read:e.read} : {}),
					...(typeof e.pinned === "boolean" ? {pinned:e.pinned} : {})}];
			}
			if (e.phase !== "notice" || (metric === undefined && percent === undefined)) return [];
			// Only the public description and ordinary ledger metadata belong in these rows.
			return [{
				id: e.id, name: "Cloudflare", kind: "cloudflare", phase: "notice", started_at: e.started_at,
				...(typeof e.alert_threshold === "number" && Number.isInteger(e.alert_threshold) &&
					e.alert_threshold >= 1 && e.alert_threshold <= 100 ? {alert_threshold:e.alert_threshold} : {}),
				...(metric !== undefined ? {metric} : {}),
				...(percent !== undefined ? {usage_percent:percent} : {}),
				...(typeof e.read === "boolean" ? {read:e.read} : {}),
				...(typeof e.pinned === "boolean" ? {pinned:e.pinned} : {}),
			}];
		}
		return ["offline", "resource", "traffic", "expiry", "expiry_online", "billing"].includes(e.kind ?? "") &&
			(e.phase === "notice" || e.phase === "recovery") &&
			((e.kind !== "expiry" && e.kind !== "expiry_online" && e.kind !== "billing") || (typeof e.expires_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.expires_on))) &&
			(e.kind !== "expiry_online" || e.phase === "notice") &&
			(e.metric === undefined || metrics.includes(e.metric)) ? [e as NoticeEvent] : [];
	});
	return {events, guestDot, guestDetails:ledger.guest_details === true, more:ledger.more, unread:typeof ledger.unread === "number" && Number.isSafeInteger(ledger.unread) && ledger.unread >= 0
		? ledger.unread : events.filter(e => !e.read).length};
}
