// @vitest-environment jsdom
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import ServiceLinkCards from "@/features/servers/service-link-cards";
import type { StandaloneSubscriptionLink } from "@/lib/monitor-api";
import type { TrafficSample } from "@/lib/link-traffic-feed";
import type { NezhaServer } from "@/types/nezha-api";

const fixture = vi.hoisted(() => ({
	node:"10000000-0000-4000-8000-000000000001", id:"p_"+"a".repeat(32),
	origin:"https://fable.fixture.test", history:vi.fn(), links:vi.fn(),
}));
vi.mock("@/context/site-config",()=>({useSiteConfig:()=>({authorization:false,historySession:1})}));
vi.mock("react-i18next",()=>({useTranslation:()=>({t:(x:string)=>x})}));
vi.mock("@/lib/monitor-api",()=>({
	monitorOrigin:fixture.origin, fetchLinkTrafficHistory:fixture.history,
	fetchServiceLinks:fixture.links,
}));
vi.mock("@/features/servers/cali-link-traffic-chart",async importOriginal=>{
	const actual=await importOriginal<typeof import("@/features/servers/cali-link-traffic-chart")>();
	return {...actual,CaliLinkTrafficChart:({points,restoreCurve}: {points:TrafficSample[];restoreCurve?:boolean})=>
		<div data-testid="subscription-chart" data-count={points.length} data-speeds={points.map(p=>p.speed).join(",")} data-restore={String(restoreCurve)} />};
});

afterEach(() => {
	cleanup();
	focusManager.setFocused(undefined);
	vi.restoreAllMocks();
	fixture.history.mockReset();
	fixture.links.mockReset();
});
function subscription(incomplete = false): StandaloneSubscriptionLink {
	return {
		kind:"subscription",id:fixture.id,name:"Subscription",serviceNodeIds:[fixture.node],allowPartialOnline:false,
		subscription:{available:true,incomplete,approximate:true,quota:100,remaining:80},
	};
}
function mount(cacheLive:boolean, cacheHistory = false) {
	const now=Date.now();
	const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
	const history = [
		{timestamp:now-8000,net_in_speed:3,net_out_speed:5},
		{timestamp:now-4000,net_in_speed:6,net_out_speed:5},
	];
	fixture.history.mockResolvedValue(history);
	fixture.links.mockResolvedValue([subscription()]);
	if(cacheHistory) client.setQueryData(["link-traffic-history",fixture.origin,false,1,fixture.node],history);
	if(cacheLive)client.setQueryData(["subscription-traffic",fixture.origin,false,1,fixture.id,false,fixture.node],[
		{at:new Date(now-3000).toISOString(),speed:9},{at:new Date(now-2000).toISOString(),speed:7},
	]);
	const servers=[{id:fixture.node,name:"Test",online:true,last_active:new Date(now-1000).toISOString(),
		state:{net_out_speed:4,net_in_speed:6}} as NezhaServer];
	const page = (nodes: NezhaServer[]) => <QueryClientProvider client={client}><ServiceLinkCards servers={nodes}/></QueryClientProvider>;
	const {rerender}=render(page(servers));
	return {client, server:servers[0], rerenderNodes:(nodes:NezhaServer[])=>rerender(page(nodes))};
}
test("fresh load replays the original collapse with prefetched traffic points",async()=>{
	mount(false);
	const chart=await screen.findByTestId("subscription-chart");
	expect(fixture.history).toHaveBeenCalledWith(fixture.node,expect.any(AbortSignal));
	await waitFor(()=>expect(Number(chart.getAttribute("data-count"))).toBeGreaterThanOrEqual(2));
	expect(chart.getAttribute("data-restore")).toBe("false");
});
test("returning to a buffered curve does not replay the collapse",async()=>{
	mount(true);
	expect((await screen.findByTestId("subscription-chart")).getAttribute("data-restore")).toBe("true");
});

test("returning to cached history without live samples also restores the curve", async()=>{
	mount(false, true);
	expect((await screen.findByTestId("subscription-chart")).getAttribute("data-restore")).toBe("true");
});
test.each([
	[240_000, "10,15,18"],
	[720_000, "15,18"],
])("refreshes recent history after %i ms away without remounting the chart", async(delay, expected)=>{
	const now=Date.now();
	const clock=vi.spyOn(Date,"now").mockReturnValue(now);
	mount(false);
	await waitFor(()=>expect(screen.getByTestId("subscription-chart").getAttribute("data-speeds")).toBe("8,11,10"));
	const chart=screen.getByTestId("subscription-chart");
	const resumed=now+delay;
	clock.mockReturnValue(resumed);
	fixture.history.mockResolvedValue([
		{timestamp:now-1000,net_in_speed:90,net_out_speed:1},
		{timestamp:resumed-8000,net_in_speed:10,net_out_speed:5},
		{timestamp:resumed-4000,net_in_speed:12,net_out_speed:6},
	]);
	act(()=>focusManager.setFocused(false));
	act(()=>focusManager.setFocused(true));
	await waitFor(()=>expect(screen.getByTestId("subscription-chart").getAttribute("data-speeds")).toBe(expected));
	expect(screen.getByTestId("subscription-chart")).toBe(chart);
	expect(fixture.history).toHaveBeenCalledTimes(2);
});

