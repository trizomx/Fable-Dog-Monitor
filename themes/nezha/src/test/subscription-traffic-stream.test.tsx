// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { useContext } from "react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import { WebSocketContext } from "@/context/websocket-context";
import { WebSocketProvider } from "@/context/websocket-provider";
import { CaliLinkTrafficChart } from "@/features/servers/cali-link-traffic-chart";
import type { NezhaServer } from "@/types/nezha-api";
import type { LivelineProps } from "liveline";
import type { TrafficSample } from "@/lib/link-traffic-feed";
import ServiceLinkCards from "@/features/servers/service-link-cards";
import { useServiceLinks } from "@/features/servers/use-service-links";
import type { MonitorSample, MonitorUpdate } from "@/lib/monitor-api";

vi.mock("@/context/site-config", () => ({
	useSiteConfig: () => ({ authorization: false, historySession: 1, frontend_ws_timeout_minutes: 0 }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const plot = vi.hoisted(() => vi.fn());
vi.mock("liveline", () => ({
	Liveline: (props: LivelineProps) => { plot(props); return <canvas />; },
}));
const lastPlot = (): LivelineProps => plot.mock.lastCall?.[0];

const a = "10000000-0000-4000-8000-000000000001";
const b = "10000000-0000-4000-8000-000000000002";
const t = 1_800_000_000_000;
const sample = (ts: number, mbps: number): MonitorSample => ({
	ts, data: { net_in_speed: mbps * 125_000, net_out_speed: 0 },
});
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function Dashboard() {
	const { lastData } = useContext(WebSocketContext);
	const query = useServiceLinks(lastData !== null && lastData !== undefined);
	return lastData && <ServiceLinkCards servers={lastData.servers} query={query} />;
}

async function open(
	updates: MonitorUpdate[], partial = false, historyStatus = 200,
	historyResponse?: (signal?: AbortSignal | null) => Promise<Response>,
) {
	vi.useFakeTimers({ now: t });
	const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	let socket: Socket;
	class Socket {
		static OPEN = 1;
		readyState = 1;
		onmessage?: (event: { data: string }) => void;
		onopen?: () => void;
		constructor() { socket = this; }
		close() {}
		send() {}
	}
	vi.stubGlobal("WebSocket", Socket);
	vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
	const ids = updates.map(update => update.serverId);
	vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
		const url = new URL(input);
		if (url.pathname === "/api/servers") return Response.json({
			servers: ids.map(id => ({ id, name: id })),
			latestReportUpdates: updates,
		});
		if (url.pathname === "/compat/komari/api/nodes") return Response.json({
			status: "success", data: [{
				id: "p_" + "a".repeat(32), name: "subscription", kind: "subscription",
				serviceNodeIds: ids, allowPartialOnline: partial, subscription: { available: false },
			}],
		});
		if (url.pathname === "/api/history/all")
			return historyResponse ? historyResponse(init?.signal) : Response.json([], { status: historyStatus });
		throw Error(url.pathname);
	});
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const { container } = render(
		<QueryClientProvider client={client}>
			<MemoryRouter><WebSocketProvider><Dashboard /></WebSocketProvider></MemoryRouter>
		</QueryClientProvider>,
	);
	await tick(5);
	await tick(5);
	await tick(90);
	const chart = container.querySelector("canvas")!;
	expect(chart).toBeTruthy();
	return {
		chart,
		get engine() { return lastPlot(); },
		connect: () => act(() => socket.onopen?.()),
		speeds: () => client.getQueriesData<TrafficSample[]>({ queryKey: ["subscription-traffic"] })
			.flatMap(([, samples]) => samples?.map(row => row.speed * 8 / 1_000_000) ?? []),
		metrics: () => [...container.querySelectorAll(".link-metric strong")].map(item => item.textContent),
		batch: async (serverId: string, ...samples: MonitorSample[]) => {
			const data = JSON.stringify({ type: "batchUpdate", updates: [{ serverId, samples }] });
			act(() => socket.onmessage?.({ data }));
			await tick(1_001);
		},
		suspend: async (ms: number) => {
			hidden.mockReturnValue(true);
			act(() => document.dispatchEvent(new Event("visibilitychange")));
			await tick(ms);
			hidden.mockReturnValue(false);
			act(() => document.dispatchEvent(new Event("visibilitychange")));
			act(() => socket.onopen?.());
			await tick(100);
		},
	};
}

afterEach(() => {
	cleanup();
	plot.mockClear();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const boot = [{ serverId: a, samples: [sample(t - 2_000, 2), sample(t, 4)] }];

test("history-only denial does not drop an authorized live batch", async () => {
	const page = await open(boot, false, 403);
	await tick(600);
	expect(page.engine.data.map(point => point.value)).toEqual([2, 4]);
	expect(page.metrics()).toEqual(["0.00", "4.00"]);
});

test("real socket preserves intermediate peaks and does not reuse a half-report as a new sample", async () => {
	const page = await open(boot);
	await page.batch(a, sample(t + 10, 12), sample(t + 30, 999), sample(t + 50, 6));
	expect(page.speeds()).toEqual([2, 4, 12, 999, 6]);
	expect(page.metrics()).toEqual(["0.00", "6.00"]);
	await page.batch(a, { ts: Date.now(), data: { net_in_speed: 9 } });
	expect(page.speeds()).toEqual([2, 4, 12, 999, 6]);
	expect(page.metrics()).toEqual(["0.00", "6.00"]);
	await page.batch(a, sample(Date.now(), 0));
	expect(page.speeds()).toEqual([2, 4, 12, 999, 6, 0]);
	expect(page.metrics()).toEqual(["0.00", "0.00"]);
});

test.each([true, false])("asynchronous reports expire individually without rewriting the previous point (partial=%s)", async partial => {
	const page = await open([
		{ serverId: a, samples: [sample(t - 4000, 10), sample(t - 2000, 20), sample(t, 30)] },
		{ serverId: b, samples: [sample(t - 5000, 1), sample(t - 3000, 2), sample(t - 1000, 3)] },
	], partial);
	expect(page.speeds()).toEqual(partial ? [1, 11, 12, 22, 23, 33] : [11, 12, 22, 23, 33]);
	await tick(7_000);
	expect(page.metrics()).toEqual(["0.00", "33.00"]);
	expect(page.speeds().slice(-1)).toEqual([33]);
	await page.batch(a, sample(Date.now(), 50));
	expect(page.speeds().slice(-1)).toEqual([partial ? 50 : 33]);
	expect(page.metrics()).toEqual(["0.00", "33.00"]);
	await page.batch(b, sample(Date.now(), 2));
	expect(page.speeds().slice(-1)).toEqual([52]);
	expect(page.metrics()).toEqual(["0.00", "52.00"]);
});

test.each([[4_000, 200], [780_000, 200], [780_000, 503]])(
	"one initial 500ms collapse, no replay after %i ms absence and history HTTP %i", async (delay, status) => {
		const page = await open(boot, false, status);
		expect(page.engine.loading).toBe(true);
		await tick(380);
		expect(page.engine.loading).toBe(true);
		await tick(100);
		expect(page.engine.loading).toBe(false);
		await tick(1_200);
		expect(page.engine.loading).toBe(false);
		expect(page.engine.instantReveal).toBe(false);
		await page.suspend(delay);
		if (delay > 600_000) {
			expect(page.engine.data).toHaveLength(0);
			expect(page.engine.loading).toBe(true);
		}
		else expect(page.chart.closest("[hidden]")).toBeNull();
		await page.batch(a, sample(Date.now(), 6));
		if (delay > 600_000) {
			expect(page.speeds()).toEqual([6]);
			expect(page.engine.data).toHaveLength(0);
			await page.batch(a, sample(Date.now(), 7));
			expect(page.speeds()).toEqual([6, 7]);
			await tick(3_100);
			expect(page.engine.data.length).toBeGreaterThanOrEqual(2);
			expect(page.engine.instantReveal).toBe(false);
		} else {
			expect(page.engine.instantReveal).toBe(false);
		}
		expect(document.querySelector("canvas")).toBe(page.chart);
		expect(page.chart.closest("[hidden]")).toBeNull();
		expect(page.engine.loading).toBe(false);
	},
);

test("a 5 s reporting cadence plus browser batching never flashes an empty speed", async () => {
	const page = await open(boot);
	page.connect();
	expect(page.metrics()).toEqual(["0.00", "4.00"]);
	await tick(4_900); // Next agent report; prior 2 s measurements are not the delivery deadline.
	expect(page.metrics()).toEqual(["0.00", "4.00"]);
	let at = Date.now();
	await page.batch(a, sample(at, 6));
	expect(page.metrics()).toEqual(["0.00", "6.00"]);
	for (const speed of [8, 10]) {
		await tick(5_000 - (Date.now() - at));
		expect(page.metrics()[1]).toBe(speed === 8 ? "6.00" : "8.00");
		at = Date.now();
		await page.batch(a, sample(at, speed));
		expect(page.metrics()[1]).toBe(speed.toFixed(2));
	}
	await tick(8_001);
	expect(page.metrics()).toEqual(["0.00", "10.00"]);
	expect(page.engine.data.length).toBeGreaterThanOrEqual(2);
	expect(page.speeds()).toEqual([2, 4, 6, 8, 10]);
});

test("cold start reveals one seeded curve when a late history response follows live reports", async () => {
	let finishHistory!: (response: Response) => void;
	const pending = new Promise<Response>(resolve => { finishHistory = resolve; });
	const page = await open(boot, false, 200, () => pending);
	page.connect();
	await page.batch(a, sample(Date.now(), 6));
	expect(page.metrics()).toEqual(["0.00", "6.00"]);
	expect(page.engine.loading).toBe(true);
	expect(page.engine.data).toHaveLength(0);

	await act(async () => finishHistory(Response.json([
		{ timestamp: t - 6_000, net_in_speed: 125_000_000, net_out_speed: 0 },
		{ timestamp: t - 4_000, net_in_speed: 125_000, net_out_speed: 0 },
	])));
	await tick(100);
	expect(page.metrics()).toEqual(["0.00", "6.00"]);
	expect(page.engine.data.map(point => point.value)).toEqual([1000, 1, 2, 4, 6]);
	expect(page.engine.loading).toBe(false);
	expect(page.engine.instantReveal).toBe(false);
	expect(document.querySelector("canvas")).toBe(page.chart);
});

test("a cold subscription with old live readings waits for the first fresh batch before collapsing", async () => {
	const page = await open([{ serverId: a, samples: [sample(t - 7_000, 2), sample(t - 4_000, 4)] }]);
	page.connect();
	expect(page.metrics()).toEqual(["0.00", "4.00"]);
	expect(page.engine.loading).toBe(true);
	expect(page.engine.data).toHaveLength(0);
	await page.batch(a, sample(Date.now(), 6));
	expect(page.speeds()).toEqual([2, 4, 6]);
	expect(page.engine.loading).toBe(false);
	expect(page.engine.instantReveal).toBe(false);
	expect(document.querySelector("canvas")).toBe(page.chart);
});

test("cold-start waiting falls back to real points when no fresh batch arrives", async () => {
	const page = await open([{ serverId: a, samples: [sample(t - 7_000, 2), sample(t - 4_000, 4)] }]);
	await tick(500);
	expect(page.engine.loading).toBe(true);
	expect(page.engine.data).toHaveLength(0);
	await tick(800);
	expect(page.speeds()).toEqual([2, 4]);
	expect(page.engine.loading).toBe(false);
});

test("history and the fresh report grace run together instead of waiting twice", async () => {
	let finishHistory!: (response: Response) => void;
	const pending = new Promise<Response>(resolve => { finishHistory = resolve; });
	const page = await open([{ serverId: a, samples: [sample(t - 7_000, 2), sample(t - 4_000, 4)] }], false, 200, () => pending);
	await tick(1_350);
	expect(page.engine.loading).toBe(true);
	expect(page.engine.data).toHaveLength(0);
	await act(async () => finishHistory(Response.json([
		{ timestamp: t - 8_000, net_in_speed: 125_000, net_out_speed: 0 },
	])));
	await tick(100);
	expect(page.engine.data.map(point => point.value)).toEqual([1, 2, 4, 4]);
	expect(page.engine.loading).toBe(false);
});

test("a fresh sample from one node cannot release a strict subscription early", async () => {
	const page = await open([
		{ serverId: a, samples: [sample(t - 3_000, 2), sample(t, 4)] },
		{ serverId: b, samples: [sample(t - 6_000, 1), sample(t - 3_000, 3)] },
	]);
	expect(page.metrics()).toEqual(["0.00", "7.00"]);
	expect(page.engine.data).toHaveLength(0);
	await page.batch(b, sample(Date.now(), 5));
	expect(page.speeds().slice(-1)[0]).toBe(9);
	expect(page.engine.loading).toBe(false);
});

test("a stalled startup history request times out and falls back to live reports", async () => {
	let aborted = false;
	const page = await open(boot, false, 200, signal => new Promise<Response>((_resolve, reject) => {
		signal?.addEventListener("abort", () => {
			aborted = true;
			reject(new DOMException("Timed out", "AbortError"));
		}, { once: true });
	}));
	page.connect();
	await tick(4_700);
	expect(page.engine.data).toHaveLength(0);
	expect(aborted).toBe(false);
	await tick(850);
	expect(aborted).toBe(true);
	expect(page.speeds()).toEqual([2, 4]);
	await tick(100);
	expect(page.engine.loading).toBe(false);
});

test("subscription integration uses the original fixed 30-second display window", async () => {
	const page = await open(boot);
	expect(page.engine.window).toBe(30);
});

test("the Halo display holds fresh speeds every three seconds without adding real reports", async () => {
	const page = await open(boot);
	await tick(1_400);
	await tick(3_001);
	await tick(3_001);
	await tick(3_001);
	expect(page.metrics()).toEqual(["0.00", "4.00"]);
	expect(page.engine.data.length).toBeGreaterThanOrEqual(5);
	expect(page.engine.data.slice(2).every(row => row.value === 4)).toBe(true);
	expect(page.speeds()).toEqual([2, 4]);
	const times = page.engine.data.slice(2).map(row => row.time);
	expect(times[1] - times[0]).toBeCloseTo(3, 2);
	expect(times[2] - times[1]).toBeCloseTo(3, 2);
	await tick(74_000);
	expect(page.engine.data.every(row => row.time <= (t + 45_000) / 1000)).toBe(true);
	expect(page.engine.data).toHaveLength(0);
	expect(page.speeds()).toEqual([2, 4]);
});

test("a refreshed shared preview morphs the same sleeping canvas without waiting for a new intro", async () => {
	await open(boot);
	const client = new QueryClient();
	const state = (latest: number, speed: number, preview: boolean) =>
		({
			id: "resume-fixture", online: true,
			trafficReports: [{ at: latest, rates: { up: 0, down: speed * 125_000 } }],
			trafficPreview: preview ? Array.from({ length: 10 }, (_, i) =>
				[latest - (10 - i) * 3000, 0, speed * 125_000] as const) : [],
		}) as unknown as NezhaServer;
	const chart = (node: NezhaServer, when: number, speed: number) =>
		<QueryClientProvider client={client}><CaliLinkTrafficChart
			label="resume-fixture" haloMembers={[node]} displayScope="resume-test"
			points={[{ at: new Date(when).toISOString(), speed:speed * 125_000 }]}
		/></QueryClientProvider>;
	const hidden = vi.spyOn(document,"hidden","get");
	const ui = render(chart(state(t,1,true), t, 1));
	await tick(1_900);
	const canvas = ui.container.querySelector("canvas")!;
	expect(lastPlot().loading).toBe(false);
	expect(lastPlot().instantReveal).toBe(false);
	hidden.mockReturnValue(true);
	act(()=>document.dispatchEvent(new Event("visibilitychange")));
	await tick(120_000);
	const now=Date.now()-1_000;
	ui.rerender(chart(state(now,22,false),now,22));
	hidden.mockReturnValue(false);
	act(()=>document.dispatchEvent(new Event("visibilitychange")));
	await tick(150);
	expect(lastPlot().data.length).toBeLessThan(4);
	ui.rerender(chart(state(now,22,true),now,22));
	await tick(150);
	expect(lastPlot().data.filter(p=>p.time >= (Date.now()-32_000)/1000).length).toBeGreaterThanOrEqual(9);
	expect(lastPlot().instantReveal).toBe(false);
	expect(lastPlot().loading).toBe(false);
	expect(ui.container.querySelector("canvas")).toBe(canvas);
});

test.each([400, 8_100])("long detail return isolates totals and new home traffic (%i ms fetch)", async (waitMs) => {
	vi.useFakeTimers({ now: t });
	vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
	class RouteSocket {
		static OPEN = 1;
		readyState = 1;
		close() {}
		send() {}
	}
	vi.stubGlobal("WebSocket", RouteSocket);
	let homeCalls = 0;
	let linksCalls = 0;
	let finishHome: (response: Response) => void = () => { throw Error("no home request"); };
	const homeResponse = (now: number, latest: number) => Response.json({
		servers: [a, b].map(id => ({ id, name: id, report_interval: 2 })),
		latestReportUpdates: [a, b].map(id => ({
			serverId: id, samples: [sample(now - 2_000, 2), sample(now, latest)],
		})),
	});
	vi.stubGlobal("fetch", async (input: string) => {
		const url = new URL(input);
		if (url.pathname === "/api/servers") {
			if (++homeCalls === 1) return homeResponse(t, 4);
			return new Promise<Response>(resolve => { finishHome = resolve; });
		}
		if (url.pathname === "/api/server")
			return Response.json({ id: a, name: a, timestamp: t, latestReportUpdates: boot });
		if (url.pathname === "/compat/komari/api/nodes") {
			linksCalls++;
			return Response.json({
			status: "success", data: [{
				id: "p_" + "a".repeat(32), name: "subscription", kind: "subscription",
				serviceNodeIds: [a, b], allowPartialOnline: false, subscription: { available: false },
			}],
			});
		}
		if (url.pathname === "/api/history/all") return Response.json([]);
		throw Error(url.pathname);
	});
	const homeFrames: (string | undefined)[] = [];
	function Probe({ home }: { home: boolean }) {
		const navigate = useNavigate();
		const { lastData, homeSnapshotPending } = useContext(WebSocketContext);
		const states = lastData?.servers.map(node => node.online ? "up" : "down").join(",");
		if (home) homeFrames.push(states);
		return <>
			<output data-states={states} data-pending={homeSnapshotPending} />
			<button onClick={() => navigate(home ? "/server/" + a : "/")}>Go</button>
			{home && <Dashboard />}
		</>;
	}
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const { container } = render(
		<QueryClientProvider client={client}>
			<MemoryRouter><WebSocketProvider><Routes>
				<Route path="/" element={<Probe home />} />
				<Route path="/server/:id" element={<Probe home={false} />} />
			</Routes></WebSocketProvider></MemoryRouter>
		</QueryClientProvider>,
	);
	const output = () => container.querySelector("output")!;
	const metrics = () => [...container.querySelectorAll(".link-metric strong")].map(el => el.textContent);
	const go = () => act(() => container.querySelector("button")!.click());
	await tick(5); await tick(5); await tick(90);
	expect(output().dataset.states).toBe("up,up");
	expect(metrics()).toEqual(["0.00", "8.00"]);
	const beforeDetail = linksCalls;
	go();
	await tick(12 * 60_000);
	expect(homeCalls).toBe(1);
	expect(linksCalls).toBe(beforeDetail); // No list polling off the dashboard.
	expect(client.getQueriesData({ queryKey: ["service-links"] }).some(([, list]) => Boolean(list))).toBe(true);
	expect(container.querySelector("canvas")).toBeNull();

	homeFrames.length = 0;
	go();
	await tick(5); await tick(5); await tick(90);
	expect(homeCalls).toBe(2);
	expect(output().dataset.states).toBe("up,up");
	expect(output().dataset.pending).toBe("true");
	expect(metrics()).toEqual(["0.00", "8.00"]); // Last authorized numbers, not synthetic points.
	expect(homeFrames.filter(Boolean)).toEqual(homeFrames.filter(frame => frame === "up,up"));

	await tick(waitMs);
	if (waitMs > 8_000) {
		expect(output().dataset.states).toBeUndefined();
		expect(output().dataset.pending).toBe("false");
	}
	act(() => finishHome(homeResponse(Date.now(), 7)));
	await tick(5); await tick(5); await tick(90);
	expect(homeCalls).toBe(2);
	expect(output().dataset.states).toBe("up,up");
	expect(output().dataset.pending).toBe("false");
	expect(metrics()).toEqual(["0.00", "14.00"]);
});
