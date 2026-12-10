import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { fetchCachedCloudflareUsage, monitorOrigin } from "@/lib/monitor-api";
import { cloudflareUsageResetAt, formatCloudflareQueryTime } from "@/lib/cloudflare-usage";
import { cloudflareUsageSeverity } from "@/lib/public-notices";
import { Button } from "./ui/button";

const usageColors = { green: "bg-emerald-500", orange: "bg-orange-500", red: "bg-red-500" } as const;

export function useCloudflareUsageSnapshot(scope?: string) {
	return useQuery({
		queryKey: ["cf-usage", monitorOrigin, scope],
		queryFn: ({signal}) => fetchCachedCloudflareUsage(signal),
		enabled: scope !== undefined,
		staleTime: 60_000,
		gcTime: 90_000,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: false,
	});
}

export function CloudflareUsagePane({scope, zone}: {scope: string; zone?: string}) {
	const {t, i18n} = useTranslation();
	const snapshot = useCloudflareUsageSnapshot(scope);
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
	const formattedTime = formatCloudflareQueryTime(usage.observedAt, locale, {zone,showOffset:true});
	const resetAt = cloudflareUsageResetAt(usage.utcDay);
	const amount = new Intl.NumberFormat(locale, {maximumFractionDigits:2});
	const percent = new Intl.NumberFormat(locale, {style:"percent", maximumFractionDigits:1});
	return <section data-cloudflare-usage="" aria-label={t("publicNotice.cfUsageTitle")} className="max-h-[min(55vh,24rem)] space-y-3 overflow-y-auto px-4 py-3">
		<div className="space-y-0.5 text-xs text-muted-foreground">
			<p>{t("publicNotice.cfUsageDay", {day:usage.utcDay})}</p>
			<p>{t("publicNotice.cfUsageChecked", {time:formattedTime})}</p>
			{resetAt !== null && <p>{t("publicNotice.cfUsageResetAt", {time:formatCloudflareQueryTime(resetAt, locale, {zone,showOffset:true})})}</p>}
		</div>
		<dl className="space-y-3">
			{usage.rows.map(({metric, used, limit, estimated}) => {
				const ratio = used !== undefined && limit !== undefined ? used / limit : undefined;
				const severity = cloudflareUsageSeverity(ratio === undefined ? undefined : ratio * 100);
				const detail = t(`publicNotice.cfUsage_${metric}`) + (estimated ? t("publicNotice.cfUsageEstimated") : "");
				const label = t(`publicNotice.cloudflare_short_${metric}`) + (metric === "doDuration" ? " (GB-s)" : "");
				return <div key={metric} data-usage-metric={metric}>
					<div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-1.5 text-[11px] sm:text-xs">
						<dt className="truncate" title={detail}><span aria-hidden="true">{label}{estimated && <span className="ms-1 text-muted-foreground">{t("publicNotice.cfUsageEstimated")}</span>}</span><span className="sr-only">{detail}</span></dt>
						<dd className="whitespace-nowrap tabular-nums">{used === undefined ? "—" : amount.format(used)} / {limit === undefined ? "—" : amount.format(limit)}{ratio !== undefined && Number.isFinite(ratio) &&
							<span className="ms-1.5 text-muted-foreground">{percent.format(Math.floor(ratio * 1000) / 1000)}</span>}</dd>
					</div>
					{ratio !== undefined && severity && <div aria-hidden="true" className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
						<div className={`h-full rounded-full ${usageColors[severity]}`} style={{width:`${Math.min(1, ratio) * 100}%`}} />
					</div>}
				</div>;
			})}
		</dl>
	</section>;
}
