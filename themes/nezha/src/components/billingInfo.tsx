import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { useTranslation } from "react-i18next";
import { formatExpiryInstant } from "@/lib/expiry";
import { cn } from "@/lib/utils";
import type { NodeBilling } from "@/types/nezha-api";
import RemainPercentBar from "./RemainPercentBar";

dayjs.extend(utc);

export default function BillingInfo({
	billing,
	now,
	className,
}: {
	billing?: NodeBilling;
	now: number;
	className?: string;
}) {
	const { t, i18n } = useTranslation();
	if (!billing) return null;

	const { amount, currency, cycleMonths, expiresOn, expiresAt, expiryTimeZone } = billing;
	const locale = i18n.resolvedLanguage || "en";
	const yearly = cycleMonths % 12 === 0;
	const cycleLabel = new Intl.NumberFormat(locale, {
		style: "unit",
		unit: yearly ? "year" : "month",
		unitDisplay: "short",
	}).format(yearly ? cycleMonths / 12 : cycleMonths);
	const cycle =
		cycleMonths === 1 && locale.startsWith("zh")
			? "月"
			: cycleMonths === 12 && locale.startsWith("zh")
				? "年"
				: cycleLabel;
	const expiry = expiresOn ? dayjs.utc(expiresOn) : undefined;
	const exact = formatExpiryInstant(expiresAt, expiryTimeZone, locale);
	const delta = exact && expiresAt !== undefined ? expiresAt-now : undefined;
	const daysLeft = delta === undefined ? expiry?.diff(dayjs.utc(now).startOf("day"), "day") :
		delta >= 0 ? Math.ceil(delta/86_400_000) : -Math.ceil(-delta/86_400_000);
	const cycleDays = expiry?.diff(expiry.subtract(cycleMonths, "month"), "day");
	const remaining =
		daysLeft === undefined || !cycleDays
			? 0
			: Math.min(100, Math.max(0, (100 * daysLeft) / cycleDays));

	return (
		<div
			className={cn(
				"flex min-w-0 flex-col gap-px text-[10px] leading-tight text-muted-foreground",
				className,
			)}
		>
			{amount === 0 && (
				<p className="whitespace-nowrap text-green-600">
					{t("billingInfo.free")}
				</p>
			)}
			{amount !== undefined && amount > 0 && (
				<p className="whitespace-nowrap">
					{t("billingInfo.price")}: {currency}
					{amount.toLocaleString(locale, {
						minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
						maximumFractionDigits: 2,
					})}
					/{cycle}
				</p>
			)}
			{daysLeft !== undefined && (
				<>
					<p
						className={cn("whitespace-nowrap", daysLeft < 0 && "text-red-600")}
						title={exact ? `${exact} (${expiryTimeZone})` : expiresOn}
					>
						{t(daysLeft < 0 ? "billingInfo.expired" : "billingInfo.remaining")}:{" "}
						{Math.abs(daysLeft)} {t("billingInfo.days")}
					</p>
					<time dateTime={exact && expiresAt !== undefined ? new Date(expiresAt).toISOString() : expiresOn}
						className={exact ? "break-words" : "sr-only"} title={exact ? expiryTimeZone : undefined}>
						{exact || expiresOn}
					</time>
					{daysLeft >= 0 && (
						<RemainPercentBar
							label={t("billingInfo.remaining")}
							value={remaining}
						/>
					)}
				</>
			)}
		</div>
	);
}
