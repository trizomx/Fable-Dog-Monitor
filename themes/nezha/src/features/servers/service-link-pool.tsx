import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { ServiceLinkPool } from "@/lib/monitor-api";

const size = (n: number) => n >= 1024 ** 4 ? [(n / 1024 ** 4).toFixed(2), "TiB"] : [(n / 1024 ** 3).toFixed(1), "GiB"];

export function ServiceLinkPoolQuota({pool}: {pool: ServiceLinkPool}) {
	const {t}=useTranslation();
	if (!pool.available) return <span className="link-pool-unknown" title={t("serviceLinks.pool.unavailable")}>—</span>;
	const balance=size(pool.remaining);
	const details = pool.details;
	const rings = <>
		<span className="link-usage-value"><strong>{pool.approximate?"≈":""}{balance[0]}</strong><small>{balance[1]}</small></span>
		<svg className="link-ring link-pool-ring" viewBox="0 0 36 36" aria-hidden="true">
			{[pool.billingRatio, pool.monthlyRatio].map((ratio,i)=>{
				const percent=100*ratio,tint=i===1?58*Math.max(0,Math.min(1,(percent-45)/35)):0;
				return <g key={i}>
					<circle className="link-ring-track" cx="18" cy="18" r={i===0?15:9} pathLength={100}/>
					<circle className="link-ring-fill" cx="18" cy="18" r={i===0?15:9} pathLength={100}
						style={{strokeDasharray:100,strokeDashoffset:100-percent,opacity:percent>0?1:0,
							"--ring-hue":Math.round(percent*1.1+tint)} as CSSProperties}/>
				</g>;
			})}
		</svg>
	</>;
	if (!details) return <div className="link-usage">{rings}</div>;
	const {quota,billingUsed,monthlyUsed,billingResetAt,monthlyResetAt,used,locked,limiting}=details;
	const cycles=[
		["billing",Math.max(0,quota-billingUsed),billingResetAt],
		["monthly",Math.max(0,quota-monthlyUsed),monthlyResetAt],
	] as const;
	const parts=[["used",used],["locked",locked],["available",pool.remaining]] as const;
	return <details className="link-pool-details">
		<summary className="link-usage" aria-label={t("serviceLinks.pool.details")}>{rings}</summary>
		<dl className="link-pool-breakdown">
			{cycles.map(([key,remaining,reset])=><div key={key} data-limiting={limiting==="both"||limiting===key}>
				<dt>{t(`serviceLinks.pool.${key}`)}</dt><dd title={new Date(reset).toLocaleString()}>{size(remaining).join(" ")}</dd>
			</div>)}
			<div><dt>{t("serviceLinks.pool.limit")}</dt><dd>{t(`serviceLinks.pool.${limiting}`)}</dd></div>
			<div><dt>{t("serviceLinks.pool.next")}</dt><dd>{new Date(pool.nextResetAt).toLocaleDateString()}</dd></div>
			<div className="link-pool-segments" aria-hidden="true">{parts.map(([key,value])=><span key={key} data-part={key} style={{width:(value/quota*100)+"%"}}/>)}</div>
			{parts.map(([key,value])=><div key={key}><dt>{t(`serviceLinks.pool.${key}`)}</dt><dd>{size(value).join(" ")}</dd></div>)}
		</dl>
	</details>;
}
