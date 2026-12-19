// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { Routes, Route, useNavigate, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NetworkChart as ProbeNetworkChart } from "@/components/NetworkChart";
import ServerDetail from "@/pages/ServerDetail";
import Servers from "@/pages/Server";
import ServerCard from "@/components/ServerCard";
import ServerCardInline from "@/components/ServerCardInline";
import ServerDetailChart from "@/components/ServerDetailChart";
import ServerDetailOnlineHistory from "@/components/ServerDetailOnlineHistory";
import ServerDetailOverview from "@/components/ServerDetailOverview";
import TrafficBar from "@/components/TrafficBar";
import { SortProvider } from "@/context/sort-provider";
import { StatusProvider } from "@/context/status-provider";
import { SiteConfigGate } from "@/context/site-config";
import { WebSocketProvider } from "@/context/websocket-provider";
import { useOnlineVisitors } from "@/hooks/use-online-visitors";
import { useWebSocketContext } from "@/hooks/use-websocket-context";
import { useMetricHistory } from "@/hooks/use-metric-history";
import type { DashboardDisplay, MonitorNode } from "@/lib/monitor-api";
import { projectMetric } from "@/lib/monitor-metrics";

vi.mock("@/hooks/use-theme", () => ({
	useTheme: () => ({ setTheme: vi.fn() }),
}));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		i18n: { changeLanguage: vi.fn() },
		t: (text: string, values?: { day?: string; count?: number }) =>
			(values?.count ?? values?.day) === undefined ? text : `${text} ${values?.count ?? values?.day}`,
	}),
}));

const now = Date.now();
const node = {
	id: "abc-123",
	name: "Demo VPS",
	region: "US",
	last_updated: now,
	cpu: 0,
	ram_total: 8,
	ram_used: 4,
	processes: 37,
	tcp_conn: 11,
	udp_conn: 4,
	disk_total: 100,
	disk_used: 40,
	timestamp: now,
};

class TestSocket {
	static OPEN = 1;
	static connections: TestSocket[] = [];
	readyState = TestSocket.OPEN;
	url: URL;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onclose: (() => void) | null = null;
	send = vi.fn();
	close = vi.fn();
	constructor(url: URL) {
		this.url = url;
		TestSocket.connections.push(this);
	}
}

function Probe() {
	const { lastData } = useWebSocketContext();
	const navigate = useNavigate();
	return (
		<>
			<output>{lastData?.servers[0]?.name ?? "pending"}</output>
			<button type="button" onClick={() => navigate(`/server/${node.id}`)}>
				详情
			</button>
		</>
	);
}

function Charts() {
	const cpu = useMetricHistory(node.id, ["cpu"], "30d");
	const other = useMetricHistory(
		node.id,
		["process_count", "disk_percent", "tcp_conn", "udp_conn"],
		"30d",
	);
	return (
		<output>
			{[...cpu.data, ...other.data].map((series) => series[0]?.value).join(",")}
		</output>
	);
}

function createTransport(
	isPublic: boolean,
	challenge: boolean,
	loggedIn: boolean,
	homeServers: MonitorNode[] = [node],
	showTrafficQuota?: boolean,
	billingDisplay?: DashboardDisplay,
) {
	return vi.fn(async (input: string, init?: RequestInit) => {
		const url = new URL(input);
		if (url.pathname === "/api/config") {
			const headers = new Headers(init?.headers);
			const verified =
				!!headers.get("X-Turnstile-Verified") ||
				headers.get("X-Turnstile-Token") === "test-challenge";
			return Response.json({
				is_public: isPublic,
				authorization: loggedIn,
				plugins: {
					advanced_history: {
						enabled: true,
						online_history_days: [1, 7, 30],
						metric_history_max_hours: 720,
					},
				},
				turnstile_enabled: challenge,
				turnstile_site_key: "test-key",
				verified,
				turnstile_verified: verified ? "local-test-token" : null,
			});
		}
		if (url.pathname === "/api/servers")
			return Response.json({
				servers: homeServers,
				sysConfig: { show_tf: showTrafficQuota, ...billingDisplay },
			});
		if (url.pathname === "/api/server") return Response.json(node);
		if (url.pathname === "/api/history/all") return Response.json([node]);
		return Response.json({ error: "unexpected request" }, { status: 400 });
	});
}

function mount(children: React.ReactNode, entry = "/", client = new QueryClient()) {
	return render(
		<QueryClientProvider client={client}>
			<MemoryRouter initialEntries={[entry]}>
				<StatusProvider>
					<SiteConfigGate>
						<WebSocketProvider>{children}</WebSocketProvider>
					</SiteConfigGate>
				</StatusProvider>
			</MemoryRouter>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	TestSocket.connections = [];
	vi.stubGlobal("WebSocket", TestSocket);
	vi.stubGlobal("ResizeObserver", class {
		observe() {}
		disconnect() {}
	});
	vi.stubGlobal("matchMedia", () => ({
		matches: false,
		addEventListener() {},
		removeEventListener() {},
	}));
	window.localStorage.clear();
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	Object.defineProperty(window, "turnstile", {
		configurable: true,
		value: undefined,
	});
});

test.each([
	false,
	true,
])("online history honors the selected range with login=%s", async (loggedIn) => {
	const transport = createTransport(true, false, loggedIn);
	const requestedDays: string[] = [];
	vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
		const url = new URL(input);
		if (url.pathname !== "/api/server/online-history")
			return transport(input, init);
		expect(url.searchParams.get("id")).toBe(node.id);
		const days = url.searchParams.get("days") ?? "";
		requestedDays.push(days);
		return Response.json({
			server_id: node.id,
			days: Number(days),
			max_days: 30,
			timezone: "UTC",
			window_start: "2026-12-06T00:00:00.000Z",
			window_end: "2026-12-06T01:00:00.000Z",
			total_online_seconds: 0,
			online_rate: 0,
			currently_online: false,
			periods: [],
			daily: days === "30" ? [] : [{ date: "2026-12-06", online_seconds: 0 }],
		});
	});
	mount(
		<ServerDetailOnlineHistory server_id={node.id} />,
		`/server/${node.id}`,
	);
	await screen.findByText("serverOnlineHistory.onlineRate");
	const month = screen.queryByText("serverOnlineHistory.days30");
	if (loggedIn) {
		expect(month).not.toBeNull();
		await act(async () => fireEvent.click(month!));
		await screen.findByText("serverOnlineHistory.noData");
	} else expect(month).toBeNull();
	expect(requestedDays).toEqual(loggedIn ? ["1", "30"] : ["1"]);
});

