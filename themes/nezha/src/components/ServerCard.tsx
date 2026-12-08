import { memo } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import ServerFlag from "@/components/ServerFlag";
import ServerUsageBar from "@/components/ServerUsageBar";
import { formatBytes } from "@/lib/format";
import {
	GetFontLogoClass,
	GetOsName,
	MageMicrosoftWindows,
} from "@/lib/logo-class";
import { saveMainPageScrollPosition } from "@/lib/navigation";
import { useRuntimeConfig } from "@/lib/runtime-config";
import { preloadServerDetail } from "@/lib/server-detail-preload";
import { cn, formatNezhaInfo, parsePublicNote } from "@/lib/utils";
import type { NezhaServer } from "@/types/nezha-api";
import BillingInfo from "./billingInfo";
import PlanInfo from "./PlanInfo";
import TrafficBar from "./TrafficBar";
import { Badge } from "./ui/badge";
import { Card } from "./ui/card";

function ServerCard({
	now,
	serverInfo,
}: {
	now: number;
	serverInfo: NezhaServer;
}) {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const {
		name,
		country_code,
		online,
		cpu,
		up,
		down,
		mem,
		stg,
		net_in_transfer,
		net_out_transfer,
		public_note,
		platform,
	} = formatNezhaInfo(now, serverInfo);

	const cardClick = () => {
		saveMainPageScrollPosition();
		navigate(`/server/${serverInfo.id}`);
	};

	const {
		backgroundImage: customBackgroundImage,
		showNetTransfer,
		fixedTopServerName,
	} = useRuntimeConfig();

	const parsedData = parsePublicNote(public_note);

	const heading = (
		<section
			className={cn(
				"flex max-w-full flex-col items-center gap-2 md:grid md:grid-cols-[auto_auto_minmax(0,1fr)] md:gap-x-2 md:gap-y-0",
				{ "lg:w-40": !fixedTopServerName },
			)}
		>
			<div className="flex max-w-full items-center justify-center gap-2 md:contents">
				<span
					className={cn("h-2 w-2 shrink-0 rounded-full md:row-span-2", {
						"bg-green-500": online,
						"bg-red-500": !online,
					})}
				/>
				<div className="flex min-w-[17px] shrink-0 justify-center md:row-span-2">
					<ServerFlag country_code={country_code} />
				</div>
				<p className="min-w-0 break-words text-center text-xs font-bold tracking-tight md:text-start">
					{name}
				</p>
			</div>
			<BillingInfo
				billing={serverInfo.billing}
				now={now}
				className="flex-row flex-wrap items-center justify-center gap-x-2 md:col-start-3 md:flex-col md:items-start"
			/>
		</section>
	);

	return online ? (
		<Card
			className={cn(
				"flex cursor-pointer flex-col items-center justify-start gap-3 p-3 transition-all hover:shadow-sm hover:ring-stone-300 md:px-5 dark:hover:ring-stone-700",
				{
					"flex-col": fixedTopServerName,
					"lg:flex-row": !fixedTopServerName,
				},
				{
					"bg-card/70": customBackgroundImage,
				},
			)}
			onClick={cardClick}
			onPointerEnter={preloadServerDetail}
			onPointerDown={preloadServerDetail}
			onFocus={preloadServerDetail}
		>
			{heading}
			<div className="flex w-full flex-col items-center gap-2 md:w-auto lg:items-start">
				<section
					className={cn(
						"grid w-full grid-cols-5 items-center gap-2 md:w-auto md:gap-3",
						{
							"lg:grid-cols-6 lg:gap-4": fixedTopServerName,
						},
					)}
				>
					{fixedTopServerName && (
						<div
							className={
								"hidden col-span-1 items-center lg:flex lg:flex-row gap-2"
							}
						>
							<div className="text-xs font-semibold">
								{platform.includes("Windows") ? (
									<MageMicrosoftWindows className="size-[10px]" />
								) : (
									<p className={`fl-${GetFontLogoClass(platform)}`} />
								)}
							</div>
							<div className="flex min-w-0 flex-col md:w-14">
								<p className="text-xs text-muted-foreground">
									{t("serverCard.system")}
								</p>
								<div className="flex items-center text-[10.5px] font-semibold">
									{platform.includes("Windows")
										? "Windows"
										: GetOsName(platform)}
								</div>
							</div>
						</div>
					)}
					<div className="flex min-w-0 flex-col md:w-14">
						<p className="text-xs text-muted-foreground">{"CPU"}</p>
						<div className="flex items-center text-xs font-semibold">
							{cpu.toFixed(2)}%
						</div>
						<ServerUsageBar value={cpu} />
					</div>
					<div className="flex min-w-0 flex-col md:w-14">
						<p className="text-xs text-muted-foreground">
							{t("serverCard.mem")}
						</p>
						<div className="flex items-center text-xs font-semibold">
							{mem.toFixed(2)}%
						</div>
						<ServerUsageBar value={mem} />
					</div>
					<div className="flex min-w-0 flex-col md:w-14">
						<p className="text-xs text-muted-foreground">
							{t("serverCard.stg")}
						</p>
						<div className="flex items-center text-xs font-semibold">
							{stg.toFixed(2)}%
						</div>
						<ServerUsageBar value={stg} />
					</div>
					<div className="flex min-w-0 flex-col md:w-14">
						<p className="text-xs text-muted-foreground">
							{t("serverCard.upload")}
						</p>
						<div className="flex items-center text-xs font-semibold">
							{up >= 1024
								? `${(up / 1024).toFixed(2)}G/s`
								: up >= 1
									? `${up.toFixed(2)}M/s`
									: `${(up * 1024).toFixed(2)}K/s`}
						</div>
					</div>
					<div className="flex min-w-0 flex-col md:w-14">
						<p className="text-xs text-muted-foreground">
							{t("serverCard.download")}
						</p>
						<div className="flex items-center text-xs font-semibold">
							{down >= 1024
								? `${(down / 1024).toFixed(2)}G/s`
								: down >= 1
									? `${down.toFixed(2)}M/s`
									: `${(down * 1024).toFixed(2)}K/s`}
						</div>
					</div>
				</section>
				{showNetTransfer && (
					<section className={"flex items-center w-full justify-between gap-1"}>
						<Badge
							variant="secondary"
							className="items-center flex-1 justify-center rounded-[8px] text-nowrap text-[11px] border-muted-50 shadow-md shadow-neutral-200/30 dark:shadow-none"
						>
							{t("serverCard.upload")}:{formatBytes(net_out_transfer)}
						</Badge>
						<Badge
							variant="outline"
							className="items-center flex-1 justify-center rounded-[8px] text-nowrap text-[11px] shadow-md shadow-neutral-200/30 dark:shadow-none"
						>
							{t("serverCard.download")}:{formatBytes(net_in_transfer)}
						</Badge>
					</section>
				)}
				{serverInfo.trafficQuota && (
					<TrafficBar quota={serverInfo.trafficQuota} />
				)}
				{parsedData?.planDataMod && <PlanInfo parsedData={parsedData} />}
			</div>
		</Card>
	) : (
		<Card
			className={cn(
				"flex flex-col items-center justify-start gap-3 sm:gap-0 p-3 md:px-5 cursor-pointer hover:bg-accent/50 transition-colors",
				showNetTransfer
					? "lg:min-h-[91px] min-h-[123px]"
					: "lg:min-h-[61px] min-h-[93px]",
				{
					"flex-col": fixedTopServerName,
					"lg:flex-row": !fixedTopServerName,
				},
				{
					"bg-card/70": customBackgroundImage,
				},
			)}
			onClick={cardClick}
			onPointerEnter={preloadServerDetail}
			onPointerDown={preloadServerDetail}
			onFocus={preloadServerDetail}
		>
			{heading}
			{serverInfo.trafficQuota && (
				<div className="w-full md:max-w-xs">
					<TrafficBar quota={serverInfo.trafficQuota} />
				</div>
			)}
			{parsedData?.planDataMod && <PlanInfo parsedData={parsedData} />}
		</Card>
	);
}

export default memo(ServerCard);
