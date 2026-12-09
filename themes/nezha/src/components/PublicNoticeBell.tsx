import { Bell } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";
import { monitorOrigin } from "@/lib/monitor-api";
import { parseSeen, readPublicNotices, type ExpiryNotice } from "@/lib/public-notices";
import { safeLocalStorage } from "@/lib/storage";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const seenKey = "fable:public-notices:seen:v1:" + monitorOrigin;

function BellPopover({ items }: { items: ExpiryNotice[] }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [seen, setSeen] = useState(() => parseSeen(safeLocalStorage.getItem(seenKey)));
	const unread = items.some(item => !seen.includes(item.id));
	useEffect(() => {
		const sync = (event: StorageEvent) => {
			if (event.key === seenKey || event.key === null) setSeen(parseSeen(safeLocalStorage.getItem(seenKey)));
		};
		window.addEventListener("storage", sync);
		return () => window.removeEventListener("storage", sync);
	}, []);
	useEffect(() => {
		if (!open || !unread) return;
		const next = [...new Set([...parseSeen(safeLocalStorage.getItem(seenKey)), ...seen, ...items.map(item => item.id)])].slice(-200);
		safeLocalStorage.setItem(seenKey, JSON.stringify(next));
		setSeen(next);
	}, [open, unread, items, seen]);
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
							<span className="break-words text-sm font-medium">{item.name}</span>
							<span className="text-xs text-muted-foreground">{t("publicNotice.expiry", { date: item.expires_on })}</span>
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
	return items === null ? null : <BellPopover items={items} />;
}