test.each([
	[31, "trafficQuota.resetCountdown 1"],
	[0, "trafficQuota.noReset"],
])("quota summary honors reset day %s near the end of February", (resetDay, text) => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-02-27T23:59:00Z"));
	render(
		<TrafficBar
			quota={{ limit: 1024 ** 3, used: 0, mode: "total", resetDay }}
		/>,
	);
	act(() => vi.advanceTimersByTime(3000));
	expect(screen.getByText("0.00%").style.opacity).toBe("0");
	act(() => vi.advanceTimersByTime(499));
	expect(screen.queryByText(text)).toBeNull();
	act(() => vi.advanceTimersByTime(1));
	expect(screen.getByText(text).style.opacity).toBe("1");
});

test("quota card shows the exact reset countdown instead of day of month", () => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-12-17T13:53:00+08:00"));
	render(
		<TrafficBar quota={{
			limit: 1024 ** 3,
			used: 0,
			mode: "total",
			preciseReset: true,
			nextResetAt: Date.parse("2026-12-23T01:50:00+08:00"),
		}} />,
	);
	act(() => vi.advanceTimersByTime(3000));
	act(() => vi.advanceTimersByTime(500));
	expect(screen.getByText("trafficQuota.resetCountdown 6")).toBeTruthy();
});

describe.each([
	{ isPublic: true, challenge: false, loggedIn: false },
	{ isPublic: true, challenge: true, loggedIn: false },
	{ isPublic: false, challenge: false, loggedIn: true },
	{ isPublic: false, challenge: true, loggedIn: true },
])("public=$isPublic Turnstile=$challenge", ({
	isPublic,
	challenge,
	loggedIn,
}) => {
	test("loads a single snapshot and subscribes only to visible node IDs", async () => {
		const fetcher = createTransport(isPublic, challenge, loggedIn);
		vi.stubGlobal("fetch", fetcher);
		let verify: ((token: string) => void) | undefined;
		Object.defineProperty(window, "turnstile", {
			configurable: true,
			value: {
				render: (_: HTMLElement, options: { callback: typeof verify }) => {
					verify = options.callback;
					return "widget";
				},
				remove: vi.fn(),
			},
		});
		mount(<Probe />);
		if (challenge) {
			await waitFor(() => expect(verify).toBeTypeOf("function"));
			expect(fetcher).toHaveBeenCalledTimes(1);
			act(() => verify?.("test-challenge"));
		}
		await screen.findByText(node.name);
		await waitFor(() => expect(TestSocket.connections).toHaveLength(1));
		const socket = TestSocket.connections[0];
		act(() => socket.onopen?.());
		expect(socket.url.searchParams.get("subscribe")).toEqual("all");
		expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({
			type: "subscribe",
			scope: "all",
			ids: [node.id],
		});
		expect(fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(
			challenge
				? ["/api/config", "/api/config", "/api/servers"]
				: ["/api/config", "/api/servers"],
		);
		if (challenge)
			expect(window.localStorage.getItem("turnstile_verified")).toEqual(
				"local-test-token",
			);
	});
});

test("detail changes to a single-node subscription and every chart shares one 30-day result", async () => {
	const fetcher = createTransport(true, false, true);
	vi.stubGlobal("fetch", fetcher);
	mount(<Charts />, `/server/${node.id}`);
	await screen.findByText("0,37,40,11,4");
	await waitFor(() => expect(TestSocket.connections).toHaveLength(1));
	expect(TestSocket.connections[0].url.searchParams.get("subscribe")).toBe(
		node.id,
	);
	const paths = fetcher.mock.calls.map(
		([url]) => new URL(url).pathname + new URL(url).search,
	);
	expect(paths.filter((path) => path.includes("hours=720"))).toHaveLength(1);
	expect(paths.filter((path) => path.includes("hours=0.167"))).toHaveLength(1);
	expect(paths).toContain(`/api/server?id=${node.id}`);
	expect(paths).not.toContain("/api/servers");
});

test("a public theme reuses the Turnstile verification on a new load", async () => {
	const fetcher = createTransport(true, true, false);
	vi.stubGlobal("fetch", fetcher);
	window.localStorage.setItem("turnstile_verified", "local-test-token");
	mount(<Probe />);
	await screen.findByText(node.name);
	expect(fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
		"/api/config",
		"/api/servers",
	]);
});

test.each([true, false])("standalone subscription renders without a monitored node or trend even when quota is unavailable (%s)", async (available) => {
	const transport = createTransport(true, false, false);
	window.localStorage.setItem("showServices", "1");
	vi.spyOn(window, "scrollTo").mockImplementation(() => {});
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
	const subscription = available ? {
		available: true, quota: 20 * 1024 ** 3, remaining: 9 * 1024 ** 3, approximate: true, incomplete: true,
		details: { officialUsed: 8 * 1024 ** 3, estimatedIncrement: 3 * 1024 ** 3, observedAt: now },
	} : { available: false };
	vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
		const url = new URL(input);
		if (url.pathname === "/compat/komari/api/nodes") {
			expect(url.searchParams.get("subscriptions")).toBe("1");
			return Response.json({ status: "success", data: [{
				kind: "subscription", id: "p_" + "7".repeat(32), name: "Subscription card", subscription,
				pool: { available: true, remaining: 50 * 1024 ** 3, billingRatio: 0.6, monthlyRatio: 0.5 },
			}] });
		}
		if (url.pathname === "/api/history/all") return Response.json([]);
		const response = await transport(input, init);
		if (url.pathname !== "/api/config") return response;
		const config = await response.json();
		config.plugins.service_links = { enabled: true };
		return Response.json(config);
	});
	mount(<SortProvider><Servers /></SortProvider>);
	await screen.findByRole("heading", { name: "Subscription card" });
	expect(screen.queryByText("50.0")).toBeNull();
	expect(screen.queryByRole("img", {name:"serviceLinks.trend"})).toBeNull();
	expect(screen.queryByText("serviceLinks.up")).toBeNull();
	if (available) {
		expect(screen.getByText("≈9.0")).toBeTruthy();
		const details = screen.getByLabelText("serviceLinks.subscription.details");
		fireEvent.click(details);
		expect(screen.getByText("serviceLinks.subscription.official")).toBeTruthy();
		expect(screen.getByText("serviceLinks.subscription.increment")).toBeTruthy();
		expect(screen.getByText("serviceLinks.subscription.incomplete")).toBeTruthy();
	} else {
		expect(screen.getByTitle("serviceLinks.subscription.unavailable")).toBeTruthy();
		expect(screen.queryByLabelText("serviceLinks.subscription.details")).toBeNull();
	}
});

