import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { LoadingSpinner } from "@/components/loading/Loader";
import type { ServiceLink, StandaloneSubscriptionLink } from "@/lib/monitor-api";
import { subscriptionTraffic } from "@/lib/subscription-traffic-history";
import type { NezhaServer } from "@/types/nezha-api";

const backgroundThresholdMs = 8_000;
const refreshToastMs = 1_000;

function reloadDashboard() {
	window.location.reload();
}

export function SubscriptionResumeRefresh({
	links,
	nodes,
	hasHeldReadout,
	reload = reloadDashboard,
}: {
	links: readonly (ServiceLink | StandaloneSubscriptionLink)[];
	nodes: ReadonlyMap<string, NezhaServer>;
	hasHeldReadout?: (link: StandaloneSubscriptionLink) => boolean;
	reload?: () => void;
}) {
	const { t } = useTranslation();
	const [refreshing, setRefreshing] = useState(false);
	const eligibleSubscriptions = () => links.flatMap((link) => {
		if (link.kind !== "subscription" || link.serviceNodeIds.length === 0) return [];
		const members = link.serviceNodeIds.map(id => nodes.get(id));
		const online = (node: NezhaServer | undefined) => node?.online === true;
		if (!members.every(Boolean) || !(link.allowPartialOnline ? members.some(online) : members.every(online)))
			return [];
		return [{ link, members }];
	});

	const getMissingRates = () => eligibleSubscriptions().filter(({ link, members }) =>
		!hasHeldReadout?.(link) &&
		!subscriptionTraffic(members.map(() => undefined), link.allowPartialOnline, members, Date.now()).readoutRates,
	).map(({ link }) => link.id);
	const missingRates = useEffectEvent(getMissingRates);
	const reloadIfStillEligible = useEffectEvent((ids: string[]) => {
		if (!document.hidden && navigator.onLine &&
			getMissingRates().some(id => ids.includes(id))) reload();
		else setRefreshing(false);
	});

	useEffect(() => {
		let hiddenAt: number | null = null;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const cancel = () => {
			clearTimeout(timer);
			timer = undefined;
			setRefreshing(false);
		};
		const onVisibility = () => {
			if (document.hidden) {
				hiddenAt ??= Date.now();
				cancel();
				return;
			}
			const since = hiddenAt;
			hiddenAt = null;
			if (since === null || Date.now() - since < backgroundThresholdMs || !navigator.onLine) return;
			const ids = missingRates();
			if (!ids.length) return;
			setRefreshing(true);
			timer = setTimeout(() => reloadIfStillEligible(ids), refreshToastMs);
		};
		document.addEventListener("visibilitychange", onVisibility);
		window.addEventListener("offline", cancel);
		return () => {
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("offline", cancel);
		};
	}, []);

	if (!refreshing) return null;
	// Nezha Dash v2 Header.RefreshToast (1dd038b), with its existing
	// refresh-toast-in keyframe and spinner. Only the trigger is Fable-specific.
	return createPortal(
		<div role="status" className="refresh-toast-animate fixed left-1/2 -translate-x-1/2 top-8 z-999 flex items-center justify-between gap-4 rounded-[50px] border border-solid bg-white px-2 py-1.5 shadow-xl shadow-black/5 dark:border-stone-700 dark:bg-stone-800 dark:shadow-none motion-reduce:animate-none">
			<section className="flex items-center gap-1.5 motion-reduce:[&_svg]:animate-none">
				<LoadingSpinner />
				<p className="text-[12.5px] font-medium">{t("refreshing")}...</p>
			</section>
		</div>,
		document.body,
	);
}
