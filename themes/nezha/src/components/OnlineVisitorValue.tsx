import NumericText from "./NumericText";

export default function OnlineVisitorValue({ count, waiting }: { count: number | null; waiting: boolean }) {
	const value = count !== null && count > 999 ? "999+" : (count ?? "—");
	return (
		<span aria-hidden="true" className="inline-flex h-4 w-[2.75ch] shrink-0 items-center justify-center tabular-nums" data-online-visitor-value="">
			{waiting ? <span data-slot="skeleton" className="block size-2.5 animate-pulse rounded-[4px] bg-stone-200/70 motion-reduce:animate-none dark:bg-stone-700/60" /> :
				<NumericText value={value} className={typeof value === "number" && value < 100 ? "" : value === "999+" ? "text-[9px]" : "text-[10px]"} />}
		</span>
	);
}