test.each([200, 403, 503])("returning to the home route retains link cards during refresh (%s)", async (status) => {
	const transport = createTransport(true, false, false);
	const client = new QueryClient();
	window.localStorage.setItem("showServices", "1");
	vi.spyOn(window, "scrollTo").mockImplementation(() => {});
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
	const link = (name: string) => ({
		name,
		node: { uuid: node.id, name: node.name, traffic_limit: null, traffic_limit_type: null },
	});
	let linkCalls = 0;
	let finishRefresh: (value: Response) => void = () => {};
	const refresh = new Promise<Response>((resolve) => {
		finishRefresh = resolve;
	});
	vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
		const url = new URL(input);
		if (url.pathname === "/compat/komari/api/nodes") {
			linkCalls++;
			return linkCalls === 1
				? Response.json({ status: "success", data: [link("Saved link")] })
				: refresh;
		}
		if (url.pathname === "/api/history/all") return Response.json([
			{ timestamp: now - 12_000, net_in_speed: 10, net_out_speed: 20 },
			{ timestamp: now - 6_000, net_in_speed: 30, net_out_speed: 40 },
		]);
		const response = await transport(input, init);
		if (url.pathname !== "/api/config") return response;
		const config = await response.json();
		config.plugins.service_links = { enabled: true };
		return Response.json(config);
	});
	mount(
		<SortProvider>
			<Routes>
				<Route path="/" element={<Servers />} />
				<Route path="/server/:id" element={<ServerDetailOverview server_id={node.id} />} />
			</Routes>
		</SortProvider>,
		"/",
		client,
	);
	await screen.findByRole("heading", { name: "Saved link" });
	await screen.findByRole("img", { name: "serviceLinks.trend" });
	fireEvent.click(screen.getByText(node.name));
	const back = await screen.findByRole("button", { name: node.name });
	expect(screen.queryByRole("heading", { name: "Saved link" })).toBeNull();
	fireEvent.click(back);
	await waitFor(() => expect(linkCalls).toBe(2));
	expect(screen.getByRole("heading", { name: "Saved link" })).toBeTruthy();
	expect(screen.getByRole("img", { name: "serviceLinks.trend" })).toBeTruthy();
	expect(screen.queryByLabelText("serviceLinks.loading")).toBeNull();
	await act(async () => finishRefresh(status === 200
		? Response.json({ status: "success", data: [link("Updated link")] })
		: Response.json({ error: "failed" }, { status })));
	if (status === 503) {
		await waitFor(() => {
			const linkQuery = client.getQueryCache().find({ queryKey: ["service-links"], exact: false });
			expect(linkQuery?.state.status).toBe("error");
		});
	}
	if (status === 403) {
		await screen.findByText("serviceLinks.unavailable");
		expect(screen.queryByRole("heading", { name: "Saved link" })).toBeNull();
	} else {
		await screen.findByRole("heading", { name: status === 200 ? "Updated link" : "Saved link" });
	}
});

test("the first-paint placeholder remains until the site can render its header", async () => {
	const placeholder = document.createElement("div");
	placeholder.id = "boot-placeholder";
	document.body.append(placeholder);
	let resolveConfig: (() => void) | undefined;
	const config = new Promise<void>((resolve) => {
		resolveConfig = resolve;
	});
	const transport = createTransport(true, false, false);
	const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
		if (new URL(input).pathname === "/api/config") await config;
		return transport(input, init);
	});
	vi.stubGlobal("fetch", fetcher);
	try {
		const { container } = mount(<Probe />);
		await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
		expect(placeholder.isConnected).toBe(true);
		expect(container.childElementCount).toBe(0);

		resolveConfig?.();
		await screen.findByText(node.name);
		expect(placeholder.isConnected).toBe(false);
	} finally {
		placeholder.remove();
	}
});

test("hiding the page closes its socket and showing it refreshes the snapshot once", async () => {
	const fetcher = createTransport(true, false, false);
	vi.stubGlobal("fetch", fetcher);
	const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	mount(<Probe />);
	await screen.findByText(node.name);
	const initial = TestSocket.connections[0];
	visibility.mockReturnValue(true);
	act(() => document.dispatchEvent(new Event("visibilitychange")));
	expect(initial.close).toHaveBeenCalledOnce();
	expect(fetcher).toHaveBeenCalledTimes(2);

	visibility.mockReturnValue(false);
	act(() => document.dispatchEvent(new Event("visibilitychange")));
	await waitFor(() => expect(TestSocket.connections).toHaveLength(2));
	expect(fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
		"/api/config",
		"/api/servers",
		"/api/config",
		"/api/servers",
	]);
});

function VisitorProbe() {
	const { visitorFeed } = useWebSocketContext();
	const { count, waiting } = useOnlineVisitors(visitorFeed);
	return <output aria-label="在线访客" data-loading={waiting}>{count ?? "—"}</output>;
}

function mountVisitorProbe(entry?: string) {
	return mount(<><Probe /><VisitorProbe /></>, entry);
}

const healthPath = "/__do/health";
function openVisitorSocket(socket: TestSocket) {
	act(() => socket.onopen?.());
}
function visitorFrame(socket: TestSocket, frame: object) {
	act(() => socket.onmessage?.({ data: JSON.stringify(frame) }));
}

test.each([
	["home", "/"],
	["detail", `/server/${node.id}`],
])("a fresh %s waits for the counted handshake and never polls on the new protocol", async (_, entry) => {
	const transport = createTransport(true, false, false, [node, { ...node, id: "other" }]);
	const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
		if (new URL(url).pathname !== healthPath) return transport(url, init);
		return Response.json({ ok: true, subscribers: 0 });
	});
	vi.stubGlobal("fetch", fetcher);
	mountVisitorProbe(entry);
	const count = await screen.findByLabelText("在线访客");
	await waitFor(() => expect(TestSocket.connections).toHaveLength(1));
	const socket = TestSocket.connections[0];
	expect(socket.url.searchParams.get("subscribe")).toBe(entry === "/" ? "all" : node.id);
	expect(count.textContent).toBe("—");
	expect(count.getAttribute("data-loading")).toBe("true");
	openVisitorSocket(socket);
	expect(count.textContent).toBe("—");
	visitorFrame(socket, { type: "hello", onlineVisitors: 4, subscribed: "all" });
	expect(count.textContent).toBe("4");
	expect(count.getAttribute("data-loading")).toBe("false");
	visitorFrame(socket, { type: "subscribed", count: 2 });
	expect(count.textContent).toBe("4");
	visitorFrame(socket, { type: "visitorCount", onlineVisitors: 3 });
	expect(count.textContent).toBe("3");
	expect(TestSocket.connections).toHaveLength(1);
	expect(transport.mock.calls.filter(([url]) => new URL(url).pathname === "/api/servers"))
		.toHaveLength(entry === "/" ? 1 : 0);
	expect(fetcher.mock.calls.filter(([url]) => new URL(url).pathname === healthPath)).toHaveLength(0);
});

