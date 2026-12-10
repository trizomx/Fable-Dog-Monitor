import { Bell } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";
import { monitorOrigin } from "@/lib/monitor-api";
import { noticeIsUnread, parseSeen, readPublicNotices, type PublicNotice } from "@/lib/public-notices";
import { safeLocalStorage } from "@/lib/storage";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const seenKey = "fable:public-notices:seen:v1:" + monitorOrigin;

function BellPopover({ items, signedIn }: { items: PublicNotice[]; signedIn: boolean }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [seen, setSeen] = useState(() => signedIn ? [] : parseSeen(safeLocalStorage.getItem(seenKey)));
	const unread = items.some(item => noticeIsUnread(item, signedIn, seen));
	useEffect(() => {
		if (signedIn) return;
		const sync = (event: StorageEvent) => {
			if (event.key === seenKey || event.key === null) setSeen(parseSeen(safeLocalStorage.getItem(seenKey)));
		};
		window.addEventListener("storage", sync);
		return () => window.removeEventListener("storage", sync);
	}, [signedIn]);
	useEffect(() => {
		if (signedIn || !open || !unread) return;
		const next = [...new Set([...parseSeen(safeLocalStorage.getItem(seenKey)), ...seen, ...items.map(item => item.id)])].slice(-200);
		safeLocalStorage.setItem(seenKey, JSON.stringify(next));
		setSeen(next);
	}, [signedIn, open, unread, items, seen]);
	const label = t(unread ? "publicNotice.unread" : "publicNotice.title");
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button variant="outline" size="sm" className="relative rounded-full px-[9px] bg-white dark:bg-black" aria-label={label} title={label} data-public-notice-bell="">
					<Bell aria-hidden="true" className="size-4" />
					{unread && <span data-notice-unread="" aria-hidden="true" className="absolute right-1 top-1 size-2 rounded-full bg-red-500 ring-2 ring-background" />}
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" sideOffset={8} collisionPadding={12} aria-label={t("publicNotice.title")} className="w-80 max-w-[calc(100vw-24px)] p-0 motion-reduce:animate-none">
				<h2 className="border-b px-4 py-3 text-sm font-semibold">{t("publicNotice.title")}</h2>
				{items.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{t("publicNotice.empty")}</p> : (
					<ul className="max-h-[min(55vh,24rem)] divide-y overflow-y-auto">
						{items.map(item => <li key={item.id} className="flex flex-col gap-1 px-4 py-3">
							<span className="break-words text-sm font-medium">
								{signedIn && noticeIsUnread(item, true, seen) && (
									<>
										<span aria-hidden="true" className="me-2 inline-block size-2 rounded-full bg-red-500" />
										<span className="sr-only">{t("publicNotice.unread")}: </span>
									</>
								)}
								{item.name}
							</span>
							<span className="text-xs text-muted-foreground">{"kind" in item
								? <>{t(`publicNotice.${item.kind}`)}{item.metric ? ` (${item.metric.toUpperCase()})` : ""} · <time dateTime={new Date(item.started_at).toISOString()}>{new Date(item.started_at).toLocaleString()}</time></>
								: t("publicNotice.expiry", { date: item.expires_on })}</span>
						</li>)}
					</ul>
				)}
			</PopoverContent>
		</Popover>
	);
}

export function PublicNoticeBell() {
	const config = useSiteConfig();
	const items = readPublicNotices(config.features?.fable_public_notices);
	const signedIn = config.authorization === true;
	return items === null ? null : <BellPopover key={signedIn ? "signed-in" : "visitor"} items={items} signedIn={signedIn} />;
}
