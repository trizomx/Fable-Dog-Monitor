// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import ServiceLinkCards from "@/features/servers/service-link-cards";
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
	return {...actual,CaliLinkTrafficChart:({points,restoreCurve}: {points:unknown[];restoreCurve?:boolean})=>
		<div data-testid="subscription-chart" data-count={points.length} data-restore={String(restoreCurve)} />};
});

afterEach(cleanup);
function mount(cacheLive:boolean) {
	const now=Date.now();
	const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
	fixture.history.mockResolvedValue([
		{timestamp:now-8000,net_in_speed:3,net_out_speed:5},
		{timestamp:now-4000,net_in_speed:6,net_out_speed:5},
	]);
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