test("in-app detail navigation holds the site visitor count until the new hello", async () => {
	const transport = createTransport(true, false, false);
	vi.stubGlobal("fetch", transport);
	mountVisitorProbe();
	const count = await screen.findByLabelText("在线访客");
	await waitFor(() => expect(TestSocket.connections).toHaveLength(1));
	openVisitorSocket(TestSocket.connections[0]);
	visitorFrame(TestSocket.connections[0], { type: "hello", onlineVisitors: 3 });
	expect(count.textContent).toBe("3");
	act(() => screen.getByRole("button", { name: "详情" }).click());
	expect(count.textContent).toBe("3");
	await waitFor(() => expect(TestSocket.connections).toHaveLength(2));
	openVisitorSocket(TestSocket.connections[1]);
	expect(count.textContent).toBe("3");
	visitorFrame(TestSocket.connections[1], { type: "hello", onlineVisitors: 7 });
	expect(count.textContent).toBe("7");
	expect(transport.mock.calls.filter(([url]) => new URL(url).pathname === "/api/servers"))
		.toHaveLength(1);
	expect(TestSocket.connections[1].url.searchParams.get("subscribe")).toBe(node.id);
});

test.each([
	[{ ok: true, subscribers: 0, agentSockets: 42, sockets: 42 }, 200, "0"],
	[{ ok: false, subscribers: 0 }, 200, "—"],
	[{ ok: true, sockets: 42 }, 200, "—"],
	[{ ok: true, subscribers: -1 }, 200, "—"],
	[{ error: "Unauthorized" }, 401, "—"],
	[{ error: "Verification failed" }, 403, "—"],
])("legacy visitor fallback validates %j (HTTP %s) without invalidating the dashboard session", async (body, status, expected) => {
	const transport = createTransport(true, true, true);
	const fetcher = vi.fn(async (url: string, init?: RequestInit) =>
		new URL(url).pathname === healthPath
			? Response.json(body, { status })
			: transport(url, init),
	);
	vi.stubGlobal("fetch", fetcher);
	localStorage.setItem("jwt_token", "test-jwt");
	localStorage.setItem("turnstile_verified", "local-test-token");
	const expired = vi.fn();
	window.addEventListener("monitor:access-expired", expired);
	window.addEventListener("monitor:verification-expired", expired);
	try {
		mountVisitorProbe(`/server/${node.id}`);
		await screen.findByText(node.name);
		const count = screen.getByLabelText("在线访客");
		await waitFor(() => expect(TestSocket.connections).toHaveLength(1));
		expect(fetcher.mock.calls.some(([url]) => new URL(url).pathname === healthPath)).toBe(false);
		openVisitorSocket(TestSocket.connections[0]);
		visitorFrame(TestSocket.connections[0], { type: "hello", subscribed: node.id });
		await waitFor(() => expect(count.getAttribute("data-loading")).toBe("false"));
		expect(count.textContent).toBe(expected);
		const [, request] = fetcher.mock.calls.find(([url]) => new URL(url).pathname === healthPath)!;
		expect(request?.credentials).toBe("omit");
		expect(new Headers(request?.headers).has("Authorization")).toBe(false);
		expect(new Headers(request?.headers).has("X-Turnstile-Verified")).toBe(false);
		expect(localStorage.getItem("jwt_token")).toBe("test-jwt");
		expect(localStorage.getItem("turnstile_verified")).toBe("local-test-token");
		expect(expired).not.toHaveBeenCalled();
	} finally {
		window.removeEventListener("monitor:access-expired", expired);
		window.removeEventListener("monitor:verification-expired", expired);
	}
});

test("an empty node list displays a real zero from the fallback without a socket", async () => {
	const transport = createTransport(true, false, false, []);
	vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
		new URL(url).pathname === healthPath
			? Promise.resolve(Response.json({ ok: true, subscribers: 0, sockets: 5 }))
			: transport(url, init));
	mountVisitorProbe();
	const count = await screen.findByLabelText("在线访客");
	await waitFor(() => expect(count.textContent).toBe("0"));
	expect(TestSocket.connections).toHaveLength(0);
});

test("a failed handshake uses the reported zero and does not invent a visitor", async () => {
	const transport = createTransport(true, false, false);
	const fetcher = vi.fn((url: string, init?: RequestInit) =>
		new URL(url).pathname === healthPath
			? Promise.resolve(Response.json({ ok: true, subscribers: 0 }))
			: transport(url, init));
	vi.stubGlobal("fetch", fetcher);
	mountVisitorProbe("/server/" + node.id);
	await waitFor(() => expect(TestSocket.connections).toHaveLength(1));
	expect(fetcher.mock.calls.some(([url]) => new URL(url).pathname === healthPath)).toBe(false);
	act(() => TestSocket.connections[0].onclose?.());
	const count = screen.getByLabelText("在线访客");
	await waitFor(() => expect(count.textContent).toBe("0"));
});

test("ignores a late fallback after a live visitor frame arrives", async () => {
	const transport = createTransport(true, false, false);
	let finishStale: (value: Response) => void = () => {};
	const stale = new Promise<Response>((resolve) => { finishStale = resolve; });
	const requests: AbortSignal[] = [];
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		if (new URL(url).pathname !== healthPath) return transport(url, init);
		requests.push(init!.signal!);
		return stale;
	});
	mountVisitorProbe("/server/" + node.id);
	await waitFor(() => expect(TestSocket.connections).toHaveLength(1));
	openVisitorSocket(TestSocket.connections[0]);
	visitorFrame(TestSocket.connections[0], { type: "hello" });
	expect(requests).toHaveLength(1);
	visitorFrame(TestSocket.connections[0], { type: "visitorCount", onlineVisitors: 4 });
	const count = screen.getByLabelText("在线访客");
	expect(count.textContent).toBe("4");
	expect(requests[0].aborted).toBe(true);
	await act(async () => finishStale(Response.json({ ok: true, subscribers: 99 })));
	expect(count.textContent).toBe("4");
});

