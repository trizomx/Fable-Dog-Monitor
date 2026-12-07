import { useTranslation } from "react-i18next";
import type { HistoryStatus } from "@/hooks/use-metric-history";

export function HistoricalError({
	status,
	empty = false,
}: {
	status: HistoryStatus;
	empty?: boolean;
}) {
	const { t } = useTranslation();
	if (status === "success" && empty) {
		return (
			<p role="status" className="text-xs text-muted-foreground">
				{t("serverDetailChart.historyEmpty", "No samples in this time range")}
			</p>
		);
	}
	if (status !== "error") return null;
	return (
		<p role="status" className="text-xs text-destructive">
			{t("serverDetailChart.historyError", "Unable to load historical data")}
		</p>
	);
}
