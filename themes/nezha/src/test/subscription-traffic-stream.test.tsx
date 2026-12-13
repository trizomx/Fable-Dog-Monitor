// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { useContext } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import { WebSocketContext } from "@/context/websocket-context";
import { WebSocketProvider } from "@/context/websocket-provider";
import { CaliLinkTrafficChart } from "@/features/servers/cali-link-traffic-chart";
import type { NezhaServer } from "@/types/nezha-api";
import { HomeDashCollapse } from "@/features/servers/cali-homedash-collapse";
import ServiceLinkCards from "@/features/servers/service-link-cards";
import { useServiceLinks } from "@/features/servers/use-service-links";
import type { MonitorSample, MonitorUpdate } from "@/lib/monitor-api";

vi.mock("@/context/site-config", () => ({
	useSiteConfig: () => ({ authorization: false, historySession: 1, frontend_ws_timeout_minutes: 0 }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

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
	const ctx = new Proxy({
		createLinearGradient: () => ({ addColorStop() {} }),
		measureText: () => ({ width: 12 }),
	}, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
	vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(65);
	vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(180);
	const paint = vi.spyOn(HomeDashCollapse.prototype, "setData");
	const restore = vi.spyOn(HomeDashCollapse.prototype, "switchData");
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
	const engine = paint.mock.contexts[0] as unknown as {
		reveal: number; loading: boolean; displayWindowSecs: number; displayRows: { value: number; time: number }[]; drawnPoints: number[][] | null; data: { value: number; time: number }[];
	};
	return {
		chart, engine, restore,
		connect: () => act(() => socket.onopen?.()),
		speeds: () => engine.data.map(row => row.value),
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
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const boot = [{ serverId: a, samples: [sample(t - 2_000, 2), sample(t, 4)] }];

test("history-only denial does not drop an authorized live batch", async () => {
	const page = await open(boot, false, 403);
	expect(page.speeds()).toEqual([2, 4]);
	expect(page.metrics()).toEqual(["0.00", "4.00"]);
});

test("real socket preserves intermediate peaks and does not reuse a half-report as a new sample", async () => {
	const page = await open(boot);
	await page.batch(a, sample(t + 10, 12), sample(t + 30, 999), sample(t + 50, 6));
	expect(page.speeds()).toEqual([2, 4, 12, 999, 6]);
	expect(page.metrics()).toEqual(["0.00", "6.00"]);
	await page.batch(a, { ts: Date.now(), data: { net_in_speed: 9 } });
	expect(page.speeds()).toEqual([2, 4, 12, 999, 6]);
	expect(page.metrics()).toEqual(["—", "—"]);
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
	expect(page.metrics()).toEqual(partial ? ["0.00", "30.00"] : ["—", "—"]);
	expect(page.speeds().slice(-1)).toEqual([33]);
	await page.batch(a, sample(Date.now(), 50));
	expect(page.speeds().slice(-1)).toEqual([partial ? 50 : 33]);
	await page.batch(b, sample(Date.now(), 2));
	expect(page.speeds().slice(-1)).toEqual([52]);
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
		expect(page.engine.reveal).toBe(1);
		expect(page.restore).not.toHaveBeenCalled();
		await page.suspend(delay);
		if (delay > 600_000) expect(page.engine.drawnPoints).toBeNull();
		else expect(page.chart.closest("[hidden]")).toBeNull();
		await page.batch(a, sample(Date.now(), 6));
		if (delay > 600_000) {
			expect(page.speeds()).toEqual([6]);
			expect(page.engine.drawnPoints).toBeNull();
			await page.batch(a, sample(Date.now(), 7));
			expect(page.speeds()).toEqual([6, 7]);
			await tick(3_100);
			expect(page.engine.drawnPoints).not.toBeNull();
			expect(page.restore).toHaveBeenCalledTimes(1);
		} else {
			expect(page.restore).not.toHaveBeenCalled();
		}
		expect(document.querySelector("canvas")).toBe(page.chart);
		expect(page.chart.closest("[hidden]")).toBeNull();
		expect(page.engine.reveal).toBe(1);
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
		expect(page.metrics()[1]).not.toBe("—");
		at = Date.now();
		await page.batch(a, sample(at, speed));
		expect(page.metrics()[1]).toBe(speed.toFixed(2));
	}
	await tick(8_001);
	expect(page.metrics()).toEqual(["—", "—"]);
	expect(page.engine.drawnPoints).not.toBeNull();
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
	expect(page.speeds()).toEqual([]);

	await act(async () => finishHistory(Response.json([
		{ timestamp: t - 6_000, net_in_speed: 125_000_000, net_out_speed: 0 },
		{ timestamp: t - 4_000, net_in_speed: 125_000, net_out_speed: 0 },
	])));
	await tick(100);
	expect(page.metrics()).toEqual(["0.00", "6.00"]);
	expect(page.speeds()).toEqual([1000, 1, 2, 4, 6]);
	expect(page.engine.loading).toBe(false);
	expect(page.restore).not.toHaveBeenCalled();
	expect(document.querySelector("canvas")).toBe(page.chart);
});

test("a cold subscription with old live readings waits for the first fresh batch before collapsing", async () => {
	const page = await open([{ serverId: a, samples: [sample(t - 7_000, 2), sample(t - 4_000, 4)] }]);
	page.connect();
	expect(page.metrics()).toEqual(["0.00", "4.00"]);
	expect(page.engine.loading).toBe(true);
	expect(page.speeds()).toEqual([]);
	await page.batch(a, sample(Date.now(), 6));
	expect(page.speeds()).toEqual([2, 4, 6]);
	expect(page.engine.loading).toBe(false);
	expect(page.restore).not.toHaveBeenCalled();
	expect(document.querySelector("canvas")).toBe(page.chart);
});

test("cold-start waiting falls back to real points when no fresh batch arrives", async () => {
	const page = await open([{ serverId: a, samples: [sample(t - 7_000, 2), sample(t - 4_000, 4)] }]);
	await tick(500);
	expect(page.engine.loading).toBe(true);
	expect(page.speeds()).toEqual([]);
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
	expect(page.speeds()).toEqual([]);
	await act(async () => finishHistory(Response.json([
		{ timestamp: t - 8_000, net_in_speed: 125_000, net_out_speed: 0 },
	])));
	await tick(100);
	expect(page.speeds()).toEqual([1, 2, 4]);
	expect(page.engine.loading).toBe(false);
});

test("a fresh sample from one node cannot release a strict subscription early", async () => {
	const page = await open([
		{ serverId: a, samples: [sample(t - 3_000, 2), sample(t, 4)] },
		{ serverId: b, samples: [sample(t - 6_000, 1), sample(t - 3_000, 3)] },
	]);
	expect(page.metrics()).toEqual(["0.00", "7.00"]);
	expect(page.speeds()).toEqual([]);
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
	expect(page.speeds()).toEqual([]);
	expect(aborted).toBe(false);
	await tick(850);
	expect(aborted).toBe(true);
	expect(page.speeds()).toEqual([2, 4]);
	await tick(100);
	expect(page.engine.loading).toBe(false);
});

test("subscription integration uses the original fixed 30-second display window", async () => {
	const page = await open(boot);
	expect(page.engine.displayWindowSecs).toBe(30);
});

async function fixedProjectionFixture() {
	await open(boot);
	let wall = t / 1_000;
	const canvas = document.createElement("canvas");
	const chart = new HomeDashCollapse(canvas, {
		autoStart: false, nowSeconds: () => wall, displayWindowSecs: 180,
	}) as HomeDashCollapse & {
		drawnPoints: [number, number][];
		data: { time: number; value: number }[];
		rangeMin: number;
		rangeMax: number;
		reveal: number;
		displayWindowSecs: number;
	};
	const initial = [
		{ time: wall - 205, download: 1 },
		{ time: wall - 143, download: 2 },
		{ time: wall - 81, download: 1.5 },
	];
	// The last old real sample is retained among the two left neighbours.
	const oldX = () => chart.drawnPoints[2][0];
	const checkOrder = () => expect(chart.drawnPoints.every((point, i, all) =>
		i === 0 || point[0] >= all[i - 1][0])).toBe(true);
	const receive = () => {
		const rows = [...initial, { time: wall, download: 5 }];
		chart.setData(rows);
		// The logical Y window can still follow the reported cadence.
		chart.setOptions({ windowSecs: 205 });
		expect(chart.data.map(row => row.time)).toEqual(rows.map(row => row.time));
		expect(chart.data.map(row => row.value)).toEqual(rows.map(row => row.download));
	};
	chart.setData(initial);
	chart.setOptions({ loading: false, windowSecs: 155 });
	return { chart, oldX, receive, checkOrder, advance: (s: number) => { wall += s; } };
}

test("a live point during first collapse does not reproject the existing line", async () => {
	const { chart, oldX, receive, checkOrder, advance } = await fixedProjectionFixture();
	chart.render(500);
	const x = oldX();
	advance(.15);
	receive();
	chart.render(650);
	expect(oldX()).toBe(x);
	expect(chart.reveal).toBeLessThan(1);
	checkOrder();

	let frame = 650;
	while (chart.reveal < 1 && frame < 2000) {
		frame += 16.67;
		advance(.01667);
		chart.render(frame);
	}
	expect(chart.reveal).toBe(1);
	expect(oldX()).toBe(x);
	advance(.01667);
	chart.render(frame + 16.67);
	expect(oldX()).toBeLessThan(x);
	expect(oldX()).toBeGreaterThan(x - .05);
	checkOrder();
});

test("after collapse, a jittery 60 second feed appends without an arrival or catch-up jump", async () => {
	const { chart, oldX, receive, checkOrder, advance } = await fixedProjectionFixture();
	for (let i = 0; i < 70; i++) {
		chart.render(i * 16.67);
		advance(.01667);
	}
	expect(chart.reveal).toBe(1);
	const before = oldX();
	receive();
	chart.render(70 * 16.67);
	const delta = oldX() - before;
	expect(delta).toBeLessThan(0);
	expect(delta).toBeGreaterThan(-.05);
	expect(chart.displayWindowSecs).toBe(180);
	const after = oldX();
	advance(.420);
	chart.render(70 * 16.67 + 420);
	// Only ordinary wall-clock scrolling during the old 420 ms catch-up window.
	expect(Math.abs(oldX() - after)).toBeLessThan(.5);
	checkOrder();
});

test("a 30-second display keeps the previous real point as spline context without changing scale", async () => {
	await open(boot);
	const wall = t / 1000;
	const canvas = document.createElement("canvas");
	const chart = new HomeDashCollapse(canvas, {
		autoStart: false, nowSeconds: () => wall,
	}) as HomeDashCollapse & { drawnPoints: [number, number][]; displayWindowSecs: number };
	const initial = [
		{ time: wall - 95, download: 1 },
		{ time: wall - 34, download: 2 },
	];
	chart.switchData(initial);
	chart.setOptions({ windowSecs: 155 });
	chart.render(0);
	const olderX = chart.drawnPoints[1][0];
	chart.setData([...initial, { time: wall, download: 8 }]);
	chart.render(16);
	expect(chart.displayWindowSecs).toBe(30);
	expect(chart.drawnPoints[1][0]).toBe(olderX);
	expect(chart.drawnPoints[2][0]).toBeGreaterThan(olderX);
	expect(chart.drawnPoints[2][0]).toBeLessThan(canvas.clientWidth);
});

test("a settled Halo curve eases its visible tip independently of the raw peak", async () => {
	await open(boot);
	const wall = t / 1_000;
	const canvas = document.createElement("canvas");
	const chart = new HomeDashCollapse(canvas, {
		autoStart: false, nowSeconds: () => wall,
	}) as HomeDashCollapse & { displayValue: number; rangeMin: number; rangeMax: number; reveal: number };
	const old = [{ time: wall - 6, download: 20 }, { time: wall - 3, download: 20 }];
	const recent = [...old, { time: wall, download: 189 }];
	const display = (rows: typeof old) => rows.map(row => ({ ...row, time: row.time * 1000 }));
	chart.setOptions({ displayRows: display(old) });
	chart.switchData(old);
	chart.render(0);
	expect(chart.reveal).toBe(1);
	expect(chart.displayValue).toBe(20);
	chart.setData(recent);
	chart.setOptions({ displayRows: display(recent) });
	chart.render(16.67, 16.67);
	const visibleRange = chart.rangeMax - chart.rangeMin || 1;
	const gap = Math.min(169 / visibleRange, 1);
	const expected = 20 + 169 * (.08 + (1 - gap) * .2);
	expect(chart.displayValue).toBeCloseTo(expected, 8);
});

test("the Halo display holds fresh speeds every three seconds without adding real reports", async () => {
	const page = await open(boot);
	await tick(1_400);
	await tick(3_001);
	await tick(3_001);
	await tick(3_001);
	expect(page.metrics()).toEqual(["—", "—"]);
	expect(page.engine.displayRows.length).toBeGreaterThanOrEqual(5);
	expect(page.engine.displayRows.slice(2).every(row => row.value === 4)).toBe(true);
	expect(page.speeds()).toEqual([2, 4]);
	const times = page.engine.displayRows.slice(2).map(row => row.time);
	expect(times[1] - times[0]).toBeCloseTo(3, 2);
	expect(times[2] - times[1]).toBeCloseTo(3, 2);
	await tick(74_000);
	expect(page.engine.displayRows.every(row => row.time <= (t + 45_000) / 1000)).toBe(true);
	expect(page.engine.drawnPoints).toBeNull();
	expect(page.speeds()).toEqual([2, 4]);
});

test("a refreshed shared preview restores a sleeping canvas without replaying first collapse", async () => {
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
			label="resume-fixture" haloMembers={[node]} resumeAfterGap displayScope="resume-test"
			points={[{ at: new Date(when).toISOString(), speed:speed * 125_000 }]}
		/></QueryClientProvider>;
	const hidden = vi.spyOn(document,"hidden","get");
	const ui = render(chart(state(t,1,true), t, 1));
	await tick(1_900);
	const canvas = ui.container.querySelector("canvas")!;
	const calls = vi.mocked(HomeDashCollapse.prototype.setData).mock.contexts;
	const e=calls[calls.length-1] as unknown as {
		reveal:number; displayRows:{time:number;value:number}[]; drawnPoints:unknown[]|null;
	};
	expect(e.reveal).toBe(1);
	hidden.mockReturnValue(true);
	act(()=>document.dispatchEvent(new Event("visibilitychange")));
	await tick(120_000);
	const now=Date.now()-1_000;
	ui.rerender(chart(state(now,22,false),now,22));
	hidden.mockReturnValue(false);
	act(()=>document.dispatchEvent(new Event("visibilitychange")));
	await tick(150);
	expect(e.displayRows.length).toBeLessThan(4);
	ui.rerender(chart(state(now,22,true),now,22));
	await tick(150);
	expect(e.displayRows.filter(p=>p.time >= (Date.now()-32_000)/1000).length).toBeGreaterThanOrEqual(9);
	expect(e.reveal).toBe(1);
	expect(ui.container.querySelector("canvas")).toBe(canvas);
});