test("legacy HTTP visitor polling pauses when hidden and waits before polling on return", async () => {
	const transport = createTransport(true, false, false);
	const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	let reads = 0;
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
		new URL(url).pathname === healthPath
			? Response.json({ ok: true, subscribers: ++reads })
			: transport(url, init),
	);
	mountVisitorProbe();
	const count = await screen.findByLabelText("在线访客");
	await waitFor(() => expect(TestSocket.connections).toHaveLength(1));
	openVisitorSocket(TestSocket.connections[0]);
	visitorFrame(TestSocket.connections[0], { type: "hello" });
	await waitFor(() => expect(count.textContent).toBe("1"));
	vi.useFakeTimers();
	visibility.mockReturnValue(true);
	act(() => document.dispatchEvent(new Event("visibilitychange")));
	await act(async () => vi.advanceTimersByTimeAsync(120_000));
	expect(reads).toBe(1);
	visibility.mockReturnValue(false);
	await act(async () => document.dispatchEvent(new Event("visibilitychange")));
	expect(count.textContent).toBe("1");
	expect(reads).toBe(1);
	openVisitorSocket(TestSocket.connections[1]);
	visitorFrame(TestSocket.connections[1], { type: "hello" });
	await act(async () => {});
	expect(count.textContent).toBe("2");
	await act(async () => vi.advanceTimersByTimeAsync(59_999));
	expect(reads).toBe(2);
	await act(async () => vi.advanceTimersByTimeAsync(1));
	expect(count.textContent).toBe("3");
});

function RecoveryProbe() {
	const { lastData, connected } = useWebSocketContext();
	const server = lastData?.servers[0];
	return (
		<>
			<output aria-label="report">{server?.last_active}</output>
			<output aria-label="node and CPU">
				{server?.name} {server?.state.cpu}
			</output>
			<output aria-label="connected">{String(connected)}</output>
		</>
	);
}

test("restoring a tab reconnects despite a failed snapshot and keeps newer telemetry", async () => {
	const transport = createTransport(true, false, false);
	let requestCount = 0;
	vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
		if (new URL(input).pathname === "/api/servers") {
			requestCount++;
			if (requestCount === 2) return Response.json({}, { status: 503 });
			if (requestCount === 3)
				return Response.json({ servers: [{ ...node, name: "Renamed VPS" }] });
		}
		return transport(input, init);
	});
	const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	mount(<RecoveryProbe />);
	await screen.findByText("Demo VPS 0");
	const updated = now + 5_000;
	const message = JSON.stringify({
		type: "batchUpdate",
		updates: [
			{ serverId: node.id, samples: [{ ts: updated, data: { cpu: 42 } }] },
		],
	});
	act(() => TestSocket.connections[0].onmessage?.({ data: message }));
	await screen.findByText("Demo VPS 42", {}, { timeout: 2000 });
	visibility.mockReturnValue(true);
	act(() => document.dispatchEvent(new Event("visibilitychange")));
	visibility.mockReturnValue(false);
	act(() => document.dispatchEvent(new Event("visibilitychange")));
	expect(TestSocket.connections).toHaveLength(2);
	expect(screen.getByLabelText("connected").textContent).toBe("false");
	act(() => TestSocket.connections[1].onopen?.());
	expect(screen.getByLabelText("connected").textContent).toBe("true");
	await screen.findByText("Renamed VPS 42", {}, { timeout: 2000 });
	expect(screen.getByLabelText("report").textContent).toBe(
		new Date(updated).toISOString(),
	);
	expect(TestSocket.connections).toHaveLength(2);
});

test.each([
	["/", "all"],
	[`/server/${node.id}`, node.id],
])("a socket on %s resubscribes after missing two pings", async (entry, scope) => {
	vi.stubGlobal("fetch", createTransport(true, false, false));
	mount(<RecoveryProbe />, entry);
	await screen.findByText("Demo VPS 0");
	vi.useFakeTimers();
	const subscription = JSON.stringify({
		type: "subscribe",
		scope,
		ids: [node.id],
	});
	const socket = TestSocket.connections[0];
	act(() => socket.onopen?.());
	expect(socket.send).toHaveBeenNthCalledWith(1, subscription);
	act(() => vi.advanceTimersByTime(20_000));
	act(() => socket.onmessage?.({ data: '{"type":"pong"}' }));
	act(() => vi.advanceTimersByTime(40_000));
	expect(socket.close).not.toHaveBeenCalled();
	act(() => vi.advanceTimersByTime(21_000));
	expect(socket.close).toHaveBeenCalledOnce();
	expect(TestSocket.connections).toHaveLength(2);
	expect(screen.getByLabelText("connected").textContent).toBe("false");
	const replacement = TestSocket.connections[1];
	await act(async () => replacement.onopen?.());
	expect(replacement.send).toHaveBeenCalledExactlyOnceWith(subscription);
});

test("detail renders the flag before the node name without a region row", async () => {
	vi.stubGlobal("fetch", createTransport(true, false, false));
	mount(<ServerDetailOverview server_id={node.id} />, `/server/${node.id}`);

	const heading = await screen.findByRole("button", { name: node.name });
	const flag = heading.querySelector('img[src="/flags/us.svg"]');
	expect(flag?.nextElementSibling?.textContent).toBe(node.name);
	expect(screen.queryByText("serverDetail.region")).toBeNull();
});

test.each([
	["Debian GNU/Linux 12 (bookworm)", "amd64", "v1.1.4", "Debian 12 · amd64 · Agent\u00a0v1.1.4"],
	["Linux", "aarch64", "", "Linux · aarch64"],
	["ExampleOS 4", "", "v2.0", "ExampleOS 4 · Agent\u00a0v2.0"],
	["", "amd64", "", "amd64"],
	["", " ", " ", "serverDetail.notReported"],
])(
	"detail keeps all reported system values on one text line (%s, %s, %s)",
	async (os, arch, agent_version, expected) => {
		const transport = createTransport(true, false, false);
		vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
			new URL(url).pathname === "/api/server"
				? Response.json({ ...node, os, arch, kernel_version: "6.1-debian", agent_version })
				: transport(url, init),
		);
		mount(<ServerDetailOverview server_id={node.id} />, `/server/${node.id}`);
		const row = (await screen.findByText("serverDetail.system")).nextElementSibling!;
		expect(row.textContent).toBe(expected);
		expect(row.children).toHaveLength(1);
		expect(row.firstElementChild?.getAttribute("title")).toBe(expected);
		expect(row.firstElementChild?.classList.contains("truncate")).toBe(true);
		expect(row.querySelector("img, svg")).toBeNull();
	},
);

