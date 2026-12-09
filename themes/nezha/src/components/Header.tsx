import { ImageMinus } from "lucide-react";
import { DateTime } from "luxon";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useMatch, useNavigate } from "react-router-dom";
import { ModeToggle } from "@/components/ThemeSwitcher";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { useBackground } from "@/hooks/use-background";
import { useLoginUser } from "@/hooks/use-login-user";
import { useOnlineVisitors } from "@/hooks/use-online-visitors";
import { useWebSocketContext } from "@/hooks/use-websocket-context";
import { useSiteConfig } from "@/context/site-config";
import { adminUrl } from "@/lib/monitor-api";
import fallbackLogo from "@/assets/nezha-logo.png";
import { useRuntimeConfig } from "@/lib/runtime-config";
import { safeSessionStorage } from "@/lib/storage";
import { cn } from "@/lib/utils";

import { LanguageSwitcher } from "./LanguageSwitcher";
import SkeletonBar from "./loading/SkeletonBar";
import NumericText from "./NumericText";
import { PublicNoticeBell } from "./PublicNoticeBell";
import { SearchButton } from "./SearchButton";
import { Button } from "./ui/button";

interface TimeState {
	hh: number;
	mm: number;
	ss: number;
}

const useCurrentTime = () => {
	const [time, setTime] = useState<TimeState>({
		hh: DateTime.now().setLocale("en-US").hour,
		mm: DateTime.now().setLocale("en-US").minute,
		ss: DateTime.now().setLocale("en-US").second,
	});

	useEffect(() => {
		const intervalId = setInterval(() => {
			const now = DateTime.now().setLocale("en-US");
			setTime({
				hh: now.hour,
				mm: now.minute,
				ss: now.second,
			});
		}, 1000);

		return () => clearInterval(intervalId);
	}, []);

	return time;
};

function Header({
	configurationLoading = false,
}: {
	configurationLoading?: boolean;
}) {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const { backgroundImage, updateBackground } = useBackground();

	const { site_title } = useSiteConfig();
	const siteName = site_title || document.title;
	const { connected, reconnect, visitorFeed } = useWebSocketContext();
	const detail = !!useMatch("/server/:id");
	const { count: onlineVisitors, waiting: visitorsLoading } = useOnlineVisitors(
		visitorFeed,
		pathname === "/" || detail,
	);
	const visitorLabel = `${t("onlineVisitors")}: ${onlineVisitors ?? "—"}`;
	const brandingLoading = configurationLoading;

	const config = useRuntimeConfig();
	const customLogo =
		config.customLogo ||
		document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href ||
		fallbackLogo;
	const customDesc = config.customDesc || t("nezha");
	const customMobileBackgroundImage = config.mobileBackgroundImage;

	useEffect(() => {
		const link =
			document.querySelector("link[rel*='icon']") ||
			document.createElement("link");
		// @ts-expect-error set link.type
		link.type = "image/x-icon";
		// @ts-expect-error set link.rel
		link.rel = "shortcut icon";
		// @ts-expect-error set link.href
		link.href = customLogo;
		document.getElementsByTagName("head")[0].appendChild(link);
	}, [customLogo]);

	useEffect(() => {
		document.title = siteName || "哪吒监控 Nezha Monitoring";
	}, [siteName]);

	const handleBackgroundToggle = () => {
		if (backgroundImage) {
			// Store the current background image before removing it
			safeSessionStorage.setItem("savedBackgroundImage", backgroundImage);
			updateBackground(undefined);
		} else {
			// Restore the saved background image
			const savedImage = safeSessionStorage.getItem("savedBackgroundImage");
			if (savedImage) {
				updateBackground(savedImage);
			}
		}
	};

	const customBackgroundImage = backgroundImage;

	return (
		<div className="mx-auto w-full max-w-5xl">
			<section className="flex items-center justify-between header-top">
				<section
					onClick={() => {
						safeSessionStorage.removeItem("selectedGroup");
						navigate("/");
					}}
					aria-busy={brandingLoading}
					className="flex min-w-0 cursor-pointer items-center text-[13px] font-medium sm:text-base"
				>
					<div className="mr-1 flex shrink-0 flex-row items-center justify-start header-logo">
						{brandingLoading ? (
							<Skeleton
								aria-hidden="true"
								className="h-6 w-6 rounded-md bg-muted-foreground/10 motion-reduce:animate-none"
							/>
						) : (
							<img
								width={40}
								height={40}
								alt="apple-touch-icon"
								src={customLogo}
								className="relative m-0! border-2 border-transparent h-6 w-6 object-cover object-top p-0!"
							/>
						)}
					</div>
					{brandingLoading ? (
						<Skeleton className="h-6 w-20 rounded-[5px] bg-muted-foreground/10 motion-reduce:animate-none" />
					) : (
						<span className="truncate" title={siteName || "NEZHA"}>
							{siteName || "NEZHA"}
						</span>
					)}
					<Separator
						orientation="vertical"
						className="mx-2 hidden h-4 w-px md:block"
					/>
					{brandingLoading ? (
						<Skeleton
							aria-hidden="true"
							className="hidden h-4 w-28 bg-muted-foreground/10 motion-reduce:animate-none md:block"
						/>
					) : (
						<p className="hidden text-sm font-medium opacity-40 md:block">
							{customDesc}
						</p>
					)}
				</section>
				<section className="flex shrink-0 items-center gap-1 sm:gap-2 header-handles">
					<div className="hidden sm:flex items-center gap-2">
						<Links />
						<DashboardLink />
					</div>
					<PublicNoticeBell />
					<SearchButton />
					<LanguageSwitcher />
					<ModeToggle />
					{(customBackgroundImage ||
						safeSessionStorage.getItem("savedBackgroundImage")) && (
						<Button
							variant="outline"
							size="sm"
							onClick={handleBackgroundToggle}
							className={cn("rounded-full px-[9px] bg-white dark:bg-black", {
								"bg-white/70 dark:bg-black/70": customBackgroundImage,
								"hidden sm:block": customMobileBackgroundImage,
							})}
						>
							<ImageMinus className="w-4 h-4" />
						</Button>
					)}
					<Button
						variant="outline"
						size="sm"
						onClick={connected ? undefined : reconnect}
						aria-label={
							connected ? visitorLabel : `${visitorLabel} · ${t("retry")}`
						}
						aria-busy={visitorsLoading || undefined}
						title={visitorLabel}
						className={cn(
							"hover:bg-white dark:hover:bg-black cursor-default rounded-full flex items-center px-[9px] bg-white dark:bg-black",
							{
								"bg-white/70 dark:bg-black/70": customBackgroundImage,
							},
						)}
					>
						{visitorsLoading ? (
							<SkeletonBar className="h-4 w-4" />
						) : (
							<NumericText value={onlineVisitors ?? "—"} />
						)}
						<p className="text-muted-foreground">{t("online")}</p>
						<span
							className={cn("h-2 w-2 rounded-full", {
								"bg-muted-foreground": onlineVisitors === null,
								"bg-green-500": onlineVisitors !== null && onlineVisitors > 0,
								"bg-red-500": onlineVisitors === 0,
							})}
						></span>
					</Button>
				</section>
			</section>
			<div className="w-full flex justify-between sm:hidden mt-1">
				<DashboardLink />
				<Links />
			</div>
			{pathname === "/" && <Overview loading={brandingLoading} />}
		</div>
	);
}

