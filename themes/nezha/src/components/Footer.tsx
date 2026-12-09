import type React from "react";
import { useTranslation } from "react-i18next";
import { useSiteConfig } from "@/context/site-config";

const footerBadgeClass =
	"inline-flex h-4 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground opacity-100";
const themeBuildNumber = import.meta.env.VITE_THEME_BUILD_NUMBER;

const Footer: React.FC = () => {
	const { t } = useTranslation();
	const isMac = /macintosh|mac os x/i.test(navigator.userAgent);

	const { version } = useSiteConfig();

	return (
		<footer className="mx-auto w-full max-w-5xl px-4 lg:px-0 pb-4 server-footer">
			<section className="flex flex-col">
				<section className="mt-1 flex items-center sm:flex-row flex-col justify-between gap-2 text-[13px] font-light tracking-tight text-neutral-600/50 dark:text-neutral-300/50 server-footer-name">
					<div className="flex items-center gap-1">
						&copy;2020-{new Date().getFullYear()}{" "}
						<a
							href={"https://github.com/naiba/nezha"}
							target="_blank"
							rel="noopener"
						>
							Nezha
						</a>
						<a href="https://github.com/huilang-me/CF-Server-Monitor" title={version}>Powered by CF-Server-Monitor</a>
					</div>
					<div className="server-footer-theme flex flex-col items-center sm:items-end">
						<p className="mt-1 mx-1 flex items-center gap-1">
							{themeBuildNumber && (
								<span className={footerBadgeClass} data-theme-build>#{themeBuildNumber}</span>
							)}
							<kbd className={`pointer-events-none ${footerBadgeClass}`}>
								{isMac ? <span className="text-xs">⌘</span> : "Ctrl "}K
							</kbd>
						</p>
						<section>
							{t("footer.themeBy")}
							<a
								href={"https://github.com/hamster1963/nezha-dash"}
								target="_blank"
								rel="noopener"
							>
								nezha-dash
							</a>
							{import.meta.env.VITE_GIT_HASH && (
								<a
									href={`https://github.com/hamster1963/nezha-dash-v1/commit/${import.meta.env.VITE_GIT_HASH}`}
									className="ml-1"
								>
									({import.meta.env.VITE_GIT_HASH})
								</a>
							)}
						</section>
					</div>
				</section>
			</section>
		</footer>
	);
};

export default Footer;
