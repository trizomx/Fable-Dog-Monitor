import { type CSSProperties, type ReactNode, type SyntheticEvent, Fragment, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ServiceLinkPool, ServiceLinkPoolWindow } from "@/lib/monitor-api";

const size = (n: number) => n >= 1024 ** 4 ? [(n / 1024 ** 4).toFixed(2), "TiB"] : [(n / 1024 ** 3).toFixed(1), "GiB"];

type Cycle = "billing" | "monthly";

function PoolRings({ratios, limiting}: {
 ratios: readonly [Cycle, number][];
 limiting?: Cycle | "both";
}) {
	return <svg className="link-ring link-pool-ring" viewBox="0 0 36 36" aria-hidden="true">
		<g className="link-ring-cycles" data-limiting={limiting}>
		{ratios.map(([cycle,ratio])=>{
			const percent=100*ratio;
			const isMonthly=cycle==="monthly";
			const tint=isMonthly ? 58*Math.max(0,Math.min(1,(percent-45)/35)) : 0;
			const radius=isMonthly ? 9 : 15;
			return <g key={cycle} className="link-ring-cycle" data-cycle={cycle}>
				<circle className="link-ring-cycle-track" cx="18" cy="18" r={radius} pathLength={100}/>
				<circle className="link-ring-cycle-fill" cx="18" cy="18" r={radius} pathLength={100}
					style={{strokeDashoffset:100-percent,opacity:percent>0?1:0,
						"--ring-hue":Math.round(percent*1.1+tint)} as CSSProperties}/>
			</g>;
		})}
		</g>
	</svg>;
}

function PartialPool({pool}: {pool: Extract<ServiceLinkPool,{available:false}>}) {
	const {t}=useTranslation();
	const windows: [Cycle, ServiceLinkPoolWindow][] = [];
	if (pool.billingWindow) windows.push(["billing", pool.billingWindow]);
	if (pool.monthlyWindow) windows.push(["monthly", pool.monthlyWindow]);
	const onToggle = usePoolDetailsDismissal();
	if (windows.length===0) return <span className="link-pool-unknown" title={t("serviceLinks.pool.unavailable")}>—</span>;

	const rings = <>
		<div className="link-usage-text">
			{windows.map(([cycle,window])=>{
				const [balance,balanceUnit]=size(window.remaining);
				const [used,unit]=size(window.used);
				const label=t(`serviceLinks.pool.${cycle}`);
				const reset=window.nextResetAt!==undefined ? ` · ${t("serviceLinks.pool.next")}: ${new Date(window.nextResetAt).toLocaleString()}` : "";
				const title=`${label} · ${t("serviceLinks.remaining")}: ${balance} ${balanceUnit} · ${t("serviceLinks.pool.used")}: ${size(window.used).join(" ")} / ${size(window.quota).join(" ")}${reset}`;
				return <span key={cycle} className="link-usage-value" title={title} data-window={cycle}>
					<strong>{used}</strong><small>{unit}</small>
				</span>;
			})}
		</div>
		<PoolRings ratios={windows.map(([cycle,window])=>[cycle, window.remaining/window.quota])} />
	</>;
	if (!pool.showDetails) return <div className="link-usage" data-pool-partial="">{rings}</div>;
	return <details className="link-pool-details" data-pool-partial="" onToggle={onToggle}>
		<summary className="link-usage" aria-label={t("serviceLinks.pool.details")}>{rings}</summary>
		<dl className="link-pool-breakdown">
			{windows.map(([cycle,window])=><Fragment key={cycle}>
				<div data-detail-window={cycle}><dt>{t(`serviceLinks.pool.${cycle}`)}</dt><dd>{size(window.used).join(" ")} / {size(window.quota).join(" ")}</dd></div>
				<div><dt>{t("serviceLinks.remaining")}</dt><dd>{size(window.remaining).join(" ")}</dd></div>
				{window.nextResetAt!==undefined&&<div>
					<dt>{t("serviceLinks.pool.next")}</dt><dd>{new Date(window.nextResetAt).toLocaleString()}</dd>
				</div>}
			</Fragment>)}
		</dl>
	</details>;
}

