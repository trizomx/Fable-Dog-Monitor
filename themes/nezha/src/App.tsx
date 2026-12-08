import type React from "react";
import { useTranslation } from "react-i18next";
import { Route, Routes, useLocation } from "react-router-dom";

import { DashCommand } from "./components/DashCommand";
import ErrorBoundary from "./components/ErrorBoundary";
import Footer from "./components/Footer";
import Header from "./components/Header";
import LocalErrorBoundary from "./components/LocalErrorBoundary";
import { ServerDetailPageLoading } from "./components/loading/ServerDetailLoading";
import RetryableLazy from "./components/RetryableLazy";
import { useBackground } from "./hooks/use-background";
import { useRuntimeConfig } from "./lib/runtime-config";
import {
	getPreloadedServerDetail,
	loadServerDetail,
} from "./lib/server-detail-preload";
import { cn } from "./lib/utils";
import { BackendErrorState } from "./features/servers/server-states";
import ErrorPage from "./pages/ErrorPage";
import Server from "./pages/Server";

import { useWebSocketContext } from "./hooks/use-websocket-context";
import { Button } from "./components/ui/button";

const loadNotFound = () => import("./pages/NotFound");
function ServerDetail({
	configurationLoading,
}: {
	configurationLoading: boolean;
}) {
	const { t } = useTranslation();
	if (configurationLoading) return <ServerDetailPageLoading />;
	// 已完成预加载时直接渲染，避免 lazy 首次读取已兑现 Promise 仍短暂挂起。
	return (
		<RetryableLazy
			load={loadServerDetail}
			getPreloaded={getPreloadedServerDetail}
			componentProps={{}}
			fallback={<ServerDetailPageLoading />}
			title={t("error.detailPageFailed")}
		/>
	);
}

const MainApp: React.FC = () => {
	const { pathname } = useLocation();
	const { t } = useTranslation();
	const { paused, reconnect, reconnecting, lastData, loadError } =
		useWebSocketContext();
	const { mobileBackgroundImage: customMobileBackgroundImage } =
		useRuntimeConfig();
	const { backgroundImage: customBackgroundImage } = useBackground();

	return (
		<ErrorBoundary>
			{/* 固定定位的背景层 */}
			{customBackgroundImage && (
				<div
					className={cn(
						"fixed inset-0 z-0 bg-cover min-h-lvh bg-no-repeat bg-center dark:brightness-75",
						{
							"hidden sm:block": customMobileBackgroundImage,
						},
					)}
					style={{ backgroundImage: `url(${customBackgroundImage})` }}
				/>
			)}
			{customMobileBackgroundImage && (
				<div
					className={cn(
						"fixed inset-0 z-0 bg-cover min-h-lvh bg-no-repeat bg-center sm:hidden dark:brightness-75",
					)}
					style={{ backgroundImage: `url(${customMobileBackgroundImage})` }}
				/>
			)}
			<div className="app-shell flex w-full flex-col">
				<main
					className={cn(
						"flex z-20 min-h-0 flex-1 flex-col px-4 pt-4 pb-3 md:px-8 md:pt-7 md:pb-5",
						pathname === "/" ? "gap-6" : "gap-3",
					)}
				>
					<Header />
					{reconnecting && lastData && (
						<p className="mx-auto text-xs text-muted-foreground" role="status">
							{t("cfMonitor.reconnecting")}
						</p>
					)}
					{paused && (
						<div
							className="mx-auto flex items-center gap-3 text-sm"
							role="status"
						>
							<span>{t("cfMonitor.paused")}</span>
							<Button variant="outline" onClick={reconnect}>
								{t("cfMonitor.resume")}
							</Button>
						</div>
					)}
					<DashCommand />
					<LocalErrorBoundary resetKey={pathname} allowReload>
						<Routes>
							<Route path="/" element={<Server />} />
							<Route
								path="/server/:id"
								element={
									loadError ? (
										<BackendErrorState error={loadError} />
									) : (
										<ServerDetail configurationLoading={false} />
									)
								}
							/>
							<Route path="/error" element={<ErrorPage />} />
							<Route
								path="*"
								element={
									<RetryableLazy
										load={loadNotFound}
										componentProps={{}}
										fallback={null}
									/>
								}
							/>
						</Routes>
					</LocalErrorBoundary>
					<Footer />
				</main>
			</div>
		</ErrorBoundary>
	);
};

export default MainApp;
