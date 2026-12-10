import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { fetchCachedCloudflareUsage, monitorOrigin } from "@/lib/monitor-api";
import { cloudflareUsageSeverity } from "@/lib/public-notices";
import { Button } from "./ui/button";

const usageColors = { green: "bg-emerald-500", blue: "bg-blue-500", red: "bg-red-500" } as const;

export function CloudflareUsagePane({scope}: {scope: string}) {
	const {t, i18n} = useTranslation();
	const snapshot = useQuery({
		queryKey: ["cf-usage", monitorOrigin, scope],
		queryFn: ({signal}) => fetchCachedCloudflareUsage(signal),
		staleTime: 60_000,
		gcTime: 90_000,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: false,
	});
	if (snapshot.isPending) return <p role="status" className="p-4 text-sm text-muted-foreground">{t("publicNotice.loading")}</p>;
	if (snapshot.isError && !snapshot.data) return <div className="space-y-2 p-4">
		<p role="status" className="text-sm text-muted-foreground">{t("publicNotice.cfUsageUnavailable")}</p>
		<Button type="button" size="sm" variant="ghost" className="h-auto px-0" onClick={() => void snapshot.refetch()}>
			{t("publicNotice.retry")}
		</Button>
	</div>;
	const usage = snapshot.data;
	if (!usage) return <p className="p-4 text-sm text-muted-foreground">{t("publicNotice.cfUsageEmpty")}</p>;
	const locale = i18n.resolvedLanguage ?? "en";
	const formattedTime = new Intl.DateTimeFormat(locale, {dateStyle:"short", timeStyle:"short", timeZone:"UTC"}).format(usage.observedAt);
	const amount = new Intl.NumberFormat(locale, {maximumFractionDigits:2});
	const percent = new Intl.NumberFormat(locale, {style:"percent", maximumFractionDigits:1});
	return <section data-cloudflare-usage="" aria-label={t("publicNotice.cfUsageTitle")} className="max-h-[min(55vh,24rem)] space-y-3 overflow-y-auto px-4 py-3">
		<div className="space-y-0.5 text-xs text-muted-foreground">
			<p>{t("publicNotice.cfUsageDay", {day:usage.utcDay})}</p>
			<p>{t("publicNotice.cfUsageChecked", {time:formattedTime})}</p>
		</div>
		<dl className="space-y-3">
			{usage.rows.map(({metric, used, limit, estimated}) => {
				const ratio = used !== undefined && limit !== undefined ? used / limit : undefined;
				const severity = cloudflareUsageSeverity(ratio === undefined ? undefined : ratio * 100);
				return <div key={metric}>
					<div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs">
						<dt>{t(`publicNotice.cfUsage_${metric}`)}{estimated && <span className="ms-1 text-muted-foreground">{t("publicNotice.cfUsageEstimated")}</span>}</dt>
						<dd className="tabular-nums">{used === undefined ? "—" : amount.format(used)} / {limit === undefined ? "—" : amount.format(limit)}{ratio !== undefined && Number.isFinite(ratio) &&
							<span className="ms-2 text-muted-foreground">{percent.format(Math.floor(ratio * 1000) / 1000)}</span>}</dd>
					</div>
					{ratio !== undefined && severity && <div aria-hidden="true" className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
						<div className={`h-full rounded-full ${usageColors[severity]}`} style={{width:`${Math.min(1, ratio) * 100}%`}} />
					</div>}
				</div>;
			})}
		</dl>
	</section>;
}