test("both dashboard layouts put the Debian logo beside its name below the system label", async () => {
	vi.stubGlobal("FixedTopServerName", true);
	vi.stubGlobal("fetch", createTransport(true, false, false, [{ ...node, os: "Debian GNU/Linux 13 (trixie)" }]));
	mount(<QuotaCards />);
	const labels = await screen.findAllByText("serverCard.system");
	expect(labels).toHaveLength(2);
	for (const label of labels) {
		const value = label.nextElementSibling!;
		const logo = value.querySelector('img[src*="os-debian"]');
		expect(label.querySelector("img")).toBeNull();
		expect(logo).not.toBeNull();
		expect(logo?.nextElementSibling?.textContent).toBe("Debian");
		expect(logo?.nextElementSibling?.getAttribute("title")).toBe("Debian GNU/Linux 13 (trixie)");
	}
});

test("the memory chart keeps Swap visible across historical periods", async () => {
	const fetcher = createTransport(true, false, true);
	vi.stubGlobal("fetch", fetcher);
	mount(<ServerDetailChart server_id={node.id} />, `/server/${node.id}`);
	await screen.findByText("serverDetailChart.swap");
	for (const [period, hours] of [
		["1d", "24"],
		["7d", "168"],
		["30d", "720"],
	]) {
		act(() =>
			fireEvent.click(screen.getByText(`serverDetailChart.period${period}`)),
		);
		await waitFor(() =>
			expect(
				fetcher.mock.calls.some(
					([value]) => new URL(value).searchParams.get("hours") === hours,
				),
			).toBe(true),
		);
		expect(screen.getByText("serverDetailChart.swap")).toBeTruthy();
	}
});

test("historical Swap uses each sample's capacity and preserves unreported gaps", () => {
	const rows = [
		{ timestamp: now, swap_total: 512, swap_used: 256 },
		{ timestamp: now + 1000, swap_total: 1024, swap_used: 256 },
		{ timestamp: now + 2000, swap_total: 0, swap_used: 0 },
		{ timestamp: now + 3000 },
	];
	expect(projectMetric(rows, "swap_percent")).toEqual([
		{ ts: now, value: 50 },
		{ ts: now + 1000, value: 25 },
		{ ts: now + 2000, value: 0 },
	]);
});

function QuotaCards() {
	const { lastData } = useWebSocketContext();
	if (!lastData) return null;
	return lastData.servers.map((server) => (
		<section key={server.id} aria-label={server.name}>
			<ServerCard now={lastData.now} serverInfo={server} />
			<ServerCardInline now={lastData.now} serverInfo={server} />
		</section>
	));
}

test.each([
	[true, true],
	[false, true],
	[true, false],
	[false, false],
])("dashboard billing obeys show_price=%s and show_expire=%s", async (showPrice, showExpiry) => {
	const billingNode = {
		...node,
		price: "12.50",
		currency: "$",
		billing_cycle: "quarter",
		expire_date: "2099-04-30",
	};
	const emptyNode = {
		...node,
		id: "empty",
		name: "No billing",
		price: "",
		expire_date: "",
	};
	vi.stubGlobal(
		"fetch",
		createTransport(true, false, false, [billingNode, emptyNode], undefined, {
			show_price: showPrice,
			show_expire: showExpiry,
		}),
	);
	mount(<QuotaCards />);
	await screen.findByRole("region", { name: billingNode.name });
	expect(screen.queryAllByText(/\$12\.50/).length > 0).toBe(showPrice);
	expect(screen.queryAllByText(billingNode.expire_date).length > 0).toBe(
		showExpiry,
	);
	expect(
		screen.queryAllByRole("progressbar", { name: "billingInfo.remaining" })
			.length > 0,
	).toBe(showExpiry);
	expect(
		screen.getByRole("region", { name: emptyNode.name }).querySelector("time"),
	).toBeNull();
});

test("precise expired dates do not add a visible line to dashboard cards", async () => {
	const expired = new Date(now - 10 * 86_400_000);
	const expiredNode = {
		...node,
		expire_date: expired.toISOString().slice(0, 10),
		expire_at_ms: expired.getTime(),
		expire_timezone: "Asia/Shanghai",
	};
	vi.stubGlobal("fetch", createTransport(true, false, false, [expiredNode], undefined, {
		show_expire: true,
	}));
	mount(<QuotaCards />);
	const region = await screen.findByRole("region", { name: node.name });
	const times = region.querySelectorAll("time.sr-only");
	expect(times).toHaveLength(2);
	for (const time of times) {
		expect(time.getAttribute("datetime")).toBe(expired.toISOString());
	}
	expect(screen.getAllByText(/billingInfo.expired:/)).toHaveLength(2);
	expect(screen.queryByRole("progressbar", { name: "billingInfo.remaining" })).toBeNull();
});

test.each([true, false])("node detail hides expiry and retains hardware details when present (%s)", async (hasGpu) => {
	const expired = new Date("2026-12-02T02:20:33.000Z");
	const detail = {
		...node,
		expire_date: "2026-12-02",
		expire_at_ms: expired.getTime(),
		expire_timezone: "Asia/Shanghai",
		...(hasGpu ? { gpu_info: [{ name: "Demo GPU" }] } : {}),
	};
	const transport = createTransport(true, false, false);
	vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
		new URL(url).pathname === "/api/server" ? Response.json(detail) : transport(url, init),
	);
	const { container } = mount(<ServerDetailOverview server_id={node.id} />, `/server/${node.id}`);
	await screen.findByRole("button", { name: node.name });
	expect(screen.queryByText("publicNotice.detailExpiryDate")).toBeNull();
	expect(container.querySelector(`time[datetime="${expired.toISOString()}"]`)).toBeNull();
	expect(container.querySelectorAll("dl")).toHaveLength(hasGpu ? 2 : 1);
	expect(!!screen.queryByText("Demo GPU")).toBe(hasGpu);
});

const quotaNode = {
	...node,
	traffic_limit: "1",
	net_rx_monthly: 256 * 1024 ** 2,
	net_tx_monthly: 512 * 1024 ** 2,
	net_rx: 10 * 1024 ** 3,
	net_tx: 20 * 1024 ** 3,
};

