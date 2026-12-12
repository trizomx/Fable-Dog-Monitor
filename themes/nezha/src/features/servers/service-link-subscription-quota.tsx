import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { ServiceLinkSubscription } from "@/lib/service-link-subscription";

function size(n: number) {
	return n >= 1024 ** 4 ? [(n / 1024 ** 4).toFixed(2), "TiB"] :
		n >= 1024 ** 3 ? [(n / 1024 ** 3).toFixed(1), "GiB"] :
			n >= 1024 ** 2 ? [(n / 1024 ** 2).toFixed(1), "MiB"] :
				n >= 1024 ? [(n / 1024).toFixed(1), "KiB"] : [String(Math.round(n)), "B"];
}

export function ServiceLinkSubscriptionQuota({ subscription }: { subscription: ServiceLinkSubscription }) {
	const { t, i18n } = useTranslation();
	const key = "serviceLinks.subscription.";
	if (!subscription.available) return <span className="link-pool-unknown" title={t(key + "unavailable")}>—</span>;
	const { quota, remaining, approximate, incomplete, expiresAt, details } = subscription;
	const estimate = approximate || incomplete;
	const balance = size(remaining);
	const fraction = remaining / quota;
	const title = incomplete ? t(key + "incomplete") : estimate ? t(key + "approximate") : t(key + "remaining");
	const rings = <>
		<span className="link-usage-value"><strong>{estimate ? "≈" : ""}{balance[0]}</strong><small>{balance[1]}</small></span>
		<svg className="link-ring" viewBox="0 0 36 36" aria-hidden="true"
			style={{ "--ring-hue": Math.round(fraction * 110) } as CSSProperties}>
			<circle className="link-ring-track" cx="18" cy="18" r="15" />
			<circle className="link-ring-fill" cx="18" cy="18" r="15"
				style={{ strokeDashoffset: 94.25 * (1 - fraction) }} />
		</svg>
	</>;
	if (!details) return <div className="link-usage" title={title}>{rings}</div>;
	const locale = i18n.resolvedLanguage ?? "en";
	return <details className="link-pool-details">
		<summary className="link-usage" aria-label={t(key + "details")} title={title}>{rings}</summary>
		<dl className="link-pool-breakdown link-subscription-breakdown">
			<div><dt>{t(key + "quota")}</dt><dd>{size(quota).join(" ")}</dd></div>
			<div><dt>{t(key + "official")}</dt><dd>{size(details.officialUsed).join(" ")}</dd></div>
			<div><dt>{t(key + "increment")}</dt><dd>{size(details.estimatedIncrement).join(" ")}</dd></div>
			<div><dt>{t(key + "remaining")}</dt><dd>{estimate ? "≈" : ""}{balance.join(" ")}</dd></div>
			<div><dt>{t(key + "observed")}</dt><dd>{new Date(details.observedAt).toLocaleString(locale)}</dd></div>
			{expiresAt && <div><dt>{t(key + "expiry")}</dt><dd>{new Date(expiresAt).toLocaleDateString(locale)}</dd></div>}
			{incomplete && <p role="status">{t(key + "incomplete")}</p>}
		</dl>
	</details>;
}
