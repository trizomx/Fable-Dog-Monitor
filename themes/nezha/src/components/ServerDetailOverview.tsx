import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { BackIcon } from "@/components/Icon";
import { ServerDetailLoading } from "@/components/loading/ServerDetailLoading";
import ServerFlag from "@/components/ServerFlag";
import { Badge } from "@/components/ui/badge";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { useWebSocketContext } from "@/hooks/use-websocket-context";
import { formatExpiryInstant } from "@/lib/expiry";
import { formatBytes } from "@/lib/format";
import { operatingSystemDetailLabel } from "@/lib/operating-system";
import { useRuntimeConfig } from "@/lib/runtime-config";
import { safeSessionStorage } from "@/lib/storage";
import { cn, formatNezhaInfo } from "@/lib/utils";
import NumericText from "./NumericText";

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

function SystemValue({ label, value }: { label: string; value: string }) {
	const row = useRef<HTMLElement>(null);
	const [truncated, setTruncated] = useState(false);

	useEffect(() => {
		const element = row.current;
		if (!element) return;
		const measure = () => {
			const text = element.firstElementChild;
			setTruncated(!!text && text.scrollWidth > text.clientWidth);
		};
		measure();
		const observer =
			typeof ResizeObserver === "undefined"
				? null
				: new ResizeObserver(measure);
		observer?.observe(element);
		let active = true;
		void document.fonts?.ready.then(() => {
			if (active) measure();
		});
		return () => {
			active = false;
			observer?.disconnect();
		};
	}, [value]);

	return (
		<dd ref={row} className="mt-0.5">
			{truncated ? (
				<Popover>
					<PopoverTrigger asChild>
						<button
							type="button"
							className="block max-w-full cursor-pointer truncate text-left focus-visible:outline-2 focus-visible:outline-ring"
							title={value}
						>
							{value}
						</button>
					</PopoverTrigger>
					<PopoverContent
						align="start"
						aria-label={label}
						className="w-max max-w-[calc(100vw-2rem)] p-2 text-xs font-normal wrap-anywhere"
					>
						{value}
					</PopoverContent>
				</Popover>
			) : (
				<span className="block truncate" title={value}>
					{value}
				</span>
			)}
		</dd>
	);
}

export default function ServerDetailOverview({
	server_id,
}: {
	server_id: string;
}) {
	const { t, i18n } = useTranslation();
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
	const systemName = operatingSystemDetailLabel(platform, platform_version);
	const systemLabel = t("serverDetail.system");
	const agentVersion = version?.trim();
	const systemValue = [
		systemName,
		arch.trim(),
		agentVersion && `Agent\u00a0${agentVersion}`,
	]
		.filter(Boolean)
		.join(" · ");
	const cpuModels = cpu_info.map((model) => model.trim()).filter(Boolean);

	const expiryAt = server.billing?.expiresAt;
	const expiry = formatExpiryInstant(
		expiryAt,
		server.billing?.expiryTimeZone,
		i18n.resolvedLanguage || "en",
	);
	const temperatures = server.state.temperatures;
	const hasHardwareDetails = gpu_info.length > 0 || !!temperatures?.length;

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
					<ServerFlag country_code={country_code} className="shrink-0" />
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
					<dt className="text-xs text-muted-foreground">{systemLabel}</dt>
					<SystemValue
						label={systemLabel}
						value={systemValue || t("serverDetail.notReported")}
					/>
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
			{hasHardwareDetails || expiry ? (
				<dl className="flex flex-wrap gap-x-5 gap-y-2 border-t border-border py-2 text-xs">
					{expiry && expiryAt !== undefined && (
					<div className="min-w-0">
						<dt className="text-muted-foreground">{t("publicNotice.detailExpiryDate")}</dt>
						<dd className="mt-0.5 tabular-nums wrap-anywhere">
							<time dateTime={new Date(expiryAt).toISOString()}>{expiry}</time>
						</dd>
					</div>
				)}
				{gpu_info.length > 0 && (
						<div className="min-w-0">
							<dt className="text-muted-foreground">GPU</dt>
							<dd className="mt-0.5 wrap-anywhere">{gpu_info.join(", ")}</dd>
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