test.each([
	true,
	false,
])("sleep preserves server cards while recovering, agent reports in time=%s", async (reportsInTime) => {
	vi.stubGlobal(
		"fetch",
		createTransport(true, false, false, [quotaNode], true),
	);
	const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	mount(<QuotaCards />);
	const bars = await screen.findAllByRole("progressbar", {
		name: "trafficQuota.label",
	});
	expect(bars).toHaveLength(2);
	vi.useFakeTimers();
	visibility.mockReturnValue(true);
	act(() => document.dispatchEvent(new Event("visibilitychange")));
	vi.setSystemTime(now + 6 * 60_000);
	visibility.mockReturnValue(false);
	await act(async () => document.dispatchEvent(new Event("visibilitychange")));
	expect(
		screen.getAllByRole("progressbar", { name: "trafficQuota.label" }),
	).toEqual(bars);
	const socket = TestSocket.connections[1];
	act(() => socket.onopen?.());
	if (!reportsInTime) {
		act(() => vi.advanceTimersByTime(15_000));
		expect(
			screen.queryByRole("progressbar", { name: "trafficQuota.label" }),
		).toBeNull();
		expect(screen.queryByText("CPU")).toBeNull();
	}

	act(() =>
		socket.onmessage?.({
			data: JSON.stringify({
				type: "batchUpdate",
				updates: [
					{
						serverId: node.id,
						samples: [{ ts: Date.now(), data: { cpu: 42 } }],
					},
				],
			}),
		}),
	);
	act(() => vi.advanceTimersByTime(1000));
	if (reportsInTime) act(() => vi.advanceTimersByTime(15_000));
	const updatedBars = screen.getAllByRole("progressbar", {
		name: "trafficQuota.label",
	});
	expect(updatedBars).toHaveLength(2);
	if (reportsInTime) expect(updatedBars).toEqual(bars);
});

test.each([
	undefined,
	false,
])("dashboard quota is hidden when the backend switch is %s", async (show) => {
	vi.stubGlobal(
		"fetch",
		createTransport(true, false, false, [quotaNode], show),
	);
	mount(<QuotaCards />);
	await screen.findByRole("region", { name: node.name });
	expect(
		screen.queryByRole("progressbar", { name: "trafficQuota.label" }),
	).toBeNull();
});

test.each([
	["total", 75],
	["ul", 50],
	["dl", 25],
	["max", 50],
])("dashboard cards apply the configured quota mode %s", async (mode, percent) => {
	vi.stubGlobal(
		"fetch",
		createTransport(
			true,
			false,
			false,
			[
				{
					...quotaNode,
					traffic_calc_type: mode,
				},
				{
					...quotaNode,
					id: "unlimited",
					name: "Unlimited",
					traffic_limit: "0",
				},
			],
			true,
		),
	);
	mount(<QuotaCards />);
	const bars = await screen.findAllByRole("progressbar", {
		name: "trafficQuota.label",
	});
	expect(bars.map((bar) => bar.getAttribute("aria-valuenow"))).toEqual([
		String(percent),
		String(percent),
	]);
});

test("live quota uses monthly counters and reports overage above a full bar", async () => {
	const fetcher = createTransport(true, false, false, [quotaNode], true);
	vi.stubGlobal("fetch", fetcher);
	mount(<QuotaCards />);
	const bars = await screen.findAllByRole("progressbar", {
		name: "trafficQuota.label",
	});
	act(() =>
		TestSocket.connections[0].onmessage?.({
			data: JSON.stringify({
				type: "batchUpdate",
				updates: [
					{
						serverId: node.id,
						samples: [{ ts: now + 1, data: { net_tx_monthly: 1024 ** 3 } }],
					},
				],
			}),
		}),
	);
	await waitFor(
		() =>
			expect(bars[0].getAttribute("aria-valuetext")).toBe(
				"1.25 GiB / 1.00 GiB (125.00%)",
			),
		{ timeout: 2000 },
	);
	expect(bars[0].getAttribute("aria-valuenow")).toBe("100");
	expect(fetcher.mock.calls).toHaveLength(2);
});

function pluginTransport() {
	const transport = createTransport(true, false, true);
	const state: { enabled?: boolean; loggedIn: boolean } = {
		enabled: true,
		loggedIn: true,
	};
	const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
		const url = new URL(input);
		if (url.pathname === "/api/config")
			return Response.json({
				authorization: state.loggedIn,
				is_public: true,
				...(state.enabled === undefined
					? {}
					: {
							plugins: {
								advanced_history: {
									enabled: state.enabled,
									online_history_days: state.enabled ? [1, 7, 30] : [],
									metric_history_max_hours: state.enabled ? 720 : 168,
								},
							},
						}),
			});
		if (url.pathname === "/api/server/online-history")
			return Response.json({ error: "read failed" }, { status: 500 });
		return transport(input, init);
	});
	return { state, fetcher };
}

test.each([
	false,
	undefined,
])("disabled/older Worker (%s) retains ordinary history without exposing or fetching advanced data", async (enabled) => {
	const { state, fetcher } = pluginTransport();
	state.enabled = enabled;
	vi.stubGlobal("fetch", fetcher);
	mount(
		<Routes>
			<Route path="/server/:id" element={<ServerDetail />} />
		</Routes>,
		`/server/${node.id}`,
	);
	await screen.findByText("serverDetailChart.period7d");
	expect(screen.queryByText("tabSwitch.Online")).toBeNull();
	expect(screen.queryByText("serverDetailChart.period30d")).toBeNull();
	act(() => fireEvent.click(screen.getByText("serverDetailChart.period7d")));
	await waitFor(() =>
		expect(fetcher.mock.calls.some(([url]) => url.includes("hours=168"))).toBe(
			true,
		),
	);
	expect(
		fetcher.mock.calls.some(([url]) => /hours=720|online-history/.test(url)),
	).toBe(false);
});

test("revoking the plugin while Online is open returns to Detail without displaying an invented zero", async () => {
	vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	const { state, fetcher } = pluginTransport();
	vi.stubGlobal("fetch", fetcher);
	mount(
		<Routes>
			<Route path="/server/:id" element={<ServerDetail />} />
		</Routes>,
		`/server/${node.id}`,
	);
	const online = await screen.findByText("tabSwitch.Online");
	act(() => fireEvent.click(online));
	await screen.findByText("error.backendUnavailableTitle");
	expect(screen.queryByText("0.0%")).toBeNull();
	state.enabled = false;
	act(() => window.dispatchEvent(new Event("focus")));
	await screen.findByText("serverDetailChart.period7d");
	expect(screen.queryByText("tabSwitch.Online")).toBeNull();
	expect(screen.queryByText("error.backendUnavailableTitle")).toBeNull();
	state.enabled = true;
	act(() => window.dispatchEvent(new Event("focus")));
	await screen.findByText("tabSwitch.Online");
	expect(screen.getByText("serverDetailChart.period7d")).toBeTruthy();
});

