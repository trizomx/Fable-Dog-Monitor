import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import HomeSkeleton from "@/components/loading/HomeSkeleton";
import ServerOverview from "@/components/ServerOverview";
import { useSiteConfig } from "@/context/site-config";
import { selectServers } from "@/features/servers/selectors";
import { ServerControls } from "@/features/servers/server-controls";
import { ServerList } from "@/features/servers/server-list";
import { BackendErrorState } from "@/features/servers/server-states";
import { useServerPreferences } from "@/features/servers/use-server-preferences";
import { useServiceLinks } from "@/features/servers/use-service-links";
import { ServiceLinksLoading } from "@/features/servers/service-links-loading";
import { useSort } from "@/hooks/use-sort";
import { useStatus } from "@/hooks/use-status";
import { useWebSocketContext } from "@/hooks/use-websocket-context";
import { useRuntimeConfig } from "@/lib/runtime-config";

const loadServiceLinkCards = () => import("@/features/servers/service-link-cards");
type ServiceLinkCardsView = Awaited<ReturnType<typeof loadServiceLinkCards>>["default"];
const GlobalMap = lazy(() => import("@/components/GlobalMap"));

export default function Servers({
	backendError,
	configurationLoading = false,
}: {
	backendError?: Error | null;
	configurationLoading?: boolean;
}) {
	const { plugins, historySession } = useSiteConfig();
	const hasServices = plugins?.service_links?.enabled === true;
	const sort = useSort();
	const { sortType, sortOrder } = sort;
	const { lastData, loadError } = useWebSocketContext();
	const { status } = useStatus();
	const nezhaWsData = lastData;
	const preferences = useServerPreferences(
		hasServices,
		nezhaWsData,
		!configurationLoading,
	);
	const { showMap, showServices, inline, currentGroup } = preferences;
	const showServiceCards = !configurationLoading && showServices === "1";
	const [ServiceLinkCards, setServiceLinkCards] = useState<ServiceLinkCardsView | null>(null);
	const [serviceChunkFailure, setServiceChunkFailure] = useState<unknown>(null);
	const preloadServiceLinkCards = useCallback(async () => {
		const module = await loadServiceLinkCards();
		setServiceLinkCards(() => module.default);
	}, []);
	// Start the authorized request and chunk before the node snapshot can
	// unblock rendering. The cards consume this observer, not a second fetch.
	const serviceLinks = useServiceLinks(
		showServiceCards,
		!configurationLoading && hasServices && Boolean(nezhaWsData) && !loadError && !backendError,
		preloadServiceLinkCards,
	);
	useEffect(() => {
		if (!showServiceCards || ServiceLinkCards) return;
		// A warmed module is rendered directly; do not suspend again on an
		// import that was already downloaded before the first click.
		void preloadServiceLinkCards().catch((error: unknown) => setServiceChunkFailure(error));
	}, [ServiceLinkCards, preloadServiceLinkCards, showServiceCards]);

	const { backgroundImage: customBackgroundImage } = useRuntimeConfig();

	const groupServerIdSets = useMemo(() => {
		const groups = new Map<string, Set<string>>();
		for (const node of nezhaWsData?.servers ?? []) {
			if (!node.group) continue;
			const ids = groups.get(node.group) ?? new Set<string>();
			ids.add(node.id);
			groups.set(node.group, ids);
		}
		return groups;
	}, [nezhaWsData]);
	const groupTabs = ["All", ...groupServerIdSets.keys()];
	const {
		down,
		downSpeed,
		filteredServers,
		offlineServers,
		onlineServers,
		totalServers,
		up,
		upSpeed,
	} = useMemo(
		() =>
			selectServers({
				data: nezhaWsData,
				currentGroup,
				groupServerIdSets,
				status,
				sortType,
				sortOrder,
			}),
		[nezhaWsData, currentGroup, groupServerIdSets, status, sortType, sortOrder],
	);

	const currentBackendError = backendError || loadError;

	if (!nezhaWsData && currentBackendError) {
		return <BackendErrorState error={currentBackendError} />;
	}

	if (!nezhaWsData || configurationLoading) {
		return <HomeSkeleton />;
	}

	if (showServiceCards && !ServiceLinkCards && serviceChunkFailure !== null)
		throw serviceChunkFailure;
	const hasServers = nezhaWsData.servers.length > 0;

	return (
		<div className="mx-auto w-full max-w-5xl px-0">
			<ServerOverview
				total={totalServers}
				online={onlineServers}
				offline={offlineServers}
				up={up}
				down={down}
				upSpeed={upSpeed}
				downSpeed={downSpeed}
			/>
			<ServerControls
				{...preferences}
				{...sort}
				hasServers={hasServers}
				hasServices={hasServices}
				groupTabs={groupTabs}
				customBackgroundImage={customBackgroundImage}
			/>
			{hasServers && showMap === "1" && (
				<Suspense fallback={null}>
					<GlobalMap now={nezhaWsData.now} serverList={nezhaWsData.servers} />
				</Suspense>
			)}
			{showServiceCards && (ServiceLinkCards
				? <ServiceLinkCards key={historySession} servers={nezhaWsData.servers} query={serviceLinks} />
				: <ServiceLinksLoading />)}
			<ServerList
				hasServers={hasServers}
				filteredServers={filteredServers}
				inline={inline}
				now={nezhaWsData.now}
			/>
		</div>
	);
}
