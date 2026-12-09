import { useEffect, useState } from "react";
import type { VisitorFeed } from "@/context/websocket-context";
import { fetchOnlineVisitors } from "@/lib/monitor-api";

const refreshInterval = 60_000;
const requestTimeout = 10_000;

/** Use HTTP only after the first socket outcome is known, or with old Workers. */
export function useOnlineVisitors(feed: VisitorFeed, enabled = true) {
	const [onlineVisitors, setOnlineVisitors] = useState<number | null>(null);
	const [fallbackFinished, setFallbackFinished] = useState(false);
	const useFallback = enabled && feed === "fallback";

	useEffect(() => {
		if (typeof feed === "number" || feed === null) setOnlineVisitors(feed);
	}, [feed]);

	useEffect(() => {
		if (!useFallback) {
			setFallbackFinished(false);
			return;
		}
		let active = true;
		let pending: AbortController | undefined;
		let timer: number | undefined;
		const canRun = () =>
			active && !document.hidden && navigator.onLine !== false;

		const stop = () => {
			window.clearTimeout(timer);
			timer = undefined;
			const request = pending;
			pending = undefined;
			request?.abort();
		};

		async function refresh() {
			if (!canRun() || pending) return;
			window.clearTimeout(timer);
			timer = undefined;
			const request = new AbortController();
			pending = request;
			const timeout = window.setTimeout(() => request.abort(), requestTimeout);
			try {
				const count = await fetchOnlineVisitors(request.signal);
				if (pending === request && canRun()) {
					setOnlineVisitors(request.signal.aborted ? null : count);
					setFallbackFinished(true);
				}
			} catch {
				if (pending === request && canRun()) {
					setOnlineVisitors(null);
					setFallbackFinished(true);
				}
			} finally {
				window.clearTimeout(timeout);
				if (pending === request) {
					pending = undefined;
					if (canRun()) timer = window.setTimeout(refresh, refreshInterval);
				}
			}
		}

		const onVisibilityChange = () => {
			if (document.hidden) stop();
			else void refresh();
		};
		const onOnline = () => void refresh();
		const onOffline = () => {
			stop();
			setOnlineVisitors(null);
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		window.addEventListener("online", onOnline);
		window.addEventListener("offline", onOffline);
		void refresh();

		return () => {
			active = false;
			stop();
			document.removeEventListener("visibilitychange", onVisibilityChange);
			window.removeEventListener("online", onOnline);
			window.removeEventListener("offline", onOffline);
		};
	}, [useFallback]);

	const count =
		!enabled || feed === null
			? null
			: typeof feed === "number"
				? feed
				: onlineVisitors;
	return {
		count,
		waiting:
			enabled &&
			count === null &&
			(feed === "waiting" || (useFallback && !fallbackFinished)),
	};
}
