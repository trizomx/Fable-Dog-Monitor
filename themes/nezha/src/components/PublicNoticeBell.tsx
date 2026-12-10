import { Bell, ArrowRightFromLine, CalendarDays, ChartNoAxesColumn, CircleCheck, ReceiptText, Pin } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";
import { fetchNoticePage } from "@/lib/monitor-api";
import { formatNoticeBilling, readNoticeLedger, readPublicNotices, type NoticeEvent } from "@/lib/public-notices";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

type NoticeRow = Omit<NoticeEvent, "started_at" | "read"> & {started_at?: number; read?: boolean};
function NoticePopover({ items, unread, more }: { items: NoticeRow[]; unread: number; more: boolean }) {
	const { t, i18n } = useTranslation();
	const [open, setOpen] = useState(false);
	const [older, setOlder] = useState<NoticeEvent[]>([]);
	const [page, setPage] = useState(0);
	const [moreOlder, setMoreOlder] = useState(true);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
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
	const title = t("publicNotice.title");
	const locale = i18n.resolvedLanguage ?? "en";
	const timeFormat = new Intl.DateTimeFormat(locale, {year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"});
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button variant="outline" size="sm" className="relative size-9 justify-center rounded-full p-0 bg-white dark:bg-black" aria-label={`${title}: ${unread}`} title={title} data-public-notice-bell="">
					<Bell aria-hidden="true" className="size-4" />
					{unread > 0 && (
						<span data-notice-count="" data-notice-unread="" aria-hidden="true" className="pointer-events-none absolute right-[4px] top-[4px] flex h-[13px] min-w-[13px] items-center justify-center rounded-full bg-red-500 px-[2px] text-[8px] font-semibold leading-none text-white tabular-nums ring-1 ring-background">
							{unread > 99 ? "99+" : unread}
						</span>
					)}
				</Button>
			</PopoverTrigger>
			<PopoverContent align="center" sideOffset={8} collisionPadding={16} aria-label={title} className="w-[21rem] max-w-[calc(100vw-32px)] p-0 [transform-origin:var(--radix-popover-content-transform-origin)] motion-reduce:animate-none">
				<h2 className="border-b px-4 py-3 text-sm font-semibold">{title}</h2>
				{shown.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{t("publicNotice.empty")}</p> : (
					<ul className="max-h-[min(55vh,24rem)] divide-y overflow-y-auto">
						{shown.map(item => {
							const recovered = item.phase === "recovery";
							const Icon = recovered ? CircleCheck : item.kind === "billing" ? ReceiptText :
								item.kind === "expiry" ? CalendarDays : item.kind === "offline" ? ArrowRightFromLine : ChartNoAxesColumn;
							const dotColor = recovered ? "bg-emerald-500" : item.kind === "billing" ? "bg-blue-500" : "bg-red-500";
							const key = recovered ? `publicNotice.recovery_${item.kind}` : `publicNotice.${item.kind}`;
							const billing = item.expires_on ? formatNoticeBilling({...item, expires_on:item.expires_on}, locale) : null;
							const amount = [billing?.amount, billing?.period].filter(Boolean).join(" / ");
							const isUnread = item.read === false;
							return <li key={item.id} className={`grid grid-cols-[0.5rem_minmax(0,1fr)] gap-x-2.5 px-4 py-3 ${isUnread ? "bg-foreground/[0.045]" : ""}`} data-notice-kind={recovered ? "recovery" : item.kind} data-notice-state={isUnread ? "unread" : undefined}>
								<span aria-hidden="true" className={`mt-1.5 size-2 rounded-full ${dotColor}`} />
								<div className="grid min-w-0 gap-y-[7px]">
									<div className="flex min-w-0 items-baseline justify-between gap-2">
										<div className="flex min-w-0 items-center gap-1.5">
											{item.pinned && <Pin aria-label={t("publicNotice.pinned")} className="size-3 shrink-0" />}
											<span title={item.name} className="truncate text-sm leading-5 font-semibold tracking-[-0.015em]">{item.name}</span>
											{isUnread && <span className="inline-flex h-4 min-w-7 shrink-0 items-center justify-center rounded-[4px] bg-foreground/[0.07] px-[5px] text-center text-[10px] leading-none font-medium text-foreground/80">{t("publicNotice.unreadLabel")}</span>}
										</div>
										{item.started_at !== undefined && <time className="shrink-0 whitespace-nowrap text-[11px] leading-4 tabular-nums text-muted-foreground" dateTime={new Date(item.started_at).toISOString()}>{timeFormat.format(item.started_at)}</time>}
									</div>
									<div className="flex min-w-0 items-start gap-[7px] text-[13px] leading-[19px] text-foreground/75">
										<Icon aria-hidden="true" className="mt-[2px] size-3.5 shrink-0 text-muted-foreground" />
										<span className="min-w-0 [overflow-wrap:anywhere]">{t(key, {date:item.expires_on})}{item.metric ? ` (${item.metric.toUpperCase()})` : ""}
											{amount && <span data-notice-billing="" className="inline-block max-w-full whitespace-nowrap tabular-nums"> <span aria-hidden="true" className="text-muted-foreground">｜</span> {amount}</span>}
										</span>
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
			</PopoverContent>
		</Popover>
	);
}

export function PublicNoticeBell() {
	const config = useSiteConfig();
	const ledger = readNoticeLedger(config.features?.fable_notice_events);
	if (ledger) return <NoticePopover items={ledger.events} unread={ledger.unread} more={ledger.more} />;
	const legacy = readPublicNotices(config.features?.fable_public_notices);
	if (legacy === null) return null;
	const items: NoticeRow[] = legacy.map(item => ({...item, kind:"kind" in item ? item.kind : "expiry", phase:"notice", read:item.read}));
	return <NoticePopover items={items} unread={items.filter(item => !item.read).length} more={false} />;
}
