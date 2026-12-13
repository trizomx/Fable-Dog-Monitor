// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useServiceLinks, useServiceLinksPolicy } from "@/features/servers/use-service-links";

const { fetchLinks, policy } = vi.hoisted(() => ({fetchLinks:vi.fn(), policy: { enabled: true }}));
vi.mock("@/context/site-config", () => ({useSiteConfig:() => ({authorization:false, historySession:1, plugins: {service_links: {enabled: policy.enabled}}})}));
vi.mock("@/lib/monitor-api", () => ({monitorOrigin:"https://fixture.test", fetchServiceLinks: fetchLinks}));

beforeEach(() => {
	policy.enabled = true;
	vi.useFakeTimers();
	vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	fetchLinks.mockResolvedValue([]);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.useRealTimers();
	fetchLinks.mockReset();
});

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const noChunk = () => Promise.resolve(undefined);
function mount(client = new QueryClient(), trackPolicy = false) {
	function Policy() {
		useServiceLinksPolicy();
		return null;
	}
	return renderHook(({on, warm}) => useServiceLinks(on, warm, noChunk), {
		initialProps: {on:false, warm:true},
		wrapper: ({children}: {children: ReactNode}) =>
			<QueryClientProvider client={client}>{trackPolicy && <Policy />}{children}</QueryClientProvider>,
	});
}

test("settled warmup is reused on first click and doesn't poll while closed", async () => {
	const view = mount();
	await tick(349);
	expect(fetchLinks).not.toHaveBeenCalled();
	await tick(10);
	expect(fetchLinks).toHaveBeenCalledTimes(1);
	view.rerender({on:true, warm:true});
	await tick(100);
	expect(view.result.current.data).toEqual([]);
	expect(fetchLinks).toHaveBeenCalledTimes(1);
	view.rerender({on:false, warm:true});
	await tick(120_000);
	expect(fetchLinks).toHaveBeenCalledTimes(1);
});

test("a click during the warm request joins it, and a click before it cancels the timer", async () => {
	const view = mount();
	let finish = () => {};
	fetchLinks.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([]); }));
	await tick(360);
	view.rerender({on:true, warm:true});
	await tick(20);
	expect(fetchLinks).toHaveBeenCalledTimes(1);
	finish();
	await tick(10);
	expect(view.result.current.data).toEqual([]);
	view.unmount();

	const immediate = mount();
	immediate.rerender({on:true, warm:true});
	await tick(500);
	expect(fetchLinks).toHaveBeenCalledTimes(2);
});

test("one speculative request is adopted after a route remount", async () => {
	const client = new QueryClient();
	const view = mount(client);
	await tick(360);
	expect(fetchLinks).toHaveBeenCalledTimes(1);
	view.unmount();
	client.removeQueries();
	const back = mount(client);
	await tick(400);
	expect(fetchLinks).toHaveBeenCalledTimes(1);
	back.rerender({on:true,warm:true});
	await tick(20);
	expect(back.result.current.data).toEqual([]);
	expect(fetchLinks).toHaveBeenCalledTimes(1);
});

test("warm results older than thirty seconds revalidate on first click", async () => {
	const view = mount();
	await tick(31_000);
	expect(fetchLinks).toHaveBeenCalledTimes(1);
	view.rerender({on:true,warm:true});
	await tick(20);
	expect(fetchLinks).toHaveBeenCalledTimes(2);
});

test("a hung prefetch stops waiting and the actual opening retries without the old response", async () => {
	const view = mount();
	const active = [{ name: "new list" }];
	let oldSignal: AbortSignal | undefined;
	let finish = () => {};
	fetchLinks.mockImplementationOnce((signal: AbortSignal) => {
		oldSignal = signal;
		return new Promise(resolve => { finish = () => resolve([{ name: "too late" }]); });
	}).mockResolvedValueOnce(active);
	await tick(500);
	view.rerender({on:true,warm:true});
	await tick(5_000);
	expect(oldSignal?.aborted).toBe(true);
	expect(fetchLinks).toHaveBeenCalledTimes(2);
	expect(view.result.current.data).toEqual(active);
	finish();
	await tick(1);
	expect(view.result.current.data).toEqual(active);
});

test("a hanging foreground fetch times out and can be retried by the viewer", async () => {
	const view = mount();
	fetchLinks.mockImplementationOnce(() => new Promise(() => {}));
	view.rerender({on:true,warm:true});
	await tick(6_100);
	expect(view.result.current.isError).toBe(true);
	expect(fetchLinks).toHaveBeenCalledTimes(1);
	await act(async () => { await view.result.current.refetch(); });
	await tick(5);
	expect(view.result.current.data).toEqual([]);
});

test("turning the plugin off discards an in-flight speculative response", async () => {
	const view = mount(new QueryClient(), true);
	let warmSignal: AbortSignal | undefined;
	let finish = () => {};
	fetchLinks.mockImplementationOnce((signal: AbortSignal) => {
		warmSignal = signal;
		return new Promise(resolve => { finish = () => resolve([{name:"old list"}]); });
	}).mockResolvedValueOnce([{ name:"new list" }]);
	await tick(500);
	policy.enabled = false;
	view.rerender({on:false,warm:false});
	expect(warmSignal?.aborted).toBe(true);
	finish();
	await tick(20);
	policy.enabled = true;
	view.rerender({on:true,warm:true});
	await tick(20);
	expect(fetchLinks).toHaveBeenCalledTimes(2);
	expect(view.result.current.data).toEqual([{ name:"new list" }]);
});

test("an expired unconsumed list is not shown when the first live request fails", async () => {
	fetchLinks.mockResolvedValueOnce([{ name:"expired list" }]).mockRejectedValueOnce(new Error("503"));
	const view = mount();
	await tick(31_000);
	view.rerender({on:true,warm:true});
	await tick(20);
	expect(view.result.current.isError).toBe(true);
	expect(view.result.current.data).toBeUndefined();
});
