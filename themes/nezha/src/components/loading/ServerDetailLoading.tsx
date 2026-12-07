import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useRuntimeConfig } from "@/lib/runtime-config";
import { cn } from "@/lib/utils";

// Match the six summary fields in ServerDetailOverview and the HTML boot placeholder.
const METRICS = ["cpu", "memory", "load", "traffic", "system", "boot-time"];

export function ServerDetailChartLoading() {
	const { t } = useTranslation();
	const { backgroundImage } = useRuntimeConfig();
	return (
		<div
			role="status"
			aria-label={t("serviceTracker.loading")}
			aria-busy="true"
			className={cn(
				"detail-skeleton detail-chart-loading",
				backgroundImage && "detail-transparent",
			)}
		>
			<div aria-hidden="true">
				<div className="detail-period">
					<span className="detail-bar" />
				</div>
				<div className="detail-chart-grid">
					{[0, 1, 2, 3, 4, 5].map((index) => (
						<div key={index} className="detail-chart-card">
							<div className="detail-chart-title">
								<span className="detail-bar" />
								<span className="detail-bar" />
							</div>
							<div className="detail-chart-plot">
								{[0, 1, 2].map((tick) => (
									<div key={tick} className="detail-chart-tick">
										<span className="detail-bar" />
										<i />
									</div>
								))}
								<div className="detail-chart-axis">
									{[0, 1, 2].map((tick) => (
										<span key={tick} className="detail-bar" />
									))}
								</div>
								<span className="detail-chart-spinner" />
							</div>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}

export function ServerDetailLoading() {
	const navigate = useNavigate();
	const { t } = useTranslation();
	const { backgroundImage } = useRuntimeConfig();
	return (
		<div
			className={cn(
				"detail-skeleton detail-summary",
				backgroundImage && "detail-summary-background",
			)}
			aria-busy="true"
		>
			<button
				type="button"
				aria-label={t("Home")}
				onClick={() => navigate("/")}
				className="detail-name"
			>
				<svg
					aria-hidden="true"
					width="20"
					height="20"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
				>
					<path d="m14 6-6 6 6 6" />
				</svg>
				<span aria-hidden="true" className="detail-bar" />
			</button>
			<div aria-hidden="true" className="detail-metrics">
				{METRICS.map((metric) => (
					<div key={metric} className="detail-metric" data-metric={metric}>
						<span className="detail-bar" />
						<span className="detail-bar" />
					</div>
				))}
			</div>
		</div>
	);
}

export function ServerDetailPageLoading() {
	return (
		<div className="detail-skeleton detail-page pt-3 md:pt-4 server-info">
			<ServerDetailLoading />
			<div aria-hidden="true" className="detail-tabs">
				<i />
				<span className="detail-bar" />
				<i />
			</div>
			<ServerDetailChartLoading />
		</div>
	);
}
