import NumericText from "./NumericText";

export default function OnlineVisitorValue({ count, waiting }: { count: number | null; waiting: boolean }) {
	const value = count !== null && count > 999 ? "999+" : (count ?? "—");
	return (
		<span aria-hidden="true" className="inline-flex -me-1 h-4 w-[2ch] shrink-0 items-center justify-center tabular-nums" data-online-visitor-value="">
			{waiting ? <span data-slot="skeleton" className="block h-2 w-[7px] animate-pulse rounded-[4px] bg-stone-200/70 motion-reduce:animate-none dark:bg-stone-700/60" /> :
				<NumericText value={value} className={typeof value === "number" && value < 100 ? "" : value === "999+" ? "text-[8px] tracking-[-0.06em]" : "text-[9px]"} />}
		</span>
	);
}
