"use client";

import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
	Area,
	CartesianGrid,
	ComposedChart,
	Line,
	XAxis,
	YAxis,
} from "recharts";
import ChartSkeleton from "@/components/loading/ChartSkeleton";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import {
	type ChartConfig,
	ChartContainer,
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
	ChartTooltipContent,
} from "@/components/ui/chart";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import {
	buildMonitorSeries,
	type MonitorChartPoint,
} from "@/features/network-monitor/monitor-series";
import {
	appendTaskLatency,
	isPacketLoss,
	singleChartPacketLoss,
} from "@/features/network-monitor/task-latency";
import { useActiveIndicator } from "@/hooks/use-active-indicator";
import { historyAccess } from "@/lib/history-access";
import {
	historyQuery,
	taskLatencyQuery,
	monitorOrigin,
	type SiteConfig,
	type MonitorRow,
} from "@/lib/monitor-api";
import { useSiteConfig } from "@/context/site-config";
import { numeric } from "@/lib/monitor-metrics";
import { useWebSocketContext } from "@/hooks/use-websocket-context";
import type { MetricPeriod as MonitorPeriod } from "@/types/nezha-api";
import { useRuntimeConfig } from "@/lib/runtime-config";
import { cn, formatTime } from "@/lib/utils";
import type { NezhaMonitor, ServerMonitorChart } from "@/types/nezha-api";
import NetworkChartLoading from "./NetworkChartLoading";
import { Label } from "./ui/label";
import { Switch } from "./ui/switch";

const MIN_PERIOD_LOADING_MS = 500;
const PROBE_NAMES = [
	["ct", "custom_ct_name", "CT"],
	["cu", "custom_cu_name", "CU"],
	["cm", "custom_cm_name", "CM"],
	["bd", "custom_bd_name", "BGP"],
	["node_1", "node_1_name", "Node 1"],
	["node_2", "node_2_name", "Node 2"],
	["node_3", "node_3_name", "Node 3"],
	["node_4", "node_4_name", "Node 4"],
] as const;

function SingleLatencyTooltip({
	point,
	estimated,
}: {
	point: MonitorChartPoint | undefined;
	estimated: boolean;
}) {
	const { t } = useTranslation();
	if (!point) return null;
	const delay = point.sample_delay;
	const loss = point.sample_packet_loss;
	return (
		<div className="grid min-w-32 items-start gap-1.5 overflow-hidden rounded-sm border border-border/50 bg-stone-100 text-xs dark:bg-stone-900">
			<div className="mx-auto -mb-1 px-2.5 pt-1 font-medium">
				{formatTime(point.created_at)}
			</div>
			<div className="grid gap-1.5 border-t bg-white px-2.5 py-1.5 dark:bg-black">
				<div className="flex items-center justify-between leading-none">
					<span className="text-muted-foreground">{t("monitor.avgDelay")}</span>
					<span className="ml-2 font-medium text-foreground tabular-nums">
						{delay === null
							? t("cfMonitor.timeout")
							: typeof delay === "number"
								? delay.toFixed(2) + "ms"
								: "—"}
					</span>
				</div>
				<div className="flex items-center justify-between leading-none">
					<span className="text-muted-foreground">
						{t("monitor.packetLoss", "Packet Loss")}
						{estimated && " (" + t("monitor.packetLossEstimated", "estimated") + ")"}
					</span>
					<span className="ml-2 font-medium text-foreground tabular-nums">
						{isPacketLoss(loss) ? loss.toFixed(2) + "%" : "—"}
					</span>
				</div>
			</div>
		</div>
	);
}

