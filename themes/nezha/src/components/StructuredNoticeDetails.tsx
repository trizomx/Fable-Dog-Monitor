import { cloudflareUsageResetAt, formatCloudflareQueryTime } from "@/lib/cloudflare-usage";
import { useTranslation } from "react-i18next";
import type { ComponentType, ReactNode } from "react";
import { formatNoticeExpiry } from "@/lib/expiry";
import { formatNoticeBilling, formatNoticeWallTime, isCloudflareNoticeMetric, isRenewalNoticeKind, type NoticeEvent } from "@/lib/public-notices";

const resourceMetrics: Record<string,[string,string]> = {
	cpu:["CPU","percent"],ram:["RAM","percent"],disk:["Disk","percent"],
	tcpConn:["TCP","count"],udpConn:["UDP","count"],netIn:["↓","bandwidth"],netOut:["↑","bandwidth"],
};
type StructuredEvent = Omit<NoticeEvent,"started_at" | "read">;

function Field({name, children, hint}: {name:string; children:ReactNode; hint?:string}) {
	return <div className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-baseline gap-x-2" title={hint}>
		<dt className="font-medium text-muted-foreground">{name}</dt>
		<dd className="min-w-0 text-end tabular-nums [overflow-wrap:anywhere]">{children}</dd>
	</div>;
}

