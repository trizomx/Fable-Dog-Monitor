// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import type { LivelineProps } from "liveline";
import { afterEach, expect, test, vi } from "vitest";
import { WebSocketContext, type WebSocketContextType } from "@/context/websocket-context";
import { CaliLinkTrafficChart } from "@/features/servers/cali-link-traffic-chart";
import { createLinkCollapseGroup, LinkCollapseGroup } from "@/features/servers/link-collapse-group";
import type { NezhaServer } from "@/types/nezha-api";

const draw = vi.hoisted(() => vi.fn<(props: LivelineProps) => void>());
vi.mock("liveline", () => ({
	Liveline: (props: LivelineProps) => { draw(props); return <canvas data-wave={props.loading} data-count={props.data.length} data-instant={props.instantReveal} />; },
}));
const now = 1_800_000_000_000;
const point = (timestamp: number, speed = 125_000) => ({ at: new Date(timestamp).toISOString(), speed });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const latest = () => draw.mock.lastCall![0];

function init(reduced = false) {
	vi.useFakeTimers({ now });
	vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	vi.stubGlobal("matchMedia", () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));
	return new QueryClient();
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	draw.mockClear();
});

test.each([false, true])("keeps the same canvas and switches to the actual loading wave during a gap (reduced=%s)", async reduced => {
	const client = init(reduced);
	const chart = (t: number) => <QueryClientProvider client={client}><CaliLinkTrafficChart
		label="traffic" points={[point(t - 3000), point(t)]}/>
	</QueryClientProvider>;
	const ui = render(chart(now));
	await tick(600);
	const canvas = ui.container.querySelector("canvas");
	expect(latest().data).toHaveLength(2);
	expect(latest().loading).toBe(false);
	// No parent updates: the previous viewport must expire by itself.
	await tick(29_005);
	expect(latest().loading).toBe(true);
	expect(latest().data).toHaveLength(0);
	expect(latest().instantReveal).toBe(false);
	// Immediate recovery can redirect the native morph even before it finishes.
	ui.rerender(chart(Date.now()));
	expect(latest().loading).toBe(false);
	expect(latest().data).toHaveLength(2);
	if (!reduced) expect(latest().instantReveal).toBe(false);
	expect(ui.container.querySelector("canvas")).toBe(canvas);
});

test("route return freezes the old viewport without changing any sample times; denying reuse goes to the wave", async () => {
	const client = init();
	client.setQueryData(["halo-plot", "same-scope"], [point(now - 360_000), point(now - 357_000)]);
	const context: WebSocketContextType = {
		homeSnapshotPending: true,
		lastData: null, visitorFeed: "waiting", connected: false, messageHistory: [],
		reconnect() {}, loadError: null, subscribeLinkTraffic: () => () => {},
	};
	const member = { online: true } as NezhaServer;
	const chart = (holdCachedPlot: boolean) => <QueryClientProvider client={client}>
		<WebSocketContext.Provider value={context}><CaliLinkTrafficChart label="traffic"
			holdCachedPlot={holdCachedPlot} displayScope="same-scope" haloMembers={[member]} points={[]}/>
		</WebSocketContext.Provider>
	</QueryClientProvider>;
	const ui = render(chart(true));
	expect(latest().frozenTime).toBe((now - 357_000) / 1000);
	expect(latest().data.map(p => p.time)).toEqual([(now - 360_000) / 1000, (now - 357_000) / 1000]);
	expect(latest().loading).toBe(false);
	ui.rerender(chart(false));
	expect(latest().frozenTime).toBeUndefined();
	expect(latest().loading).toBe(true);
	expect(latest().data).toHaveLength(0);
});

test("a peer missing the bounded group reveal draws its first traffic without replaying cold collapse", async () => {
	const client = init();
	const group = createLinkCollapseGroup();
	const chart = (b: ReturnType<typeof point>[]) => <QueryClientProvider client={client}>
		<LinkCollapseGroup.Provider value={group}>
			<CaliLinkTrafficChart label="first" points={[point(now - 3000),point(now)]}/>
			<CaliLinkTrafficChart label="second" points={b}/>
		</LinkCollapseGroup.Provider>
	</QueryClientProvider>;
	const ui = render(chart([]));
	await tick(1_500);
	const [first, second] = Array.from(ui.container.querySelectorAll("canvas"));
	expect(first.dataset.wave).toBe("false");
	expect(second.dataset.wave).toBe("true");
	ui.rerender(chart([point(now - 2000),point(now)]));
	expect(second.dataset.wave).toBe("false");
	expect(second.dataset.instant).toBe("true");
	expect(Array.from(ui.container.querySelectorAll("canvas"))[1]).toBe(second);
});
