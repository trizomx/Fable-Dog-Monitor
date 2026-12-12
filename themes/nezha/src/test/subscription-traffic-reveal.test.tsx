// @vitest-environment jsdom
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import ServiceLinkCards from "@/features/servers/service-link-cards";
import type { TrafficSample } from "@/lib/link-traffic-feed";
import type { NezhaServer } from "@/types/nezha-api";

const fixture = vi.hoisted(() => ({
	node:"10000000-0000-4000-8000-000000000001", id:"p_"+"a".repeat(32),
	origin:"https://fable.fixture.test", history:vi.fn(),
}));
vi.mock("@/context/site-config",()=>({useSiteConfig:()=>({authorization:false,historySession:1})}));
vi.mock("react-i18next",()=>({useTranslation:()=>({t:(x:string)=>x})}));
vi.mock("@/lib/monitor-api",()=>({
	monitorOrigin:fixture.origin, fetchLinkTrafficHistory:fixture.history,
	fetchServiceLinks:async()=>[{kind:"subscription",id:fixture.id,name:"Subscription",
		subscription:{available:false},serviceNodeIds:[fixture.node],allowPartialOnline:false}],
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
});
function mount(cacheLive:boolean, cacheHistory = false) {
	const now=Date.now();
	const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
	const history = [
		{timestamp:now-8000,net_in_speed:3,net_out_speed:5},
		{timestamp:now-4000,net_in_speed:6,net_out_speed:5},
	];
	fixture.history.mockResolvedValue(history);
	if(cacheHistory) client.setQueryData(["link-traffic-history",fixture.origin,false,1,fixture.node],history);
	if(cacheLive)client.setQueryData(["subscription-traffic",fixture.origin,false,1,fixture.id,false,fixture.node],[
		{at:new Date(now-3000).toISOString(),speed:9},{at:new Date(now-2000).toISOString(),speed:7},
	]);
	const servers=[{id:fixture.node,name:"Test",online:true,last_active:new Date(now-1000).toISOString(),
		state:{net_out_speed:4,net_in_speed:6}} as NezhaServer];
	render(<QueryClientProvider client={client}><ServiceLinkCards servers={servers}/></QueryClientProvider>);
}
test("fresh load replays the original collapse with prefetched traffic points",async()=>{
	mount(false);
	const chart=await screen.findByTestId("subscription-chart");
	expect(fixture.history).toHaveBeenCalledWith(fixture.node,expect.any(AbortSignal));
	expect(Number(chart.getAttribute("data-count"))).toBeGreaterThanOrEqual(2);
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