type links = {
	link: string;
	name: string;
};

function parseCustomLinks(customLinks: string | undefined): links[] | null {
	if (!customLinks) return null;

	try {
		const parsedLinks = JSON.parse(customLinks);

		if (!Array.isArray(parsedLinks)) {
			return null;
		}

		return parsedLinks.filter(
			(link): link is links =>
				typeof link?.link === "string" && typeof link?.name === "string",
		);
	} catch {
		return null;
	}
}

function Links() {
	const { customLinks } = useRuntimeConfig();

	const links = parseCustomLinks(customLinks);

	if (!links) return null;

	return (
		<div className="flex items-center gap-2 w-fit">
			{links.map((link, index) => {
				return (
					<a
						key={index}
						href={link.link}
						target="_blank"
						rel="noopener noreferrer"
						className="flex items-center gap-1 text-sm font-medium opacity-50 transition-opacity hover:opacity-100"
					>
						{link.name}
					</a>
				);
			})}
		</div>
	);
}

function DashboardLink() {
	const { t } = useTranslation();
	const { isAuthenticated } = useLoginUser();

	return (
		<a
			href={adminUrl}
			className="text-nowrap text-sm font-medium opacity-50 hover:opacity-100"
		>
			{t(isAuthenticated ? "dashboard" : "login")}
		</a>
	);
}

function Overview({ loading }: { loading: boolean }) {
	const { t } = useTranslation();
	const time = useCurrentTime();
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		setMounted(true);
	}, []);

	if (loading) {
		return (
			<section
				aria-hidden="true"
				className="mt-5 flex h-[45px] flex-col justify-center gap-2 md:mt-7 header-timer"
			>
				<SkeletonBar className="h-5 w-28" />
				<SkeletonBar className="h-4 w-48" />
			</section>
		);
	}

	return (
		<section className="mt-5 flex flex-col md:mt-7 header-timer">
			<p className="text-base font-semibold">
				<span aria-hidden="true">👋 </span>
				{t("overview")}
			</p>
			<div className="flex items-center gap-1">
				<p className="text-sm font-medium opacity-50">{t("whereTheTimeIs")}</p>
				{mounted ? (
					<div className="flex items-center font-medium text-sm">
						<span className="tabular-nums">
							{String(time.hh).padStart(2, "0")}
						</span>
						<span className="mb-px font-medium text-sm opacity-50">:</span>
						<span className="tabular-nums">
							{String(time.mm).padStart(2, "0")}
						</span>
						<span className="mb-px font-medium text-sm opacity-50">:</span>
						<span className="font-medium text-sm">
							<span className="tabular-nums">
								{String(time.ss).padStart(2, "0")}
							</span>
						</span>
					</div>
				) : (
					<Skeleton className="h-[21px] w-16 animate-none rounded-[5px] bg-muted-foreground/10" />
				)}
			</div>
		</section>
	);
}
export default Header;