test("a temporary foreground reporting gap does not remount an established curve", async()=>{
	const {server,rerenderNodes}=mount(false);
	await waitFor(()=>expect(screen.getByTestId("subscription-chart").getAttribute("data-speeds")).toBe("8,11,10"));
	const chart=screen.getByTestId("subscription-chart");
	rerenderNodes([{...server,online:false}]);
	expect(chart.closest("[hidden]")).not.toBeNull();
	rerenderNodes([server]);
	expect(screen.getByTestId("subscription-chart")).toBe(chart);
	expect(chart.closest("[hidden]")).toBeNull();
	expect(chart.getAttribute("data-speeds")).toBe("8,11,10");
});

test("a refreshed quota warning is independent of the established chart", async()=>{
	const {client}=mount(false);
	const chart=await screen.findByTestId("subscription-chart");
	fixture.links.mockResolvedValue([subscription(true)]);
	await act(async()=>{ await client.invalidateQueries({queryKey:["service-links"]}); });
	await waitFor(()=>expect(screen.getByTitle("serviceLinks.subscription.incomplete")).toBeTruthy());
	expect(screen.getByTestId("subscription-chart")).toBe(chart);
});

function changeVisibility(hidden: boolean) {
	vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
	act(() => document.dispatchEvent(new Event("visibilitychange")));
}

test("resuming a suspended tab covers the page once and holds the last readout until a real report", async () => {
	const now = Date.now();
	const clock = vi.spyOn(Date, "now").mockReturnValue(now);
	const { server, rerenderNodes } = mount(false);
	const initial = { ...server, state: { ...server.state, net_out_speed: 125_000, net_in_speed: 375_000 } };
	rerenderNodes([initial]);
	await waitFor(() => expect(screen.getByText("3.00")).toBeTruthy());
	const chart = screen.getByTestId("subscription-chart");
	const oldSpeeds = chart.getAttribute("data-speeds");
	const route = location.href;

	changeVisibility(true);
	clock.mockReturnValue(now + 15 * 60_000);
	changeVisibility(false);
	expect(screen.getByRole("status").textContent).toBe("refreshing");
	expect(document.body.querySelectorAll(".link-resume-flash")).toHaveLength(1);
	expect(screen.getByText("3.00")).toBeTruthy();
	expect(chart.closest("[hidden]")).toBeNull();
	expect(chart.getAttribute("data-speeds")).toBe(oldSpeeds);

	const resumed = Date.now();
	rerenderNodes([{ ...initial, last_active: new Date(resumed).toISOString(),
		state: { ...initial.state, net_out_speed: 250_000, net_in_speed: 500_000 } }]);
	expect(screen.getByText("4.00")).toBeTruthy();
	expect(screen.getByText("refreshing")).toBeTruthy();
	expect(chart.getAttribute("data-speeds")).toBe(oldSpeeds);
	clock.mockReturnValue(resumed + 2_000);
	rerenderNodes([{ ...initial, last_active: new Date(resumed + 2_000).toISOString(),
		state: { ...initial.state, net_out_speed: 250_000, net_in_speed: 550_000 } }]);
	expect(screen.queryByText("refreshing")).toBeNull();
	expect(screen.getByTestId("subscription-chart")).toBe(chart);
	expect(chart.getAttribute("data-speeds")).toBe("750000,800000");
	expect(location.href).toBe(route);
});

test.each(["offline", "missing", "timeout"] as const)(
	"stops holding old figures when recovery ends as %s",
	async (end) => {
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		const { server, rerenderNodes } = mount(false);
		await screen.findByTestId("subscription-chart");
		changeVisibility(true);
		clock.mockReturnValue(now + 270_000);
		changeVisibility(false);
		expect(screen.getByText("refreshing")).toBeTruthy();
		if (end === "offline") rerenderNodes([{ ...server, online: false }]);
		else if (end === "missing") rerenderNodes([]);
		else {
			clock.mockReturnValue(now + 283_000);
			rerenderNodes([server]);
		}
		expect(screen.queryByText("refreshing")).toBeNull();
		expect(document.querySelector(".link-metrics")?.textContent?.match(/—/g)).toHaveLength(2);
	},
);

test("a short tab switch does not simulate a reload", async () => {
	const now = Date.now();
	const clock = vi.spyOn(Date, "now").mockReturnValue(now);
	mount(false);
	await screen.findByTestId("subscription-chart");
	changeVisibility(true);
	clock.mockReturnValue(now + 2_000);
	changeVisibility(false);
	expect(screen.queryByText("refreshing")).toBeNull();
});
