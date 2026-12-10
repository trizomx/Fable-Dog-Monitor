import { formatCloudflareQueryTime } from "@/lib/cloudflare-usage";
import { Bell, ArrowRightFromLine, CalendarDays, ChartNoAxesColumn, ChevronLeft, ChevronRight, CircleCheck, ReceiptText, Pin } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";
import { formatExpiryInstant } from "@/lib/expiry";
import { fetchNoticePage, markDashboardNoticeRead, monitorOrigin } from "@/lib/monitor-api";
import { cloudflareUsageSeverity, formatNoticeBilling, isCloudflareNoticeMetric, parseSeen, readNoticeLedger, readPublicNotices, type NoticeEvent } from "@/lib/public-notices";
import { safeLocalStorage } from "@/lib/storage";
import { CloudflareUsagePane, useCloudflareUsageSnapshot } from "./CloudflareUsagePane";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

type NoticeRow = Omit<NoticeEvent, "started_at" | "read"> & {started_at?: number; read?: boolean};
const cloudflareDots = { green: "bg-emerald-500", orange: "bg-orange-500", red: "bg-red-500" } as const;
const guestSeenKey = "fable:notice-guest-seen:v1:" + monitorOrigin;

function NoticePaneBody({ open, pane, children }: {open:boolean; pane?:string; children:ReactNode}) {
	const body = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const previous = useRef<{ pane: string | undefined; height: number } | null>(null);
	const active = useRef<Animation | null>(null);
	useLayoutEffect(() => {
		const surface = body.current;
		const inner = content.current;
		if (!open || !surface || !inner) {
			active.current?.cancel();
			active.current = null;
			previous.current = null;
			return;
		}
		const target = inner.offsetHeight;
		const last = previous.current;
		if (last && last.pane !== pane) {
			const from = active.current ? surface.offsetHeight : last.height;
			active.current?.cancel();
			active.current = null;
			if (Math.abs(from-target) > 1 && typeof surface.animate === "function"
				&& !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
				const motion = surface.animate([{height:`${from}px`},{height:`${target}px`}], {
					duration:240, easing:"cubic-bezier(0.22, 0.8, 0.3, 1)",
				});
				active.current = motion;
				motion.onfinish = () => { if (active.current === motion) active.current = null; };
			}
		}
		previous.current = {pane,height:target};
		if (typeof ResizeObserver === "function") {
			const observer = new ResizeObserver(() => {
				if (previous.current?.pane === pane && previous.current) previous.current.height = inner.offsetHeight;
			});
			observer.observe(inner);
			return () => observer.disconnect();
		}
	}, [open, pane]);
	useEffect(() => () => active.current?.cancel(), []);
	return <div ref={body} data-notice-pane="" className="overflow-hidden rounded-b-[inherit]">
		<div ref={content} key={pane ?? "list"} className={pane ? "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 motion-safe:duration-200" : undefined}>{children}</div>
	</div>;
}