function toMonitors(
	rows: MonitorRow[],
	config: SiteConfig,
	id: string,
	name: string,
): NezhaMonitor[] {
	return PROBE_NAMES.flatMap(([key, configKey, label], index) => {
		const monitor: NezhaMonitor = {
			monitor_id: index + 1,
			monitor_name: config[configKey] || label,
			server_id: id,
			server_name: name,
			created_at: [],
			avg_delay: [],
			packet_loss: [],
		};
		for (const row of rows) {
			const ping = row[`ping_${key}`];
			const loss = row[`loss_${key}`];
			const delay = numeric(ping);
			const lossRate = numeric(loss);
			if (
				ping !== null &&
				loss !== null &&
				delay === undefined &&
				lossRate === undefined
			)
				continue;
			const timestamp = numeric(row.timestamp);
			if (timestamp === undefined) continue;
			monitor.created_at.push(timestamp);
			monitor.avg_delay.push(ping === null ? null : delay);
			monitor.packet_loss?.push(loss === null ? null : lossRate);
		}
		return monitor.created_at.length ? [monitor] : [];
	});
}

export function NetworkChart({
	server_id,
	show,
}: {
	server_id: string;
	show: boolean;
}) {
	const { t } = useTranslation();
	const config = useSiteConfig();
	const access = historyAccess(config);
	const [requested, setPeriod] = React.useState<MonitorPeriod>("1d");
	const period = access.canQuery(requested) ? requested : "1d";
	React.useEffect(() => {
		if (requested !== period) setPeriod(period);
	}, [requested, period]);
	const { lastData } = useWebSocketContext();
	const name =
		lastData?.servers.find((node) => node.id === server_id)?.name ?? "";
	const {
		data: rows,
		isPending,
		isError,
		isFetching,
		isPlaceholderData,
		refetch,
	} = useQuery({
		...historyQuery(server_id, period, access.scope),
		enabled: show,
		// A range transition may keep the current node’s graph, never an old identity or Worker.
		placeholderData: (previous, query) =>
			query?.queryKey[1] === monitorOrigin &&
			query.queryKey[2] === access.scope &&
			query.queryKey[3] === server_id
				? previous
				: undefined,
	});
	const taskHistory = useQuery({
		...taskLatencyQuery(server_id, period, access.scope),
		enabled: show && config.features?.monitor_latency === true,
	});
	const monitors = useMemo(
		() =>
			appendTaskLatency(
				toMonitors(rows ?? [], config, server_id, name),
				config.features?.monitor_latency === true
					? taskHistory.data
					: undefined,
				server_id,
				name,
			),
		[rows, config, name, server_id, taskHistory.data],
	);
	const { chartData, formattedData, chartDataKey } = useMemo(
		() => buildMonitorSeries(monitors),
		[monitors],
	);
	const chartConfig = useMemo(
		() =>
			({
				avg_delay: { label: t("monitor.avgDelay") },
				...chartDataKey.reduce((config, key) => {
					config[key] = { label: key };
					return config;
				}, {} as ChartConfig),
			}) satisfies ChartConfig,
		[chartDataKey, t],
	);
	const hasError = isError;
	const hasCachedData = !!rows;
	const retryButton = (
		<button
			type="button"
			disabled={isFetching}
			onClick={() => void refetch()}
			className="rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
		>
			{t("monitor.retry")}
		</button>
	);

	if (
		monitors.length === 0 &&
		(isPending ||
			(config.features?.monitor_latency === true && taskHistory.isLoading))
	)
		return <NetworkChartLoading />;

	if (hasError && !hasCachedData && monitors.length === 0) {
		return (
			<div
				role="alert"
				className="flex min-h-62.5 flex-col items-center justify-center gap-3 text-sm"
			>
				<p className="text-destructive">{t("monitor.loadError")}</p>
				{retryButton}
			</div>
		);
	}

	return (
		<div className="space-y-4">
			{hasError && (
				<div
					role="status"
					className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs"
				>
					<p>{t("monitor.staleData")}</p>
					{retryButton}
				</div>
			)}
			{monitors.length === 0 ? (
				<div
					role="status"
					className="flex min-h-62.5 items-center justify-center text-sm text-muted-foreground"
				>
					{t("monitor.noData")}
				</div>
			) : (
				<NetworkChartClient
					chartDataKey={chartDataKey}
					chartConfig={chartConfig}
					chartData={chartData}
					serverName={monitors[0].server_name}
					formattedData={formattedData}
					isPeriodLoading={isPlaceholderData}
					period={period}
					onPeriodChange={setPeriod}
					isLogin={access.authenticated}
					showMonth={access.month}
				/>
			)}
		</div>
	);
}

