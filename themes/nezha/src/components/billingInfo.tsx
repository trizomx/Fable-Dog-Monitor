import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { NodeBilling } from "@/types/nezha-api";
import RemainPercentBar from "./RemainPercentBar";

dayjs.extend(utc);

export default function BillingInfo({
	billing,
	now,
}: {
	billing?: NodeBilling;
	now: number;
}) {
	const { t, i18n } = useTranslation();
	if (!billing) return null;

	const { amount, currency, cycleMonths, expiresOn } = billing;
	const locale = i18n.resolvedLanguage || "en";
	const yearly = cycleMonths % 12 === 0;
	const cycle = new Intl.NumberFormat(locale, {
		style: "unit",
		unit: yearly ? "year" : "month",
		unitDisplay: "short",
	}).format(yearly ? cycleMonths / 12 : cycleMonths);
	const expiry = expiresOn ? dayjs.utc(expiresOn) : undefined;
	const daysLeft = expiry?.diff(dayjs.utc(now).startOf("day"), "day");
	const cycleDays = expiry?.diff(expiry.subtract(cycleMonths, "month"), "day");
	const remaining =
		daysLeft === undefined || !cycleDays
			? 0
			: Math.min(100, Math.max(0, (100 * daysLeft) / cycleDays));

	return (
		<div className="flex min-w-0 flex-col gap-0.5 text-[10px] text-muted-foreground">
			{amount === 0 && (
				<p className="text-green-600">{t("billingInfo.free")}</p>
			)}
			{amount !== undefined && amount > 0 && (
				<p>
					{t("billingInfo.price")} {currency}
					{amount.toLocaleString(locale, {
						minimumFractionDigits: 2,
						maximumFractionDigits: 2,
					})}{" "}
					/ {cycle}
				</p>
			)}
			{daysLeft !== undefined && (
				<>
					<p className={cn(daysLeft < 0 && "text-red-600")}>
						{t(daysLeft < 0 ? "billingInfo.expired" : "billingInfo.remaining")}{" "}
						{Math.abs(daysLeft)} {t("billingInfo.days")}
					</p>
					<time dateTime={expiresOn} className="tabular-nums">
						{expiresOn}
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
