import { useEffect, useRef, useState } from "react";
import { fetchOnlineVisitors } from "@/lib/monitor-api";

const refreshInterval = 60_000;
const requestTimeout = 10_000;

/** The original Nezha badge counts front-end connections, not online nodes. */
export function useOnlineVisitors(connected: boolean, enabled = true) {
	const [onlineVisitors, setOnlineVisitors] = useState<number | null>(null);
	const refreshAfterConnect = useRef<() => void>(() => {});

	useEffect(() => {
		if (!enabled) return;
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
				if (pending === request && canRun())
					setOnlineVisitors(request.signal.aborted ? null : count);
			} catch {
				if (pending === request && canRun()) setOnlineVisitors(null);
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
		refreshAfterConnect.current = () => {
			// A pre-handshake response may not include our new connection yet.
			stop();
			void refresh();
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		window.addEventListener("online", onOnline);
		window.addEventListener("offline", onOffline);
		void refresh();

		return () => {
			active = false;
			stop();
			refreshAfterConnect.current = () => {};
			document.removeEventListener("visibilitychange", onVisibilityChange);
			window.removeEventListener("online", onOnline);
			window.removeEventListener("offline", onOffline);
		};
	}, [enabled]);

	useEffect(() => {
		if (enabled && connected) refreshAfterConnect.current();
	}, [connected, enabled]);

	return enabled ? onlineVisitors : null;
}