export const NetworkChartClient = React.memo(function NetworkChart({
	chartDataKey,
	chartConfig,
	chartData,
	serverName,
	formattedData,
	isPeriodLoading,
	period,
	onPeriodChange,
	isLogin,
	showMonth,
}: {
	chartDataKey: string[];
	chartConfig: ChartConfig;
	chartData: ServerMonitorChart;
	serverName: string;
	formattedData: MonitorChartPoint[];
	isPeriodLoading: boolean;
	period: MonitorPeriod;
	onPeriodChange: (period: MonitorPeriod) => void;
	isLogin: boolean;
	showMonth: boolean;
}) {
	const { t } = useTranslation();
	const [showPeriodLoading, setShowPeriodLoading] = React.useState(false);
	const loadingStartedAtRef = React.useRef<number | null>(null);

	const TIME_RANGE_OPTIONS = useMemo<{ value: MonitorPeriod; label: string }[]>(
		() => [
			{ value: "1d", label: t("monitor.period1d") },
			{ value: "7d", label: t("monitor.period7d") },
			...(showMonth
				? [{ value: "30d" as const, label: t("monitor.period30d") }]
				: []),
		],
		[showMonth, t],
	);
	const timeRangeValues = useMemo(
		() => TIME_RANGE_OPTIONS.map((option) => option.value),
		[TIME_RANGE_OPTIONS],
	);
	const { containerRef, enableIndicatorAnimation, indicator, setItemRef } =
		useActiveIndicator(timeRangeValues, period);

	React.useEffect(() => {
		let timeoutId: number | undefined;

		if (isPeriodLoading) {
			loadingStartedAtRef.current = Date.now();
			setShowPeriodLoading(true);
			return;
		}

		const loadingStartedAt = loadingStartedAtRef.current;
		if (loadingStartedAt === null) {
			setShowPeriodLoading(false);
			return;
		}

		const elapsed = Date.now() - loadingStartedAt;
		const remaining = Math.max(0, MIN_PERIOD_LOADING_MS - elapsed);

		timeoutId = window.setTimeout(() => {
			setShowPeriodLoading(false);
			loadingStartedAtRef.current = null;
		}, remaining);

		return () => {
			if (timeoutId !== undefined) {
				window.clearTimeout(timeoutId);
			}
		};
	}, [isPeriodLoading]);

	const { backgroundImage: customBackgroundImage, forcePeakCutEnabled } =
		useRuntimeConfig();

	// Change from string to string array for multi-selection
	const [selectedCharts, setActiveCharts] = React.useState<string[]>([]);
	const activeCharts = useMemo(
		() =>
			selectedCharts.filter(
				(key) => chartDataKey.includes(key) && chartData[key],
			),
		[selectedCharts, chartDataKey, chartData],
	);
	const singleWithLoss =
		activeCharts.length === 1 &&
		chartData[activeCharts[0]].some(
			(point) => typeof point.packet_loss === "number",
		);
	const [isPeakEnabled, setIsPeakEnabled] = React.useState(forcePeakCutEnabled);

	// Function to clear all selected charts
	const clearAllSelections = useCallback(() => {
		setActiveCharts([]);
	}, []);

	// Updated to handle multiple selections
	const handleButtonClick = useCallback((chart: string) => {
		setActiveCharts((prev) => {
			// If chart is already selected, remove it
			if (prev.includes(chart)) {
				return prev.filter((c) => c !== chart);
			}
			// Otherwise, add it to selected charts
			return [...prev, chart];
		});
	}, []);

	const getColorByIndex = useCallback(
		(chart: string) => {
			const index = chartDataKey.indexOf(chart);
			return `hsl(var(--chart-${(index % 10) + 1}))`;
		},
		[chartDataKey],
	);

	const chartStats = useMemo(() => {
		const stats: {
			[key: string]: { minDelay: number | null; maxDelay: number | null };
		} = {};

		for (const key of chartDataKey) {
			const delays = (chartData[key] ?? [])
				.map((sample) => sample.avg_delay)
				.filter((delay): delay is number => delay != null);
			stats[key] = {
				minDelay: delays.length ? Math.min(...delays) : null,
				maxDelay: delays.length ? Math.max(...delays) : null,
			};
		}

		return stats;
	}, [chartDataKey, chartData]);

	const chartButtons = useMemo(
		() =>
			chartDataKey.map((key) => {
				const monitorData = chartData[key] ?? [];
				const lastDelay = monitorData[monitorData.length - 1]?.avg_delay;
				const stats = chartStats[key];

				// Calculate average packet loss if available
				const packetLossData = monitorData.reduce<number[]>((acc, item) => {
					if (item.packet_loss != null) {
						acc.push(item.packet_loss);
					}
					return acc;
				}, []);
				const avgPacketLoss =
					packetLossData.length > 0
						? packetLossData.reduce((sum, loss) => sum + loss, 0) /
							packetLossData.length
						: null;

				return (
					<button
						key={key}
						data-active={activeCharts.includes(key)}
						className={`relative z-30 flex cursor-pointer grow basis-0 flex-col justify-center gap-1 border-b border-neutral-200 dark:border-neutral-800 px-6 py-4 text-left data-[active=true]:bg-muted/50 sm:border-l sm:border-t-0 sm:px-6`}
						onClick={() => handleButtonClick(key)}
					>
						<span className="whitespace-nowrap text-xs text-muted-foreground">
							{key}
						</span>
						<div className="flex flex-col gap-0.5">
							<span className="text-md font-semibold leading-none sm:text-xl">
								{lastDelay === null
									? t("cfMonitor.timeout")
									: lastDelay === undefined
										? "—"
										: `${lastDelay.toFixed(2)}ms`}
							</span>
							<div className="flex items-center gap-2 text-[12px]">
								<span className="text-green-600 dark:text-green-400">
									↓{stats.minDelay?.toFixed(0) ?? "—"}
								</span>
								<span className="text-red-600 dark:text-red-500">
									↑{stats.maxDelay?.toFixed(0) ?? "—"}
								</span>
								{avgPacketLoss !== null && (
									<span className="text-muted-foreground flex items-center gap-1">
										{avgPacketLoss.toFixed(2)}%
									</span>
								)}
							</div>
						</div>
					</button>
				);
			}),
		[chartDataKey, activeCharts, chartData, chartStats, handleButtonClick, t],
	);

	const chartElements = useMemo(() => {
		const elements = [];

		// If exactly one chart is selected, show delay line and packet loss area
		if (activeCharts.length === 1) {
			const chart = activeCharts[0];
			if (singleWithLoss)
				elements.push(
					<Area
						key="packet-loss-area"
						isAnimationActive={false}
						dataKey="packet_loss"
						stroke="none"
						fill="hsl(45, 100%, 60%)"
						fillOpacity={0.3}
						yAxisId="packet-loss"
					/>,
				);
			elements.push(
				<Line
					key="delay-line"
					isAnimationActive={false}
					strokeWidth={1}
					type="linear"
					dot={false}
					dataKey="avg_delay"
					stroke={getColorByIndex(chart)}
					yAxisId="delay"
					connectNulls={false}
				/>,
			);
		} else if (activeCharts.length > 1) {
			// Multiple charts selected - show only delay lines for selected monitors
			elements.push(
				...activeCharts.map((chart) => (
					<Line
						key={chart}
						isAnimationActive={false}
						strokeWidth={1}
						type="linear"
						dot={false}
						dataKey={chart}
						stroke={getColorByIndex(chart)}
						name={chart}
						connectNulls={false}
						yAxisId="delay"
					/>
				)),
			);
		} else {
			// No selection - show all charts (default view)
			elements.push(
				...chartDataKey.map((key) => (
					<Line
						key={key}
						isAnimationActive={false}
						strokeWidth={1}
						type="linear"
						dot={false}
						dataKey={key}
						stroke={getColorByIndex(key)}
						connectNulls={false}
						yAxisId="delay"
					/>
				)),
			);
		}

		return elements;
	}, [activeCharts, chartDataKey, getColorByIndex, singleWithLoss]);

	const singleSeries = activeCharts.length === 1 ? chartData[activeCharts[0]] : undefined;
	const singleLoss = useMemo(
		() => (singleSeries ? singleChartPacketLoss(singleSeries) : undefined),
		[singleSeries],
	);

	const processedData = useMemo(() => {
		// Special handling for single chart selection
		let baseData = formattedData;
		if (singleSeries) {
			baseData = singleSeries.map((item, index) => ({
				created_at: item.created_at,
				avg_delay: item.avg_delay,
				packet_loss: item.packet_loss,
				sample_delay: item.avg_delay,
				sample_packet_loss: singleLoss?.loss[index],
			}));
		}

		if (!isPeakEnabled) {
			return baseData;
		}

		// For peak cutting, use the base data
		const data = baseData;

		const windowSize = 11; // 增加窗口大小以获取更好的统计效果
		const alpha = 0.3; // EWMA平滑因子

		// 辅助函数：计算中位数
		const getMedian = (arr: number[]) => {
			const sorted = [...arr].sort((a, b) => a - b);
			const mid = Math.floor(sorted.length / 2);
			return sorted.length % 2
				? sorted[mid]
				: (sorted[mid - 1] + sorted[mid]) / 2;
		};

		// 辅助函数：异常值处理
		const processValues = (values: number[]) => {
			if (values.length === 0) return null;

			const median = getMedian(values);
			const deviations = values.map((v) => Math.abs(v - median));
			const medianDeviation = getMedian(deviations) * 1.4826; // MAD估计器

			// 使用中位数绝对偏差(MAD)进行异常值检测
			const validValues = values.filter(
				(v) =>
					Math.abs(v - median) <= 3 * medianDeviation && // 更严格的异常值判定
					v <= median * 3, // 限制最大值不超过中位数的3倍
			);

			if (validValues.length === 0) return median; // 如果没有有效值，返回中位数

			// 计算EWMA
			let ewma = validValues[0];
			for (let i = 1; i < validValues.length; i++) {
				ewma = alpha * validValues[i] + (1 - alpha) * ewma;
			}

			return ewma;
		};

		// 初始化EWMA历史值
		const ewmaHistory: { [key: string]: number } = {};

		return data.map((point, index) => {
			if (index < windowSize - 1) return point;

			const window = data.slice(index - windowSize + 1, index + 1);
			const smoothed = { ...point } as MonitorChartPoint;

			// Special handling for single chart selection
			if (activeCharts.length === 1) {
				// Process avg_delay for single chart
				const values = window
					.map((w) => w.avg_delay)
					.filter((value): value is number => value != null);

				if (values.length > 0) {
					const processed = processValues(values);
					if (processed !== null) {
						if (ewmaHistory.avg_delay === undefined) {
							ewmaHistory.avg_delay = processed;
						} else {
							ewmaHistory.avg_delay =
								alpha * processed + (1 - alpha) * ewmaHistory.avg_delay;
						}
						smoothed.avg_delay = ewmaHistory.avg_delay;
					}
				}
			} else {
				// Process all chart keys or just the selected ones
				const keysToProcess =
					activeCharts.length > 0 ? activeCharts : chartDataKey;

				keysToProcess.forEach((key) => {
					const values = window
						.map((w) => w[key])
						.filter((value): value is number => value != null);

					if (values.length > 0) {
						const processed = processValues(values);
						if (processed !== null) {
							// Apply EWMA smoothing
							if (ewmaHistory[key] === undefined) {
								ewmaHistory[key] = processed;
							} else {
								ewmaHistory[key] =
									alpha * processed + (1 - alpha) * ewmaHistory[key];
							}
							smoothed[key] = ewmaHistory[key];
						}
					}
				});
			}

			return smoothed;
		});
	}, [isPeakEnabled, activeCharts, formattedData, chartDataKey, singleSeries, singleLoss]);

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-3 sm:-mt-5 -mt-3 flex-wrap">
				<TooltipProvider delayDuration={120}>
					<div
						ref={containerRef}
						className="relative flex items-center gap-1 rounded-full bg-muted dark:bg-muted/40 p-0.5 border border-border/60 dark:border-border"
					>
						{indicator && (
							<div
								className="active-indicator-fade-in absolute left-0 top-0 z-10 bg-white dark:bg-background rounded-full ring-1 ring-border/60 dark:ring-border/40"
								style={{
									height: indicator.height,
									transform: `translate(${indicator.x}px, ${indicator.y}px)`,
									transition: indicator.shouldAnimate
										? "transform 0.5s var(--timing), width 0.5s var(--timing), height 0.5s var(--timing)"
										: "none",
									width: indicator.width,
								}}
							/>
						)}
						{TIME_RANGE_OPTIONS.map((option, index) => {
							const isLocked = !isLogin && option.value !== "1d";
							const optionItem = (
								<div
									ref={setItemRef(index)}
									onClick={() => {
										if (!isLocked) {
											if (period !== option.value) {
												enableIndicatorAnimation();
											}
											onPeriodChange(option.value);
										}
									}}
									className={cn(
										"relative cursor-pointer rounded-full px-3 py-1.5 text-xs font-medium transition-colors duration-300",
										period === option.value
											? "text-foreground"
											: "text-muted-foreground hover:text-foreground",
										isLocked && "cursor-not-allowed opacity-40 grayscale",
									)}
								>
									<span className="relative z-20">{option.label}</span>
								</div>
							);

							if (isLocked) {
								return (
									<Tooltip key={option.value}>
										<TooltipTrigger asChild>{optionItem}</TooltipTrigger>
										<TooltipContent>
											{t("monitor.loginRequired", "Please login to view")}
										</TooltipContent>
									</Tooltip>
								);
							}

							return <div key={option.value}>{optionItem}</div>;
						})}
					</div>
				</TooltipProvider>
				<div className="flex items-center space-x-2">
					<Switch
						id="Peak"
						checked={isPeakEnabled}
						onCheckedChange={setIsPeakEnabled}
					/>
					<Label className="text-xs" htmlFor="Peak">
						{t("monitor.peakCut")}
					</Label>
				</div>
			</div>
			<Card
				className={cn({
					"bg-card/70": customBackgroundImage,
				})}
			>
				<CardHeader className="flex flex-col items-stretch space-y-0 overflow-hidden rounded-t-lg p-0 sm:flex-row">
					<div className="flex flex-none flex-col justify-center gap-1 border-b px-6 py-4">
						<CardTitle className="flex flex-none items-center gap-0.5 text-md">
							{serverName}
						</CardTitle>
						<CardDescription className="text-xs">
							{chartDataKey.length} {t("monitor.monitorCount")}
						</CardDescription>
					</div>
					<div className="flex flex-wrap w-full">{chartButtons}</div>
				</CardHeader>
				<CardContent className="pr-2 pl-0 py-4 sm:pt-6 sm:pb-6 sm:pr-6 sm:pl-2">
					<div className="relative">
						{formattedData.length === 0 && (
							<p
								role="status"
								className="px-6 pb-3 text-sm text-muted-foreground"
							>
								{t("monitor.noData")}
							</p>
						)}
						{activeCharts.length > 0 && (
							<button
								className="absolute -top-2 right-1 z-10 text-xs px-2 py-1 bg-stone-100/80 dark:bg-stone-800/80 backdrop-blur-xs rounded-[5px] text-muted-foreground hover:text-foreground transition-colors"
								onClick={clearAllSelections}
							>
								{t("monitor.clearSelections", "Clear")} ({activeCharts.length})
							</button>
						)}
						<ChartContainer
							config={chartConfig}
							className={cn(
								"aspect-auto h-62.5 w-full transition-opacity",
								showPeriodLoading && "opacity-60",
							)}
						>
							<ComposedChart
								accessibilityLayer
								data={processedData}
								margin={{ left: 12, right: 12 }}
							>
								<CartesianGrid vertical={false} />
								<XAxis
									dataKey="created_at"
									tickLine={true}
									tickSize={3}
									axisLine={false}
									tickMargin={8}
									minTickGap={80}
									ticks={processedData
										.filter((item, index, array) => {
											if (array.length < 6) {
												return index === 0 || index === array.length - 1;
											}

											// 计算数据的总时间跨度（毫秒）
											const timeSpan =
												array[array.length - 1].created_at -
												array[0].created_at;
											const hours = timeSpan / (1000 * 60 * 60);

											// 根据时间跨度调整显示间隔
											if (hours <= 12) {
												// 12小时内，每60分钟显示一个刻度
												return (
													index === 0 ||
													index === array.length - 1 ||
													new Date(item.created_at).getMinutes() % 60 === 0
												);
											}
											// 超过12小时，每2小时显示一个刻度
											const date = new Date(item.created_at);
											return (
												date.getMinutes() === 0 && date.getHours() % 2 === 0
											);
										})
										.map((item) => item.created_at)}
									tickFormatter={(value) => {
										const date = new Date(value);
										const minutes = date.getMinutes();
										return minutes === 0
											? `${date.getHours()}:00`
											: `${date.getHours()}:${minutes}`;
									}}
								/>
								<YAxis
									yAxisId="delay"
									tickLine={false}
									axisLine={false}
									tickMargin={15}
									minTickGap={20}
									tickFormatter={(value) => `${value}ms`}
								/>
								{singleWithLoss && (
									<YAxis
										yAxisId="packet-loss"
										orientation="right"
										tickLine={false}
										axisLine={false}
										tickMargin={15}
										minTickGap={20}
										tickFormatter={(value) => `${value}%`}
									/>
								)}
								<ChartTooltip
									filterNull={false}
									isAnimationActive={false}
									content={singleLoss ? ({ active, payload }) => (
										<SingleLatencyTooltip
											point={active ? payload?.[0]?.payload : undefined}
											estimated={singleLoss.estimated}
										/>
									) :
										<ChartTooltipContent
											indicator={"line"}
											labelKey="created_at"
											labelFormatter={(_, payload) => {
												return payload[0]
													? formatTime(payload[0].payload.created_at)
													: "";
											}}
											formatter={(value, name) => {
												let formattedValue: string;
												let label: string;

												if (name === "packet_loss") {
													formattedValue =
														value == null
															? "—"
															: `${Number(value).toFixed(2)}%`;
													label = t("monitor.packetLoss", "Packet Loss");
												} else if (name === "avg_delay") {
													formattedValue =
														value === null
															? t("cfMonitor.timeout")
															: `${Number(value).toFixed(2)}ms`;
													label = t("monitor.avgDelay", "Avg Delay");
												} else {
													// For monitor names (in multi-chart view) - delay data
													formattedValue =
														value === null
															? t("cfMonitor.timeout")
															: `${Number(value).toFixed(2)}ms`;
													label = name as string;
												}

												return (
													<div className="flex flex-1 items-center justify-between leading-none">
														<span className="text-muted-foreground">
															{label}
														</span>
														<span className="ml-2 font-medium text-foreground tabular-nums">
															{formattedValue}
														</span>
													</div>
												);
											}}
										/>
									}
								/>
								{activeCharts.length !== 1 && (
									<ChartLegend
										itemSorter={({ dataKey }) => {
											const index =
												typeof dataKey === "string"
													? chartDataKey.indexOf(dataKey)
													: -1;
											return index < 0 ? chartDataKey.length : index;
										}}
										content={<ChartLegendContent />}
									/>
								)}
								{chartElements}
							</ComposedChart>
						</ChartContainer>
						{showPeriodLoading && (
							<div
								role="status"
								aria-label={t("serviceTracker.loading")}
								aria-busy="true"
								className="pointer-events-none absolute inset-0 z-20 rounded-md bg-card/90"
							>
								<ChartSkeleton />
							</div>
						)}
					</div>
				</CardContent>
			</Card>
		</div>
	);
});
