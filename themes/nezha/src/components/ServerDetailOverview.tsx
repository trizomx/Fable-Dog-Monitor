import countries from "i18n-iso-countries";
import enLocale from "i18n-iso-countries/langs/en.json";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { BackIcon } from "@/components/Icon";
import { ServerDetailLoading } from "@/components/loading/ServerDetailLoading";
import ServerFlag from "@/components/ServerFlag";
import { Badge } from "@/components/ui/badge";
import { useWebSocketContext } from "@/hooks/use-websocket-context";
import { formatBytes } from "@/lib/format";
import { useRuntimeConfig } from "@/lib/runtime-config";
import { safeSessionStorage } from "@/lib/storage";
import { cn, formatNezhaInfo } from "@/lib/utils";
import NumericText from "./NumericText";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "./ui/tooltip";

const mobileMetricDivider =
	"max-sm:relative max-sm:pl-3 max-sm:before:absolute max-sm:before:inset-y-1.5 max-sm:before:left-0 max-sm:before:w-px max-sm:before:bg-border";

function compactCpuModel(model: string) {
	const compact = model
		.replace(/\((?:R|TM)\)|[®™]/gi, "")
		.replace(/(?:\s*@\s*|\s+)\d+(?:[.,]\d+)?\s*[KMG]Hz\s*$/i, "")
		.replace(/\b(Xeon)\s+CPU\b/i, "$1")
		.replace(/\s+(?:\d+-Core\s+)?Processor\s*$/i, "")
		.replace(/(\d[\w-]*)\s+CPU\s*$/i, "$1")
		.replace(/^Intel\s+(?=(?:Xeon|Core|Pentium|Celeron|Atom)\b)/i, "")
		.replace(/^AMD\s+(?=(?:EPYC|Ryzen|Athlon|Opteron|Threadripper)\b)/i, "")
		.replace(/^EPYC-(?=[a-z])/i, "EPYC ")
		.replace(/\s+/g, " ")
		.trim();
	return compact || model;
}

