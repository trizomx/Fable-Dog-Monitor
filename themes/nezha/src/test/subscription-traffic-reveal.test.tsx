// @vitest-environment jsdom
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import ServiceLinkCards from "@/features/servers/service-link-cards";
import { useServiceLinks } from "@/features/servers/use-service-links";
import type { StandaloneSubscriptionLink } from "@/lib/monitor-api";
import type { TrafficSample } from "@/lib/link-traffic-feed";
import type { NezhaServer } from "@/types/nezha-api";

const fixture = vi.hoisted(() => ({
	node:"10000000-0000-4000-8000-000000000001", id:"p_"+"a".repeat(32),
	origin:"https://fable.fixture.test", history:vi.fn(), links:vi.fn(), session:1, authorization:false,
}));
vi.mock("@/context/site-config",()=>({useSiteConfig:()=>({authorization:fixture.authorization,historySession:fixture.session})}));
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
	fixture.session=1;
	fixture.authorization=false;
});
function subscription(incomplete = false): StandaloneSubscriptionLink {
	return {
		kind:"subscription",id:fixture.id,name:"Subscription",serviceNodeIds:[fixture.node],allowPartialOnline:false,
		subscription:{available:true,incomplete,approximate:true,quota:100,remaining:80},
	};
}
function Cards({servers}: {servers: NezhaServer[]}) {
	const query = useServiceLinks(true);
	return <ServiceLinkCards servers={servers} query={query} />;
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
	const page = (nodes: NezhaServer[]) => <QueryClientProvider client={client}><Cards servers={nodes}/></QueryClientProvider>;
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

test("an incomplete quota uses the plain remaining tooltip without remounting the chart", async()=>{
	const {client}=mount(false);
	const chart=await screen.findByTestId("subscription-chart");
	fixture.links.mockResolvedValue([subscription(true)]);
	await act(async()=>{ await client.invalidateQueries({queryKey:["service-links"]}); });
	await waitFor(()=>expect(screen.getByText(/^≈/)).toBeTruthy());
	expect(screen.getByTitle("serviceLinks.remaining")).toBeTruthy();
	expect(screen.queryByTitle("serviceLinks.subscription.incomplete")).toBeNull();
	expect(screen.queryByTitle("serviceLinks.subscription.approximate")).toBeNull();
	expect(screen.getByTestId("subscription-chart")).toBe(chart);
});

test("holds both numbers through an incomplete upload/download report without feeding the chart", async () => {
	const { server, rerenderNodes } = mount(false);
	const at=Date.parse(server.last_active);
	const chart=await screen.findByTestId("subscription-chart");
	rerenderNodes([{...server,trafficReports:[{at,rates:{up:250_000,down:500_000}}]}]);
	await screen.findByText("2.00");
	expect(screen.getByText("4.00")).toBeTruthy();
	rerenderNodes([{...server,trafficReports:[{at:at+10,rates:null}]}]);
	expect(screen.getByText("2.00")).toBeTruthy();
	expect(screen.getByText("4.00")).toBeTruthy();
	expect(screen.getByTestId("subscription-chart")).toBe(chart);
	expect(chart.getAttribute("data-speeds")?.split(",").filter(p=>p==="750000")).toHaveLength(1);
	rerenderNodes([{...server,trafficReports:[{at:at+20,rates:{up:0,down:0}}]}]);
	expect(screen.getAllByText("0.00")).toHaveLength(2);
});

test("confirmed offline clears both numbers and old replay cannot repopulate them", async () => {
	const { server, rerenderNodes }=mount(false);
	const at=Date.parse(server.last_active);
	await screen.findByTestId("subscription-chart");
	const connected={...server,trafficReports:[{at,rates:{up:250_000,down:500_000}}]};
	rerenderNodes([connected]);
	expect(screen.getByText("4.00")).toBeTruthy();
	rerenderNodes([{...connected,online:false}]);
	expect(screen.queryByText("4.00")).toBeNull();
	expect(screen.getByText("serviceLinks.status.offline")).toBeTruthy();
	rerenderNodes([connected]);
	expect(screen.queryByText("4.00")).toBeNull();
	expect(screen.getAllByText("serviceLinks.awaitingRate")).toHaveLength(2);
	rerenderNodes([{...connected,trafficReports:[{at:at+20,rates:{up:125_000,down:375_000}}]}]);
	expect(screen.getByText("3.00")).toBeTruthy();
});

test("neutral startup and authorization/member changes do not show a former pair", async () => {
	const { client, server, rerenderNodes }=mount(false);
	const at=Date.parse(server.last_active);
	await screen.findByTestId("subscription-chart");
	const invalid={...server,trafficReports:[{at,rates:null}]};
	rerenderNodes([invalid]);
	rerenderNodes([{...server,trafficReports:[{at:at+1,rates:{up:250_000,down:500_000}}]}]);
	expect(screen.getByText("4.00")).toBeTruthy();

	// The authorized member disappearing clears an already retained pair.
	rerenderNodes([]);
	expect(screen.queryByText("4.00")).toBeNull();
	expect(screen.getAllByText("serviceLinks.awaitingRate")).toHaveLength(2);
	rerenderNodes([invalid]);
	expect(screen.getAllByText("serviceLinks.awaitingRate")).toHaveLength(2);
	rerenderNodes([{...server,trafficReports:[{at:at+2,rates:{up:250_000,down:500_000}}]}]);
	expect(screen.getByText("4.00")).toBeTruthy();

	fixture.session=2;
	fixture.authorization=true;
	rerenderNodes([invalid]);
	await waitFor(()=>expect(screen.getAllByText("serviceLinks.awaitingRate")).toHaveLength(2));
	expect(screen.queryByText("4.00")).toBeNull();
	fixture.links.mockResolvedValue([{...subscription(), serviceNodeIds:["replacement"]}]);
	await act(async()=>{ await client.invalidateQueries({queryKey:["service-links"]}); });
	await waitFor(()=>expect(screen.getAllByText("serviceLinks.awaitingRate")).toHaveLength(2));
	expect(screen.queryByText("4.00")).toBeNull();
});