export function StructuredNoticeDetails({
	item, at, Icon, dotColor, readRetry, usageZone, openUsage,
}: {
	item: StructuredEvent; at: Date; Icon: ComponentType<{className?:string; "aria-hidden"?:boolean}>;
	dotColor:string; readRetry?:()=>void; usageZone?:string; openUsage?:()=>void;
}) {
	const {t,i18n} = useTranslation();
	const locale = i18n.resolvedLanguage ?? "en";
	const recovered = item.phase === "recovery";
	const noticeTime = formatNoticeWallTime(at);
	const isCloudflare = item.kind === "cloudflare";
	const isPoolGap = item.kind === "traffic_pool_gap";
	const name = isPoolGap ? t("publicNotice.traffic_pool_gap_name") : item.name;
	const isRenewal = isRenewalNoticeKind(item.kind);
	const cfReset = isCloudflare ? cloudflareUsageResetAt(at.toISOString().slice(0,10)) : null;
	const needsManualAction = item.kind === "expiry_online";
	const isDated = item.kind === "expiry" || item.kind === "billing" || needsManualAction;
	const expiry = formatNoticeExpiry(item.expires_on, item.expire_at_ms, item.expire_timezone);
	const billing = isDated && !needsManualAction && item.expires_on ? formatNoticeBilling({...item,expires_on:item.expires_on},locale) : null;
	const amount = billing?.amount === undefined ? null : [billing.amount,billing.period].filter(Boolean).join(" / ");
	const offline = item.kind === "offline" && Number.isSafeInteger(item.offline_at) && item.offline_at! > 0 && item.offline_at! <= at.getTime()
		? new Date(item.offline_at!) : null;
	const number = new Intl.NumberFormat(locale,{maximumFractionDigits:1});
	const validValue = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0;
	function resourceText(value:number, type:string) {
		if (type === "percent") return number.format(value) + "%";
		if (type === "bandwidth") return number.format(value * 8 / 1e6) + " Mbps";
		return number.format(Math.round(value));
	}
	const measured = Array.isArray(item.alert_metrics) ? item.alert_metrics.filter(m => m &&
		Object.prototype.hasOwnProperty.call(resourceMetrics,m.metric) && validValue(m.value) && validValue(m.threshold)).slice(0,7) : [];
	const duration = offline && recovered ? Math.floor((at.getTime() - offline.getTime()) / 1000) : null;
	const durationText = duration === null ? "—" : [
		[Math.floor(duration/3600),"hour"],[Math.floor(duration/60)%60,"minute"],[duration%60,"second"],
	].flatMap(([value,unit])=>value || unit === "second" && duration === 0 ? [
		new Intl.NumberFormat(locale,{style:"unit",unit:String(unit),unitDisplay:"narrow"}).format(Number(value))
	] : []).join(" ");
	const status = item.kind === "offline" ? t(recovered ? "publicNotice.detailOnline" : "publicNotice.detailOffline")
		: t(recovered ? "publicNotice.detailRecovered" : "publicNotice.detailAlerting");
	const summary = isCloudflare ? t(recovered ? "publicNotice.recovery_cloudflare" : "publicNotice.cfAlertTitle") : needsManualAction ? t("publicNotice.detailExpiryOnlineTitle") : item.kind === "expiry" ? t("publicNotice.detailExpiryTitle")
		: item.kind === "billing" ? t("publicNotice.detailBillingTitle")
		: t(`publicNotice.${recovered ? "recovery_" : ""}${item.kind}`);
	return <section data-notice-time-details="" data-structured-notice={item.kind}
		aria-label={name} className="max-h-[min(55vh,24rem)] overflow-y-auto px-4 py-4">
		<div className="flex items-center gap-2.5">
			<span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dotColor}`} />
			<h3 className="min-w-0 break-words text-base leading-5 font-semibold">{name}</h3>
		</div>
		<div className="mt-2.5 flex items-center gap-2 text-[13px] leading-5 font-medium text-foreground/80">
			<Icon aria-hidden={true} className="size-4 shrink-0 text-muted-foreground" /><span>{summary}</span>
		</div>
		<dl className="mt-3 space-y-2.5 border-t border-border/70 pt-3 text-xs">
			{isPoolGap && item.gap_from !== undefined && item.gap_to !== undefined ? <>
				<Field name={t("publicNotice.traffic_pool_gap_from")}>
					{formatNoticeWallTime(new Date(item.gap_from), "Asia/Shanghai").dateTime}
				</Field>
				<Field name={t("publicNotice.traffic_pool_gap_to")}>
					{formatNoticeWallTime(new Date(item.gap_to), "Asia/Shanghai").dateTime}
				</Field>
				<Field name={t("publicNotice.traffic_pool_gap_review_label")}>{t("publicNotice.traffic_pool_gap_review")}</Field>
			</> : isRenewal ? <>
				<Field name={t("publicNotice.renewalPreviousExpiry")}>
					{formatNoticeExpiry(item.renewal_from_date, item.renewal_from_ms, item.renewal_from_timezone) || "—"}
				</Field>
				<Field name={t("publicNotice.renewalNewExpiry")}>
					{formatNoticeExpiry(item.renewal_to_date, item.renewal_to_ms, item.renewal_to_timezone) || "—"}
				</Field>
				{item.kind === "renewal_auto" && <Field name={t("publicNotice.renewalSource")}>{t("publicNotice.renewalAutoHint")}</Field>}
			</> : isCloudflare && recovered ? (
				<Field name={t("publicNotice.cfUsageResetLabel")}>
					<time dateTime={at.toISOString()}>{formatCloudflareQueryTime(at,locale,{zone:usageZone,exact:true,showOffset:true})}</time>
				</Field>
			) : isCloudflare ? <>
				<Field name={t("publicNotice.detailMetric")}>
					{isCloudflareNoticeMetric(item.metric) ? t(`publicNotice.cloudflare_short_${item.metric}`) : "—"}
				</Field>
				<Field name={t("publicNotice.cfAlertUsage")}>
					{validValue(item.usage_percent) ? number.format(item.usage_percent) + "%" : "—"}
				</Field>
				<Field name={t("publicNotice.detailThreshold")}>
					{validValue(item.alert_threshold) ? number.format(item.alert_threshold) + "%" : "—"}
				</Field>
				{cfReset !== null && <Field name={t("publicNotice.cfUsageResetLabel")}>
					<time dateTime={new Date(cfReset).toISOString()}>{formatCloudflareQueryTime(cfReset,locale,{zone:usageZone,showOffset:true})}</time>
				</Field>}
			</> : isDated ? <>
				{item.kind === "billing" && <Field name={t("publicNotice.detailGeneratedDate")} hint={t("publicNotice.detailGeneratedHint")}>
					<time dateTime={noticeTime.date}>{noticeTime.date}</time>
				</Field>}
				<Field name={t("publicNotice.detailExpiryTime")}>
					{expiry || "—"}
				</Field>
				{amount !== null && <Field name={t("publicNotice.detailRenewalAmount")}>{amount}</Field>}
				{needsManualAction && <Field name={t("publicNotice.detailManualAction")}>{t("publicNotice.detailExpiryOnlineAction")}</Field>}
			</> : <>
				<Field name={t("publicNotice.detailStatus")}>
					<span className={`inline-flex rounded-md px-2 py-0.5 font-medium ${recovered
						? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
						: "bg-red-500/10 text-red-700 dark:text-red-400"}`}>{status}</span>
				</Field>
				{item.kind === "offline" ? <>
					<Field name={t("publicNotice.detailOfflineTime")} hint={t("publicNotice.detailOfflineHint")}>
						{offline ? <time dateTime={offline.toISOString()}>{formatNoticeWallTime(offline).dateTime}</time> : "—"}
					</Field>
					{recovered && <Field name={t("publicNotice.detailRecoveryTime")}><time dateTime={at.toISOString()}>{noticeTime.dateTime}</time></Field>}
					<Field name={t("publicNotice.detailDuration")}>{durationText}</Field>
				</> : item.kind === "traffic" ? <>
					<Field name={t("publicNotice.detailTrafficUsage")}>{validValue(item.alert_value) ? number.format(item.alert_value) + "%" : "—"}</Field>
					<Field name={t("publicNotice.detailThreshold")}>{validValue(item.alert_threshold) ? number.format(item.alert_threshold) + "%" : "—"}</Field>
				</> : measured.length ? <>
					{measured.map(m => {
						const [label,type] = resourceMetrics[m.metric];
						const metricLabel = t(`publicNotice.detailMetric_${m.metric}`,{defaultValue:label});
						return <Field key={m.metric} name={metricLabel} hint={t("publicNotice.detailMeasuredAndThreshold")}>
							{resourceText(m.value,type)} <span className="text-muted-foreground">/</span> {resourceText(m.threshold,type)}
						</Field>;
					})}
				</> : <Field name={t("publicNotice.detailMetric")}>
					{item.metric && Object.prototype.hasOwnProperty.call(resourceMetrics,item.metric) ? t(`publicNotice.detailMetric_${item.metric}`,{defaultValue:resourceMetrics[item.metric][0]}) : "—"}
				</Field>}
			</>}
		</dl>
		{measured.length > 0 && <p className="mt-1.5 text-end text-[10px] leading-4 text-muted-foreground">{t("publicNotice.detailMeasuredAndThreshold")}</p>}
		{!(isCloudflare && recovered) && <dl className="mt-3 border-t border-border/70 pt-3 text-xs text-muted-foreground">
			<Field name={t(isCloudflare ? "publicNotice.cfUsagePreviousQuery" : "publicNotice.eventTime")}>
				<time className="text-[11px]" dateTime={at.toISOString()}>{isCloudflare ? formatCloudflareQueryTime(at,locale,{zone:usageZone,exact:true,showOffset:true}) : noticeTime.withZone}</time>
			</Field>
		</dl>}
		{openUsage && <button type="button" className="mt-3 text-xs font-medium text-foreground underline underline-offset-2" onClick={openUsage}>{t("publicNotice.cfUsageOpenAlert")}</button>}
		{readRetry && <button type="button" className="mt-3 text-xs text-muted-foreground underline" onClick={readRetry}>{t("publicNotice.readRetry")}</button>}
	</section>;
}