function usePoolDetailsDismissal() {
	const stopListening = useRef<AbortController | null>(null);

	useEffect(() => () => stopListening.current?.abort(), []);

	function onToggle(event: SyntheticEvent<HTMLDetailsElement>) {
		const details = event.currentTarget;
		stopListening.current?.abort();
		stopListening.current = null;
		if (!details.open) return;

		const controller = new AbortController();
		stopListening.current = controller;
		const options = { capture: true, passive: true, signal: controller.signal };
		const close = () => { details.open = false; };
		const view = details.ownerDocument.defaultView;
		let touchStart: { x: number; y: number } | undefined;

		view?.addEventListener("click", (event) => {
			if (!event.composedPath().includes(details)) close();
		}, options);
		view?.addEventListener("scroll", close, options);
		view?.addEventListener("wheel", (event) => {
			if (!event.ctrlKey && (event.deltaX || event.deltaY)) close();
		}, options);
		view?.addEventListener("touchstart", (event) => {
			const touch = event.touches.length === 1 ? event.touches[0] : undefined;
			touchStart = touch && { x: touch.clientX, y: touch.clientY };
		}, options);
		view?.addEventListener("touchmove", (event) => {
			const touch = event.touches.length === 1 ? event.touches[0] : undefined;
			if (touch && touchStart && Math.hypot(touch.clientX - touchStart.x, touch.clientY - touchStart.y) >= 8) close();
		}, options);
	}

	return onToggle;
}

export function ServiceLinkPoolQuota({pool}: {pool: ServiceLinkPool}) {
	if (!pool.available) return <PartialPool pool={pool} />;
	const balance=size(pool.remaining);
	const details = pool.details;
	const limiting = pool.billingRatio === pool.monthlyRatio ? "both" :
		pool.billingRatio < pool.monthlyRatio ? "billing" : "monthly";
	const rings = <>
		<span className="link-usage-value"><strong>{balance[0]}</strong><small>{balance[1]}</small></span>
		<PoolRings ratios={[["billing",pool.billingRatio],["monthly",pool.monthlyRatio]]} limiting={limiting} />
	</>;
	if (!details) return <div className="link-usage">{rings}</div>;
	return <PoolBreakdown pool={pool} details={details}>{rings}</PoolBreakdown>;
}

function PoolBreakdown({pool, details, children}: {
	pool: Extract<ServiceLinkPool, {available: true}>;
	details: NonNullable<Extract<ServiceLinkPool, {available: true}>["details"]>;
	children: ReactNode;
}) {
	const {t}=useTranslation();
	const onToggle = usePoolDetailsDismissal();
	const {quota,billingUsed,monthlyUsed,billingResetAt,monthlyResetAt,used,locked,limiting:detailLimit}=details;
	const cycles=[
		["billing",Math.max(0,quota-billingUsed),billingResetAt],
		["monthly",Math.max(0,quota-monthlyUsed),monthlyResetAt],
	] as const;
	const parts=[["used",used],["locked",locked],["available",pool.remaining]] as const;
	return <details className="link-pool-details" onToggle={onToggle}>
		<summary className="link-usage" aria-label={t("serviceLinks.pool.details")}>{children}</summary>
		<dl className="link-pool-breakdown">
			{cycles.map(([key,remaining,reset])=><div key={key} data-limiting={detailLimit==="both"||detailLimit===key}>
				<dt>{t(`serviceLinks.pool.${key}`)}</dt><dd title={new Date(reset).toLocaleString()}>{size(remaining).join(" ")}</dd>
			</div>)}
			<div><dt>{t("serviceLinks.pool.limit")}</dt><dd>{t(`serviceLinks.pool.${detailLimit}`)}</dd></div>
			<div><dt>{t("serviceLinks.pool.next")}</dt><dd>{new Date(pool.nextResetAt).toLocaleDateString()}</dd></div>
			<div className="link-pool-segments" aria-hidden="true">{parts.map(([key,value])=><span key={key} data-part={key} style={{width:(value/quota*100)+"%"}}/>)}</div>
			{parts.map(([key,value])=><div key={key}><dt>{t(`serviceLinks.pool.${key}`)}</dt><dd>{size(value).join(" ")}</dd></div>)}
		</dl>
	</details>;
}