function NoticePopover({ items, unread, more, signedIn, guestDot, requestedAt, usageScope, usageOnly, usageZone }: {
	items: NoticeRow[]; unread: number; more: boolean; signedIn: boolean; guestDot: boolean; requestedAt?: number; usageScope?: string; usageZone?: string; usageOnly?: boolean;
}) {
	const { t, i18n } = useTranslation();
	const [open, setOpen] = useState(false);
	const [older, setOlder] = useState<NoticeEvent[]>([]);
	const [page, setPage] = useState(0);
	const [moreOlder, setMoreOlder] = useState(true);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const [seen, setSeen] = useState(() => guestDot ? parseSeen(safeLocalStorage.getItem(guestSeenKey)) : []);
	const [usagePane, setUsagePane] = useState(false);
	const [expanded, setExpanded] = useState<string | null>(null);
	const [readError, setReadError] = useState<string | null>(null);
	const [readAck, setReadAck] = useState<{ ids: Set<string>; unread: number; at: number } | null>(null);
	const pending = useRef(new Map<string, AbortController>());
	const backButton = useRef<HTMLButtonElement>(null);
	const rowButtons = useRef(new Map<string, HTMLButtonElement>());
	const returnTo = useRef<string | null>(null);
	const usageButton = useRef<HTMLButtonElement>(null);
	const returnToUsage = useRef(false);
	// A config request triggered by focus/polling can finish after the write while
	// still carrying the old state. Rebase only on a request begun after the ACK.
	const currentAck = readAck && (requestedAt === undefined || requestedAt <= readAck.at) ? readAck : null;
	useEffect(() => {
		if (requestedAt === undefined) return;
		setReadAck(ack => ack && requestedAt > ack.at ? null : ack);
	}, [requestedAt]);

	useEffect(() => {
		const requests = pending.current;
		return () => { for (const abort of requests.values()) abort.abort(); };
	}, []);
	useEffect(() => {
		if (!guestDot) return;
		const sync = (event: StorageEvent) => {
			if (event.key === guestSeenKey || event.key === null) setSeen(parseSeen(safeLocalStorage.getItem(guestSeenKey)));
		};
		window.addEventListener("storage", sync);
		return () => window.removeEventListener("storage", sync);
	}, [guestDot]);
	const version = items.map(item => item.id + ":" + Number(!!item.pinned)).join("|");
	useEffect(() => {
		setOlder([]);
		setPage(0);
		setMoreOlder(true);
	}, [version]);

	async function loadOlder() {
		if (busy) return;
		setBusy(true);
		setFailed(false);
		try {
			const next = readNoticeLedger((await fetchNoticePage(page + 1)).features?.fable_notice_events);
			if (!next) throw new Error("Notice page unavailable");
			setOlder(previous => [...previous, ...next.events]);
			setPage(page + 1);
			setMoreOlder(next.more);
		} catch {
			setFailed(true);
		} finally {
			setBusy(false);
		}
	}
	const unique = new Map<string, NoticeRow>();
	for (const item of [...items, ...older]) if (!unique.has(item.id)) unique.set(item.id, item);
	const shown = [...unique.values()];
	useEffect(() => {
		if (!usageScope) setUsagePane(false);
	}, [usageScope]);
	const showingUsage = Boolean(usageScope && (usageOnly || usagePane));
	const selected = signedIn && !showingUsage ? shown.find(item => item.id === expanded && item.started_at !== undefined) : undefined;
	const showingId = showingUsage ? "cloudflare-usage-pane" : selected?.id;
	const hasBack = Boolean(selected || (showingUsage && !usageOnly));
	useEffect(() => {
		if (!open) return;
		if (hasBack) backButton.current?.focus({preventScroll:true});
		else if (returnToUsage.current) {
			usageButton.current?.focus({preventScroll:true});
			returnToUsage.current = false;
		}
		else if (returnTo.current) {
			rowButtons.current.get(returnTo.current)?.focus({preventScroll:true});
			returnTo.current = null;
		}
	}, [open, showingId, hasBack]);
	const displayedUnread = currentAck?.unread ?? unread;
	const showGuestDot = guestDot && items.some(item => !seen.includes(item.id));
	function togglePopover(next: boolean) {
		setOpen(next);
		if (!next) {
			returnTo.current = null;
			returnToUsage.current = false;
			setUsagePane(false);
			setExpanded(null);
			return;
		}
		if (guestDot) {
			const ids = [...new Set([...parseSeen(safeLocalStorage.getItem(guestSeenKey)), ...seen, ...items.map(item => item.id)])].slice(-200);
			safeLocalStorage.setItem(guestSeenKey, JSON.stringify(ids));
			setSeen(ids);
		}
	}

	async function markRead(item: NoticeRow) {
		if (!signedIn || item.read !== false || currentAck?.ids.has(item.id) || pending.current.has(item.id)) return;
		const abort = new AbortController();
		pending.current.set(item.id, abort);
		setReadError(null);
		try {
			const count = await markDashboardNoticeRead(item.id, abort.signal);
			if (abort.signal.aborted) return;
			const at = performance.now();
			setReadAck(ack => {
				const active = ack && (requestedAt === undefined || requestedAt <= ack.at) ? ack : null;
				return {ids:new Set([...(active?.ids ?? []),item.id]), unread:active ? Math.min(active.unread,count) : count, at};
			});
			setOlder(entries => entries.map(entry => entry.id === item.id ? {...entry,read:true} : entry));
		} catch {
			if (!abort.signal.aborted) setReadError(item.id);
		} finally {
			pending.current.delete(item.id);
		}
	}

	function toggleDetails(item: NoticeRow) {
		returnTo.current = item.id;
		if (usageScope && item.kind === "cloudflare") setUsagePane(true);
		else setExpanded(item.id);
		void markRead(item);
	}
	const usageTitle = t("publicNotice.cfUsageTitle");
	const title = usageOnly ? usageTitle : t("publicNotice.title");
	const locale = i18n.resolvedLanguage ?? "en";
	const timeFormat = new Intl.DateTimeFormat(locale, {year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"});
	const percentFormat = new Intl.NumberFormat(locale, {maximumFractionDigits:1});
	const detailTimeFormat = new Intl.DateTimeFormat(locale, {year:"numeric", month:"long", day:"numeric",
		hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23", timeZoneName:"shortOffset"});
	function describe(item: NoticeRow) {
		const recovered = item.phase === "recovery";
		const Icon = recovered ? CircleCheck : item.kind === "billing" ? ReceiptText :
			item.kind === "expiry" ? CalendarDays : item.kind === "offline" ? ArrowRightFromLine : ChartNoAxesColumn;
		const usageSeverity = item.kind === "cloudflare" ? cloudflareUsageSeverity(item.usage_percent) : undefined;
		const dotColor = usageSeverity ? cloudflareDots[usageSeverity] : recovered ? "bg-emerald-500" :
			item.kind === "billing" ? "bg-blue-500" : "bg-red-500";
		const key = recovered ? `publicNotice.recovery_${item.kind}` : `publicNotice.${item.kind}`;
		const billing = item.expires_on ? formatNoticeBilling({...item, expires_on:item.expires_on}, locale) : null;
		const amount = [billing?.amount, billing?.period].filter(Boolean).join(" / ");
		const expiryLabel = formatExpiryInstant(item.expire_at_ms, item.expire_timezone, locale) || item.expires_on;
		let summary: string;
		if (item.kind === "cloudflare" && item.usage_percent !== undefined) {
			// Avoid rounding 69.99% or 89.99% into a different color band.
			const percent = percentFormat.format(Math.floor(item.usage_percent * 10) / 10);
			if (isCloudflareNoticeMetric(item.metric)) {
				const metric = t(`publicNotice.cloudflare_short_${item.metric}`);
				summary = t("publicNotice.cloudflare_metricSummary", {metric,percent});
				if (item.metric === "doRequests") summary += " " + t("publicNotice.cfUsageEstimated");
			} else summary = t("publicNotice.cloudflare_summary", {percent});
		} else if (item.kind === "cloudflare" && isCloudflareNoticeMetric(item.metric)) summary = t(`publicNotice.cloudflare_${item.metric}`);
		else summary = t(key, {date:expiryLabel}) + (item.metric ? ` (${item.metric.toUpperCase()})` : "");
		const summaryColor = usageSeverity === "red" ? "text-red-700 dark:text-red-400" : "";
		return {recovered, Icon, dotColor, summary, summaryColor, amount};
	}
	const details = selected ? describe(selected) : null;
	const exactTime = selected?.started_at === undefined ? null : new Date(selected.started_at);
	return (
		<Popover open={open} onOpenChange={togglePopover}>
			<PopoverTrigger asChild>
				<Button variant="outline" size="sm" className="relative size-9 justify-center rounded-full p-0 bg-white dark:bg-black" aria-label={guestDot ? (showGuestDot ? t("publicNotice.unread") : title) : usageOnly ? title : `${title}: ${displayedUnread}`} title={title} data-public-notice-bell="">
					<Bell aria-hidden="true" className="size-4" />
					{showGuestDot && <span data-notice-guest-dot="" aria-hidden="true" className="pointer-events-none absolute right-[4px] top-[4px] size-2 rounded-full bg-red-500 ring-1 ring-background" />}
					{!guestDot && displayedUnread > 0 && (
						<span data-notice-count="" data-notice-unread="" aria-hidden="true" className="pointer-events-none absolute right-[4px] top-[4px] flex h-[13px] min-w-[13px] items-center justify-center rounded-full bg-red-500 px-[2px] text-[8px] font-semibold leading-none text-white tabular-nums ring-1 ring-background">
							{displayedUnread > 99 ? "99+" : displayedUnread}
						</span>
					)}
				</Button>
			</PopoverTrigger>
			<PopoverContent align="center" sideOffset={8} collisionPadding={16} aria-label={title} className="w-[21rem] max-w-[calc(100vw-32px)] p-0 [transform-origin:var(--radix-popover-content-transform-origin)] motion-reduce:animate-none">
				<div className="relative flex items-center border-b px-4 py-3">
					<button type="button" ref={backButton} aria-label={t("publicNotice.backToList")} title={t("publicNotice.backToList")}
						aria-hidden={!hasBack || undefined} tabIndex={hasBack ? 0 : -1} disabled={!hasBack}
						className={`absolute start-3 top-1/2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-[opacity,translate] duration-200 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none ${hasBack ? "opacity-100" : "pointer-events-none -translate-x-1 opacity-0"}`}
						onClick={() => { setExpanded(null); setUsagePane(false); }}>
						<ChevronLeft aria-hidden="true" className="size-4" />
					</button>
					<h2 data-notice-heading="" className={`text-sm font-semibold transition-[margin-inline-start] duration-200 ease-out motion-reduce:transition-none ${hasBack ? "ms-7" : "ms-0"}`}>{showingUsage ? usageTitle : title}</h2>
				</div>
				<NoticePaneBody open={open} pane={showingId}>
				{showingUsage ? (open && usageScope ? <CloudflareUsagePane scope={usageScope} zone={usageZone} /> : null) : selected && details && exactTime ? (
					<section data-notice-time-details="" aria-label={selected.name} className="max-h-[min(55vh,24rem)] overflow-y-auto px-4 py-4">
						<div className="flex items-start gap-2.5">
							<span aria-hidden="true" className={`mt-1.5 size-2 shrink-0 rounded-full ${details.dotColor}`} />
							<h3 className="min-w-0 break-words text-sm leading-5 font-semibold">{selected.name}</h3>
						</div>
						<div className="mt-3 flex items-start gap-[7px] text-[13px] leading-[19px] text-foreground/75">
							<details.Icon aria-hidden="true" className="mt-[2px] size-3.5 shrink-0 text-muted-foreground" />
							<span className={`min-w-0 [overflow-wrap:anywhere] ${details.summaryColor}`}>{details.summary}
								{details.amount && <span className="inline-block max-w-full whitespace-nowrap tabular-nums"> <span aria-hidden="true" className="text-muted-foreground">｜</span> {details.amount}</span>}
							</span>
						</div>
						<dl className="mt-4 border-t border-border/70 pt-3 text-xs">
							<dt className="text-muted-foreground">{t(selected.kind === "cloudflare" ? "publicNotice.cfUsagePreviousQuery" : "publicNotice.eventTime")}</dt>
							<dd className="mt-1 break-words tabular-nums"><time dateTime={exactTime.toISOString()}>{selected.kind === "cloudflare" ? formatCloudflareQueryTime(exactTime, locale, {exact:true,zone:usageZone,showOffset:true}) : detailTimeFormat.format(exactTime)}</time></dd>
						</dl>
						{readError === selected.id && <button type="button" className="mt-3 text-xs text-muted-foreground underline" onClick={() => void markRead(selected)}>{t("publicNotice.readRetry")}</button>}
					</section>
				) : <>
					{shown.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{t("publicNotice.empty")}</p> : (
					<ul className="max-h-[min(55vh,24rem)] divide-y overflow-y-auto">
						{shown.map(item => {
							const {recovered, Icon, dotColor, summary, summaryColor, amount} = describe(item);
							const isUnread = !guestDot && item.read === false && !currentAck?.ids.has(item.id);
							const timestamp = item.started_at === undefined ? null : new Date(item.started_at);
							const timeText = timestamp ? (item.kind === "cloudflare" ? formatCloudflareQueryTime(timestamp, locale, {exact:true,zone:usageZone}) : timeFormat.format(timestamp)) : "";
							const usageTimeLabel = timestamp && item.kind === "cloudflare"
								? `${t("publicNotice.cfUsagePreviousQuery")}: ${formatCloudflareQueryTime(timestamp, locale, {exact:true,zone:usageZone,showOffset:true})}`
								: undefined;
							const opensUsage = Boolean(usageScope && item.kind === "cloudflare");
							const clickable = timestamp && (signedIn || opensUsage);
							const detailLabel = opensUsage ? t("publicNotice.cfUsageOpenAlert") : t("publicNotice.showTimeDetails", {name:item.name});
							return <li key={item.id} className={`relative grid grid-cols-[0.5rem_minmax(0,1fr)] gap-x-2.5 px-4 py-3 ${isUnread ? "bg-foreground/[0.045]" : ""}`} data-notice-kind={recovered ? "recovery" : item.kind} data-notice-state={isUnread ? "unread" : undefined}>
								{clickable && (
									<button type="button" aria-label={`${detailLabel}, ${usageTimeLabel ?? timeText}`} title={usageTimeLabel} data-notice-row-trigger=""
										ref={element => { if (element) rowButtons.current.set(item.id,element); else rowButtons.current.delete(item.id); }}
										className="absolute inset-0 z-10 w-full cursor-pointer rounded-sm hover:bg-foreground/[0.025] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
										onClick={() => toggleDetails(item)} />
								)}
								<span aria-hidden="true" className={`mt-1.5 size-2 rounded-full ${dotColor}`} />
								<div className="grid min-w-0 gap-y-[7px]">
									<div className="flex min-w-0 items-baseline justify-between gap-2">
										<div className="flex min-w-0 items-center gap-1.5">
											{item.pinned && <Pin aria-label={t("publicNotice.pinned")} className="size-3 shrink-0" />}
											<span title={item.name} className="truncate text-sm leading-5 font-semibold tracking-[-0.015em]">{item.name}</span>
											{isUnread && <span className="inline-flex h-4 min-w-7 shrink-0 items-center justify-center rounded-[4px] bg-foreground/[0.07] px-[5px] text-center text-[10px] leading-none font-medium text-foreground/80">{t("publicNotice.unreadLabel")}</span>}
										</div>
										{timestamp && <time className="shrink-0 whitespace-nowrap text-[11px] leading-4 tabular-nums text-muted-foreground" dateTime={timestamp.toISOString()} title={usageTimeLabel} aria-label={usageTimeLabel}>{timeText}</time>}
									</div>
									<div className="flex min-w-0 items-start gap-[7px] text-[13px] leading-[19px] text-foreground/75">
										<Icon aria-hidden="true" className="mt-[2px] size-3.5 shrink-0 text-muted-foreground" />
										<span className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${summaryColor}`}>{summary}
											{amount && <span data-notice-billing="" className="inline-block max-w-full whitespace-nowrap tabular-nums"> <span aria-hidden="true" className="text-muted-foreground">｜</span> {amount}</span>}
										</span>
										{clickable && <ChevronRight aria-hidden="true" data-notice-details-arrow="" className="me-[1px] mt-[2px] size-3.5 shrink-0 text-muted-foreground" />}
									</div>
								</div>
							</li>;
						})}
						{more && moreOlder && <li className="flex justify-center p-2">
							<Button size="sm" variant="ghost" disabled={busy} onClick={() => void loadOlder()}>
								{t(failed ? "publicNotice.retry" : busy ? "publicNotice.loading" : "publicNotice.more")}
							</Button>
						</li>}
					</ul>
					)}
					{usageScope && !usageOnly && <div className="border-t px-4 py-1.5">
						<button type="button" ref={usageButton} className="flex w-full items-center gap-2 rounded-sm px-1 py-1.5 text-start text-xs font-medium text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
							onClick={() => { returnToUsage.current = true; setUsagePane(true); }}>
							<ChartNoAxesColumn aria-hidden="true" className="size-3.5" />
							<span className="flex-1">{usageTitle}</span>
							<ChevronRight aria-hidden="true" className="size-3.5" />
						</button>
					</div>}
				</>}
				</NoticePaneBody>
			</PopoverContent>
		</Popover>
	);
}

export function PublicNoticeBell() {
	const config = useSiteConfig();
	const usageScope = config.features?.fable_cloudflare_usage === true
		? `${config.authorization === true ? "admin" : "visitor"}:${config.historySession ?? 0}`
		: undefined;
	// Keep the authorized snapshot warm while the bell is closed.
	useCloudflareUsageSnapshot(usageScope);
	const ledger = readNoticeLedger(config.features?.fable_notice_events);
	if (ledger) return <NoticePopover key={`ledger:${config.authorization}:${ledger.guestDot}`} items={ledger.events}
		unread={ledger.unread} more={ledger.more} signedIn={config.authorization === true} guestDot={ledger.guestDot} requestedAt={config.noticeRequestStartedAt} usageScope={usageScope} usageZone={config.features?.fable_cloudflare_timezone} />;
	const legacy = readPublicNotices(config.features?.fable_public_notices);
	if (legacy === null) return usageScope
		? <NoticePopover key={`cf-usage:${usageScope}`} items={[]} unread={0} more={false} signedIn={false} guestDot={false} usageOnly usageScope={usageScope} usageZone={config.features?.fable_cloudflare_timezone} />
		: null;
	const items: NoticeRow[] = legacy.map(item => ({...item, kind:"kind" in item ? item.kind : "expiry", phase:"notice", read:item.read}));
	return <NoticePopover items={items} unread={items.filter(item => !item.read).length} more={false} signedIn={false} guestDot={false} usageScope={usageScope} usageZone={config.features?.fable_cloudflare_timezone} />;
}
