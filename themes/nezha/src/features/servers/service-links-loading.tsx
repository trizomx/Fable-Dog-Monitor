import { useTranslation } from "react-i18next";

export function ServiceLinksLoading() {
	const { t } = useTranslation();
	return (
		<div className="mt-4 grid place-items-center py-4" role="status" aria-label={t("serviceLinks.loading")}>
			<span className="size-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" aria-hidden="true" />
		</div>
	);
}
