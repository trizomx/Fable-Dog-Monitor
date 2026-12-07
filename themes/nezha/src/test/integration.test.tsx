// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useNavigate, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StatusProvider } from "@/context/status-provider";
import { SiteConfigGate } from "@/context/site-config";
import { WebSocketProvider } from "@/context/websocket-provider";
import { useWebSocketContext } from "@/hooks/use-websocket-context";
import { useMetricHistory } from "@/hooks/use-metric-history";

vi.mock("@/hooks/use-theme", () => ({
	useTheme: () => ({ setTheme: vi.fn() }),
}));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		i18n: { changeLanguage: vi.fn() },
		t: (text: string) => text,
	}),
}));

const now = Date.now();
const node = {
	id: "abc-123",
	name: "Demo VPS",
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
	static connections: TestSocket[] = [];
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
				turnstile_enabled: challenge,
				turnstile_site_key: "test-key",
				verified,
				turnstile_verified: verified ? "local-test-token" : null,
			});
		}
		if (url.pathname === "/api/servers")
			return Response.json({ servers: [node] });
		if (url.pathname === "/api/server") return Response.json(node);
		if (url.pathname === "/api/history/all") return Response.json([node]);
		return Response.json({ error: "unexpected request" }, { status: 400 });
	});
}

function mount(children: React.ReactNode, entry = "/") {
	return render(
		<QueryClientProvider client={new QueryClient()}>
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
	window.localStorage.clear();
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	Object.defineProperty(window, "turnstile", {
		configurable: true,
		value: undefined,
	});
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
		"/api/servers",
	]);
});