test.each([
	"disabled",
	"logout",
])("selected month is revoked on %s and late month results cannot reappear", async (reason) => {
	vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	const { state, fetcher } = pluginTransport();
	let monthSignal: AbortSignal | null | undefined;
	let resolveMonth!: (value: Response) => void;
	const late = new Promise<Response>((resolve) => {
		resolveMonth = resolve;
	});
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		if (url.includes("hours=720")) {
			monthSignal = init?.signal;
			return late;
		}
		return fetcher(url, init);
	});
	mount(<ServerDetailChart server_id={node.id} />, `/server/${node.id}`);
	await screen.findByText("serverDetailChart.period30d");
	act(() => fireEvent.click(screen.getByText("serverDetailChart.period30d")));
	await waitFor(() => expect(monthSignal).toBeTruthy());
	if (reason === "disabled") state.enabled = false;
	else state.loggedIn = false;
	act(() => window.dispatchEvent(new Event("focus")));
	await waitFor(() =>
		expect(screen.queryByText("serverDetailChart.period30d")).toBeNull(),
	);
	expect(monthSignal?.aborted).toBe(true);
	await act(async () => resolveMonth(Response.json([node])));
	expect(fetcher.mock.calls.some(([url]) => url.includes("hours=24"))).toBe(
		true,
	);
	state.enabled = state.loggedIn = true;
	act(() => window.dispatchEvent(new Event("focus")));
	await screen.findByText("serverDetailChart.period30d");
	expect(
		screen.getByText("serverDetailChart.period1d").parentElement?.className,
	).toContain("text-foreground");
});

test.each([true, false])("network panel distinguishes observed timeouts from no history (recorded=%s)", async (recorded) => {
	const transport = createTransport(true, false, false);
	const times = Array.from({ length: 1440 }, (_, i) => now - (1439 - i) * 60_000);
	vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
		const { pathname } = new URL(input);
		if (pathname === "/api/monitor/latency") {
			const points = times.map((bucket_start) => ({ bucket_start, avg_latency_ms: null }));
			return Response.json({ id: node.id, hours: 24, bucket_seconds: 30, series: [
				{ task_id: "empty", name: "Never ran", kind: "icmp", points: [] },
				...(recorded ? [
					{ task_id: "lost", name: "Failed ICMP", kind: "icmp", points },
					{ task_id: "zero", name: "Fast TCP", kind: "tcp", points: [{ bucket_start: now, avg_latency_ms: 0 }] },
					{ task_id: "trace", name: "Stale Trace", kind: "nexttrace_tcp", latest_latency_ms: null, points },
				] : []),
			] });
		}
		if (pathname === "/api/history/all") return Response.json([]);
		const response = await transport(input, init);
		if (pathname !== "/api/config") return response;
		return Response.json({ ...await response.json(), features: { monitor_latency: true } });
	});
	mount(<ProbeNetworkChart server_id={node.id} show />, `/server/${node.id}`);
	if (!recorded) {
		await screen.findByText("monitor.noData");
	} else {
		const failed = await screen.findByRole("button", { name: /Failed ICMP/ });
		expect(failed.textContent).toContain("cfMonitor.timeout");
		expect(failed.textContent).not.toContain("100.00%");
		expect((await screen.findByRole("button", { name: /Fast TCP/ })).textContent).toContain("0.00ms");
		expect((await screen.findByRole("button", { name: /Stale Trace/ })).textContent).not.toContain("cfMonitor.timeout");
		fireEvent.click(failed);
		expect(failed.getAttribute("data-active")).toBe("true");
		expect(screen.queryByText("monitor.noData")).toBeNull();
	}
	expect(screen.queryByText("Never ran")).toBeNull();
});

test("network ranges follow capability, but normal seven-day probe history remains available", async () => {
	vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	const { state, fetcher } = pluginTransport();
	const hours: string[] = [];
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		const endpoint = new URL(url);
		if (endpoint.pathname !== "/api/history/all") return fetcher(url, init);
		hours.push(endpoint.searchParams.get("hours")!);
		return Response.json([{ ...node, ping_ct: 20, loss_ct: 0 }]);
	});
	mount(<ProbeNetworkChart server_id={node.id} show />, `/server/${node.id}`);
	const month = await screen.findByText("monitor.period30d");
	act(() => fireEvent.click(month));
	await waitFor(() => expect(hours).toContain("720"));
	state.enabled = false;
	act(() => window.dispatchEvent(new Event("focus")));
	await waitFor(() =>
		expect(screen.queryByText("monitor.period30d")).toBeNull(),
	);
	const week = await screen.findByText("monitor.period7d");
	act(() => fireEvent.click(week));
	await waitFor(() => expect(hours).toContain("168"));
	expect(hours.filter((value) => value === "720")).toHaveLength(1);
});

test.each([
	["1", true, true],
	["0", true, false],
	["1", false, false],
] as const)("saved service switch %s and plugin enabled %s only load services when allowed", async (saved, plugin, shouldFetch) => {
	const transport = createTransport(true, false, false);
	window.localStorage.setItem("showServices", saved);
	vi.spyOn(window, "scrollTo").mockImplementation(() => {});
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
	let releaseSnapshot: () => void = () => {};
	const pendingSnapshot = new Promise<void>(resolve => { releaseSnapshot = resolve; });
	const seen: string[] = [];
	vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
		const { pathname } = new URL(input);
		seen.push(pathname);
		if (pathname === "/api/servers") await pendingSnapshot;
		if (pathname === "/compat/komari/api/nodes") return Response.json({
			status:"success", data:[{name:"Early link", node:{uuid:node.id}}],
		});
		const response = await transport(input, init);
		if (pathname !== "/api/config") return response;
		const config = await response.json();
		config.plugins.service_links = { enabled:plugin };
		return Response.json(config);
	});
	mount(<SortProvider><Servers /></SortProvider>);
	await waitFor(() => expect(seen).toContain("/api/servers"));
	const calls = () => seen.filter(path => path === "/compat/komari/api/nodes").length;
	if (shouldFetch) await waitFor(() => expect(calls()).toBe(1));
	else expect(calls()).toBe(0);
	expect(screen.queryByRole("heading", {name:"Early link"})).toBeNull();
	await act(async () => releaseSnapshot());
	await screen.findByText(node.name);
	if (shouldFetch) await screen.findByRole("heading", {name:"Early link"});
	else expect(screen.queryByRole("heading", {name:"Early link"})).toBeNull();
	expect(calls()).toBe(shouldFetch ? 1 : 0);
});