export default function ServerDetailOverview({
	server_id,
}: {
	server_id: string;
}) {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const { backgroundImage: customBackgroundImage } = useRuntimeConfig();

	const [hasHistory, setHasHistory] = useState(false);
	const [clock, setClock] = useState(Date.now);

	useEffect(() => {
		const timer = window.setInterval(() => setClock(Date.now()), 5_000);
		return () => window.clearInterval(timer);
	}, []);

	useEffect(() => {
		const previousPath = safeSessionStorage.getItem("fromMainPage");
		if (previousPath) {
			setHasHistory(true);
		}

		return () => {
			if (previousPath) {
				safeSessionStorage.removeItem("fromMainPage");
			}
		};
	}, []);

	const { lastData, connected } = useWebSocketContext();

	if (!connected && !lastData) {
		return <ServerDetailLoading />;
	}

	const linkClick = () => {
		if (hasHistory) {
			navigate(-1);
		} else {
			navigate("/");
		}
	};

	const nezhaWsData = lastData;

	if (!nezhaWsData) {
		return <ServerDetailLoading />;
	}

	const server = nezhaWsData.servers.find((s) => s.id === server_id);

	if (!server) {
		return <ServerDetailLoading />;
	}

	const {
		name,
		online,
		uptime,
		version,
		arch,
		mem_total,
		country_code,
		platform,
		platform_version,
		cpu_info,
		gpu_info,
		load_1,
		load_5,
		load_15,
		net_out_transfer,
		net_in_transfer,
		last_active_time_string,
		boot_time_string,
	} = formatNezhaInfo(nezhaWsData.now, server);

	const days = Math.floor(uptime / 86400);
	const hours = Math.floor((uptime % 86400) / 3600);
	const minutes = Math.floor(uptime / 60);
	const uptimeLabel = [
		days > 0 && `${days} ${t("serverDetail.days")}`,
		hours > 0 && `${hours} ${t("serverDetail.hours")}`,
		days === 0 && hours === 0 && `${minutes} ${t("serverDetail.minutes")}`,
	]
		.filter(Boolean)
		.join(" ");
	const lastReport = Date.parse(server.last_active);
	// Match the live status window even if snapshots stop arriving.
	const reportIsRecent =
		online && Math.max(clock, nezhaWsData.now) - lastReport < 30_000;
	const platformSummary = [
		[platform, platform_version].filter(Boolean).join(" "),
		arch,
		version && `Agent\u00a0${version}`,
	]
		.filter(Boolean)
		.join(" · ");
	const cpuModels = cpu_info.map((model) => model.trim()).filter(Boolean);

	const temperatures = server.state.temperatures;
	const hasHardwareDetails =
		gpu_info.length > 0 || country_code || !!temperatures?.length;

	countries.registerLocale(enLocale);

	return (
		<div
			className={cn(
				"min-w-0",
				customBackgroundImage && "bg-background/70 px-3 py-2",
			)}
		>
			<div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 py-1">
				<button
					type="button"
					onClick={linkClick}
					className="flex min-w-0 cursor-pointer items-center gap-1 text-left text-lg leading-tight font-semibold tracking-tight server-name"
				>
					<span className="shrink-0" aria-hidden="true">
						<BackIcon />
					</span>
					<span className="wrap-anywhere">{name}</span>
				</button>
				<Badge
					className={cn("px-2 py-0 text-[10px] text-white", {
						"bg-green-800": online,
						"bg-red-600": !online,
					})}
				>
					{online ? t("serverDetail.online") : t("serverDetail.offline")}
				</Badge>
				{online && (
					<span className="text-xs text-muted-foreground">
						{t("serverDetail.uptime")} <NumericText value={uptimeLabel} />
					</span>
				)}
				{last_active_time_string && (
					<time
						dateTime={server.last_active}
						title={last_active_time_string}
						aria-label={
							reportIsRecent
								? undefined
								: `${t("serverDetail.lastActive")} ${last_active_time_string}`
						}
						className="ml-auto text-xs whitespace-nowrap tabular-nums text-muted-foreground"
					>
						{reportIsRecent
							? t("serverDetail.reportJustNow")
							: last_active_time_string}
					</time>
				)}
			</div>
			<dl className="mt-2 grid grid-cols-2 gap-y-2 pt-2 pb-2 text-xs font-normal max-sm:[&>div:nth-child(-n+4)]:border-b max-sm:[&>div:nth-child(-n+4)]:border-border max-sm:[&>div:nth-child(-n+4)]:pb-2 sm:grid-cols-3 sm:gap-x-3 sm:gap-y-2.5 sm:pt-2.5 lg:flex lg:divide-x lg:divide-border lg:[&>div]:flex-auto lg:[&>div:not(:last-child)]:pr-3">
				<div className="min-w-0 max-sm:pr-3 lg:max-w-44">
					<dt className="text-xs text-muted-foreground">
						{t("serverDetail.cpuModel")}
					</dt>
					<dd
						className="mt-0.5 truncate"
						title={cpuModels.join(", ") || undefined}
					>
						{cpuModels.map(compactCpuModel).join(", ") ||
							t("serverDetail.notReported")}
					</dd>
				</div>
				<div className={cn("min-w-0", mobileMetricDivider)}>
					<dt className="text-xs text-muted-foreground">
						{t("serverDetail.memoryTotal")}
					</dt>
					<dd className="mt-0.5 tabular-nums">
						<NumericText value={mem_total ? formatBytes(mem_total) : "—"} />
					</dd>
				</div>
				<div className="min-w-0 max-sm:pr-2">
					<dt className="text-xs text-muted-foreground">
						{t("serverDetail.load")}
					</dt>
					<dd
						className="mt-0.5 tabular-nums wrap-anywhere"
						title="1m / 5m / 15m"
					>
						<NumericText value={[load_1, load_5, load_15].join(" / ")} />
					</dd>
				</div>
				<div className={cn("min-w-0", mobileMetricDivider)}>
					<dt className="text-xs text-muted-foreground">
						{t("serverDetail.trafficTotal")}
					</dt>
					<dd className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 tabular-nums">
						{[
							{
								label: t("serverDetail.upload"),
								arrow: "↑",
								value: net_out_transfer,
							},
							{
								label: t("serverDetail.download"),
								arrow: "↓",
								value: net_in_transfer,
							},
						].map(({ label, arrow, value }) => (
							<span key={arrow} className="whitespace-nowrap">
								<span className="sr-only">{label}</span>
								<span className="mr-1 text-muted-foreground" aria-hidden="true">
									{arrow}
								</span>
								<NumericText value={formatBytes(value)} />
							</span>
						))}
					</dd>
				</div>
				<div className="min-w-0 max-[359px]:col-span-2 max-[359px]:border-b max-[359px]:border-border max-[359px]:pb-2 max-sm:pr-3">
					<dt className="text-xs text-muted-foreground">
						{t("serverDetail.system")}
					</dt>
					<dd className="mt-0.5 wrap-anywhere">{platformSummary || "—"}</dd>
				</div>
				<div
					className={cn(
						"min-w-0 max-[359px]:col-span-2 max-[359px]:pl-0 max-[359px]:before:hidden",
						mobileMetricDivider,
					)}
				>
					<dt className="text-xs text-muted-foreground">
						{t("serverDetail.bootTime")}
					</dt>
					<dd className="mt-0.5 tabular-nums">{boot_time_string || "—"}</dd>
				</div>
			</dl>
			{hasHardwareDetails ? (
				<dl className="flex flex-wrap gap-x-5 gap-y-2 border-t border-border py-2 text-xs">
					{gpu_info.length > 0 && (
						<div className="min-w-0">
							<dt className="text-muted-foreground">GPU</dt>
							<dd className="mt-0.5 wrap-anywhere">{gpu_info.join(", ")}</dd>
						</div>
					)}
					{country_code && (
						<div>
							<dt className="text-muted-foreground">
								{t("serverDetail.region")}
							</dt>
							<dd className="mt-0.5">
								<TooltipProvider delayDuration={100}>
									<Tooltip>
										<TooltipTrigger
											className="inline-flex items-center gap-1"
											type="button"
										>
											{country_code.toUpperCase()}
											<ServerFlag
												className="text-[11px]"
												country_code={country_code}
											/>
										</TooltipTrigger>
										<TooltipContent>
											{countries.getName(country_code.toUpperCase(), "en")}
										</TooltipContent>
									</Tooltip>
								</TooltipProvider>
							</dd>
						</div>
					)}

					{!!temperatures?.length && (
						<div className="min-w-0">
							<dt className="text-muted-foreground">
								{t("serverDetail.temperature")}
							</dt>
							<dd className="mt-0.5 flex flex-wrap gap-x-3 tabular-nums">
								{temperatures.map((item, index) => (
									<span key={`${item.Name}-${index}`}>
										{item.Name} {item.Temperature.toFixed(2)} °C
									</span>
								))}
							</dd>
						</div>
					)}
				</dl>
			) : null}
		</div>
	);
}
