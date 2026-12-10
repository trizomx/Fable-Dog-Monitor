import { Bell, ArrowRightFromLine, CalendarDays, ChartNoAxesColumn, ChevronRight, CircleCheck, ReceiptText, Pin } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";
import { fetchNoticePage, markDashboardNoticeRead, monitorOrigin } from "@/lib/monitor-api";
import { formatNoticeBilling, parseSeen, readNoticeLedger, readPublicNotices, type NoticeEvent } from "@/lib/public-notices";
import { safeLocalStorage } from "@/lib/storage";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

type NoticeRow = Omit<NoticeEvent, "started_at" | "read"> & {started_at?: number; read?: boolean};
const guestSeenKey = "fable:notice-guest-seen:v1:" + monitorOrigin;

function NoticePopover({ items, unread, more, signedIn, guestDot }: {
	items: NoticeRow[]; unread: number; more: boolean; signedIn: boolean; guestDot: boolean;
}) {
	const { t, i18n } = useTranslation();
	const [open, setOpen] = useState(false);
	const [older, setOlder] = useState<NoticeEvent[]>([]);
	const [page, setPage] = useState(0);
	const [moreOlder, setMoreOlder] = useState(true);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const [seen, setSeen] = useState(() => guestDot ? parseSeen(safeLocalStorage.getItem(guestSeenKey)) : []);
	const [expanded, setExpanded] = useState<string | null>(null);
	const [readError, setReadError] = useState<string | null>(null);
	const [readIds, setReadIds] = useState<Set<string>>(() => new Set());
	const [actualUnread, setActualUnread] = useState<number | null>(null);
	const pending = useRef(new Map<string, AbortController>());
	const regionId = useId();
	useEffect(() => {
		setReadIds(new Set());
		setActualUnread(null);
	}, [items, unread]);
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
	const displayedUnread = actualUnread ?? unread;
	const showGuestDot = guestDot && items.some(item => !seen.includes(item.id));
	function togglePopover(next: boolean) {
		setOpen(next);
		if (!next) {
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
		if (!signedIn || item.read !== false || readIds.has(item.id) || pending.current.has(item.id)) return;
		const abort = new AbortController();
		pending.current.set(item.id, abort);
		setReadError(null);
		try {
			const count = await markDashboardNoticeRead(item.id, abort.signal);
			if (abort.signal.aborted) return;
			setReadIds(ids => new Set([...ids,item.id]));
			setOlder(entries => entries.map(entry => entry.id === item.id ? {...entry,read:true} : entry));
			setActualUnread(previous => previous === null ? count : Math.min(previous,count));
		} catch {
			if (!abort.signal.aborted) setReadError(item.id);
		} finally {
			pending.current.delete(item.id);
		}
	}

	function toggleDetails(item: NoticeRow) {
		if (expanded === item.id) { setExpanded(null); return; }
		setExpanded(item.id);
		void markRead(item);
	}
	const title = t("publicNotice.title");
	const locale = i18n.resolvedLanguage ?? "en";
	const timeFormat = new Intl.DateTimeFormat(locale, {year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"});
	const detailTimeFormat = new Intl.DateTimeFormat(locale, {year:"numeric", month:"long", day:"numeric",
		hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23", timeZoneName:"shortOffset"});
	return (
		<Popover open={open} onOpenChange={togglePopover}>
			<PopoverTrigger asChild>
				<Button variant="outline" size="sm" className="relative size-9 justify-center rounded-full p-0 bg-white dark:bg-black" aria-label={guestDot ? (showGuestDot ? t("publicNotice.unread") : title) : `${title}: ${displayedUnread}`} title={title} data-public-notice-bell="">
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
				<h2 className="border-b px-4 py-3 text-sm font-semibold">{title}</h2>
				{shown.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{t("publicNotice.empty")}</p> : (
					<ul className="max-h-[min(55vh,24rem)] divide-y overflow-y-auto">
						{shown.map((item, index) => {
							const recovered = item.phase === "recovery";
							const Icon = recovered ? CircleCheck : item.kind === "billing" ? ReceiptText :
								item.kind === "expiry" ? CalendarDays : item.kind === "offline" ? ArrowRightFromLine : ChartNoAxesColumn;
							const dotColor = recovered ? "bg-emerald-500" : item.kind === "billing" ? "bg-blue-500" : "bg-red-500";
							const key = recovered ? `publicNotice.recovery_${item.kind}` : `publicNotice.${item.kind}`;
							const billing = item.expires_on ? formatNoticeBilling({...item, expires_on:item.expires_on}, locale) : null;
							const amount = [billing?.amount, billing?.period].filter(Boolean).join(" / ");
							const isUnread = !guestDot && item.read === false && !readIds.has(item.id);
							const detailOpen = expanded === item.id;
							const detailId = `${regionId}-${index}`;
							const timestamp = item.started_at === undefined ? null : new Date(item.started_at);
							return <li key={item.id} className={`grid grid-cols-[0.5rem_minmax(0,1fr)] gap-x-2.5 px-4 py-3 ${isUnread ? "bg-foreground/[0.045]" : ""}`} data-notice-kind={recovered ? "recovery" : item.kind} data-notice-state={isUnread ? "unread" : undefined}>
								<span aria-hidden="true" className={`mt-1.5 size-2 rounded-full ${dotColor}`} />
								<div className="grid min-w-0 gap-y-[7px]">
									<div className="flex min-w-0 items-baseline justify-between gap-2">
										<div className="flex min-w-0 items-center gap-1.5">
											{item.pinned && <Pin aria-label={t("publicNotice.pinned")} className="size-3 shrink-0" />}
											<span title={item.name} className="truncate text-sm leading-5 font-semibold tracking-[-0.015em]">{item.name}</span>
											{isUnread && <span className="inline-flex h-4 min-w-7 shrink-0 items-center justify-center rounded-[4px] bg-foreground/[0.07] px-[5px] text-center text-[10px] leading-none font-medium text-foreground/80">{t("publicNotice.unreadLabel")}</span>}
										</div>
										{timestamp && <div className="flex shrink-0 items-center gap-1">
											<time className="whitespace-nowrap text-[11px] leading-4 tabular-nums text-muted-foreground" dateTime={timestamp.toISOString()}>{timeFormat.format(timestamp)}</time>
											{signedIn && <button type="button" aria-label={t(detailOpen ? "publicNotice.hideTimeDetails" : "publicNotice.showTimeDetails", {name:item.name})}
												aria-expanded={detailOpen} aria-controls={detailOpen ? detailId : undefined} data-notice-details-trigger=""
												className="-me-1.5 -my-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring" onClick={() => toggleDetails(item)}>
												<ChevronRight aria-hidden="true" className={`size-3.5 transition-transform motion-reduce:transition-none ${detailOpen ? "rotate-90" : ""}`}/>
											</button>}
										</div>}
									</div>
									<div className="flex min-w-0 items-start gap-[7px] text-[13px] leading-[19px] text-foreground/75">
										<Icon aria-hidden="true" className="mt-[2px] size-3.5 shrink-0 text-muted-foreground" />
										<span className="min-w-0 [overflow-wrap:anywhere]">{t(key, {date:item.expires_on})}{item.metric ? ` (${item.metric.toUpperCase()})` : ""}
											{amount && <span data-notice-billing="" className="inline-block max-w-full whitespace-nowrap tabular-nums"> <span aria-hidden="true" className="text-muted-foreground">｜</span> {amount}</span>}
										</span>
									</div>
									{detailOpen && timestamp && signedIn && (
										<div id={detailId} className="rounded-md border border-border/70 px-2.5 py-2 text-xs" data-notice-time-details="">
											<div className="text-muted-foreground">{t("publicNotice.eventTime")}</div>
											<time className="mt-0.5 block break-words tabular-nums" dateTime={timestamp.toISOString()}>{detailTimeFormat.format(timestamp)}</time>
											{readError === item.id && <button type="button" className="mt-1.5 text-muted-foreground underline" onClick={() => void markRead(item)}>{t("publicNotice.readRetry")}</button>}
										</div>
									)}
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
			</PopoverContent>
		</Popover>
	);
}

export function PublicNoticeBell() {
	const config = useSiteConfig();
	const ledger = readNoticeLedger(config.features?.fable_notice_events);
	if (ledger) return <NoticePopover key={`ledger:${config.authorization}:${ledger.guestDot}`} items={ledger.events}
		unread={ledger.unread} more={ledger.more} signedIn={config.authorization === true} guestDot={ledger.guestDot} />;
	const legacy = readPublicNotices(config.features?.fable_public_notices);
	if (legacy === null) return null;
	const items: NoticeRow[] = legacy.map(item => ({...item, kind:"kind" in item ? item.kind : "expiry", phase:"notice", read:item.read}));
	return <NoticePopover items={items} unread={items.filter(item => !item.read).length} more={false} signedIn={false} guestDot={false} />;
}
