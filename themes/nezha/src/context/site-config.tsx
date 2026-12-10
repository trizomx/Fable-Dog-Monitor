import {
	createContext,
	type ReactNode,
	useContext,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { BackendErrorState } from "@/features/servers/server-states";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/hooks/use-theme";
import {
	accessExpired,
	adminUrl,
	fetchConfig,
	type SiteConfig,
	verificationExpired,
} from "@/lib/monitor-api";
import { safeLocalStorage } from "@/lib/storage";

type Turnstile = {
	render: (
		node: HTMLElement,
		options: {
			sitekey: string;
			callback: (token: string) => void;
			"error-callback": () => void;
		},
	) => string;
	remove: (id: string) => void;
	reset: (id: string) => void;
};

type ChallengeWindow = Window & { turnstile?: Turnstile };

let challengeScript: Promise<Turnstile> | undefined;

function getTurnstile(): Promise<Turnstile> {
	const existing = (window as ChallengeWindow).turnstile;
	if (existing) return Promise.resolve(existing);
	challengeScript ??= new Promise<Turnstile>((resolve, reject) => {
		const script = document.createElement("script");
		script.src =
			"https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
		script.async = true;
		script.onload = () => {
			const turnstile = (window as ChallengeWindow).turnstile;
			if (turnstile) resolve(turnstile);
			else reject(new Error("Turnstile failed to initialize"));
		};
		script.onerror = () => reject(new Error("Could not load Turnstile"));
		document.head.append(script);
	}).catch((error) => {
		challengeScript = undefined;
		throw error;
	});
	return challengeScript;
}

const ConfigContext = createContext<SiteConfig | null>(null);

export function useSiteConfig(): SiteConfig {
	const config = useContext(ConfigContext);
	if (!config) throw new Error("Site configuration is unavailable");
	return config;
}

function Challenge({
	config,
	onVerified,
}: {
	config: SiteConfig;
	onVerified: (config: SiteConfig) => void;
}) {
	const { t } = useTranslation();
	const container = useRef<HTMLDivElement>(null);
	const [error, setError] = useState<string>();
	const [retry, setRetry] = useState(0);

	useEffect(() => {
		const abort = new AbortController();
		let widget: string | undefined;
		let turnstile: Turnstile | undefined;
		void getTurnstile()
			.then((client) => {
				if (abort.signal.aborted || !container.current) return;
				turnstile = client;
				widget = client.render(container.current, {
					sitekey: config.turnstile_site_key,
					callback: (token) => {
						void fetchConfig(abort.signal, token)
							.then((updated) => {
								if (abort.signal.aborted) return;
								if (!updated.verified)
									throw new Error("Verification was rejected");
								onVerified(updated);
							})
							.catch(() => {
								if (abort.signal.aborted) return;
								setError("cfMonitor.verifyFailed");
							});
					},
					"error-callback": () => setError("cfMonitor.verifyUnavailable"),
				});
			})
			.catch(() => {
				if (!abort.signal.aborted) setError("cfMonitor.verifyUnavailable");
			});
		return () => {
			abort.abort();
			if (widget !== undefined) turnstile?.remove(widget);
		};
	}, [config.turnstile_site_key, onVerified, retry]);

	return (
		<main className="flex min-h-lvh flex-col items-center justify-center gap-3 p-4">
			<h1 className="font-medium">{t("cfMonitor.verify")}</h1>
			<div ref={container} />
			{error && (
				<>
					<p role="alert" className="text-sm">
						{t(error)}
					</p>
					<Button
						variant="outline"
						onClick={() => {
							setError(undefined);
							setRetry(retry + 1);
						}}
					>
						{t("cfMonitor.retry")}
					</Button>
				</>
			)}
		</main>
	);
}

export function SiteConfigGate({ children }: { children: ReactNode }) {
	const [config, setConfig] = useState<SiteConfig | null>(null);
	const [error, setError] = useState<Error | null>(null);
	const { i18n } = useTranslation();
	const { setTheme } = useTheme();

	const needsChallenge = useRef(false);
	const session = useRef(0);
	const onVerified = useCallback((next: SiteConfig) => {
		needsChallenge.current = false;
		setConfig({ ...next, historySession: session.current });
	}, []);

	useEffect(() => {
		let pending: AbortController | undefined;
		let loaded = false;
		const refresh = (identityChanged = false) => {
			if (identityChanged) {
				pending?.abort();
				session.current++;
				setConfig(null);
			} else if (pending || needsChallenge.current) return;
			const abort = new AbortController();
			pending = abort;
			void fetchConfig(abort.signal)
				.then((next) => {
					if (abort.signal.aborted) return;
					loaded = true;
					needsChallenge.current = next.turnstile_enabled && !next.verified;
					setError(null);
					setConfig({ ...next, historySession: session.current });
				})
				.catch((cause: Error) => {
					if (abort.signal.aborted) return;
					if (!loaded || identityChanged) setError(cause);
					else
						setConfig(
							(current) => current && { ...current, plugins: undefined, features: { ...current.features, fable_public_notices: undefined, fable_notice_events: undefined, fable_cloudflare_usage: undefined } },
						);
				})
				.finally(() => {
					if (pending === abort) pending = undefined;
				});
		};
		const visible = () => {
			if (!document.hidden) refresh();
		};
		const revoke = (event: Event) => {
			// A 401 can also mean a public visitor asked for a private node.
			// Do not remount/refetch that same failed URL in a loop.
			pending?.abort();
			const pluginOnly = (event as CustomEvent).detail === "plugin";
			setConfig(
				(current) =>
					current &&
					(pluginOnly
						? { ...current, plugins: undefined }
						: { ...current, authorization: false, features: { ...current.features, fable_public_notices: undefined, fable_notice_events: undefined, fable_cloudflare_usage: undefined } }),
			);
		};
		const storage = (e: StorageEvent) => {
			if (e.key === null || e.key === "jwt_token") refresh(true);
		};
		const expire = () => {
			pending?.abort();
			needsChallenge.current = true;
			setConfig((current) => current && { ...current, verified: false, features: { ...current.features, fable_public_notices: undefined, fable_notice_events: undefined, fable_cloudflare_usage: undefined } });
		};
		// The admin can toggle the plugin in another tab (or on another device).
		const timer = window.setInterval(visible, 60_000);
		window.addEventListener("focus", visible);
		document.addEventListener("visibilitychange", visible);
		window.addEventListener("storage", storage);
		window.addEventListener(accessExpired, revoke);
		window.addEventListener(verificationExpired, expire);
		refresh();
		return () => {
			pending?.abort();
			window.clearInterval(timer);
			window.removeEventListener("focus", visible);
			document.removeEventListener("visibilitychange", visible);
			window.removeEventListener("storage", storage);
			window.removeEventListener(accessExpired, revoke);
			window.removeEventListener(verificationExpired, expire);
		};
	}, []);

	const language = config?.default_language;
	const preferredTheme = config?.preferred_theme;
	useEffect(() => {
		if (!language || safeLocalStorage.getItem("language")) return;
		const locale =
			language === "zh" ||
			(language === "auto" && navigator.language.startsWith("zh"))
				? "zh-CN"
				: "en-US";
		void i18n.changeLanguage(locale);
	}, [i18n, language]);
	useEffect(() => {
		if (preferredTheme && !safeLocalStorage.getItem("vite-ui-theme"))
			setTheme(preferredTheme === "auto" ? "system" : preferredTheme);
	}, [preferredTheme, setTheme]);

	useEffect(() => {
		if (config && !config.is_public && !config.authorization)
			window.location.replace(adminUrl);
	}, [config]);

	const canShowSite = config && (config.is_public || config.authorization);
	useLayoutEffect(() => {
		if (error || canShowSite)
			document.getElementById("boot-placeholder")?.remove();
	}, [error, canShowSite]);

	if (error) return <BackendErrorState error={error} />;
	if (!config || !canShowSite) return null;
	if (config.turnstile_enabled && !config.verified)
		return <Challenge config={config} onVerified={onVerified} />;

	return (
		<ConfigContext.Provider value={config}>{children}</ConfigContext.Provider>
	);
}
