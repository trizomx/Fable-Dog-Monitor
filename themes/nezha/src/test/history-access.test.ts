// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { historyAccess } from "@/lib/history-access";
import type { SiteConfig } from "@/lib/monitor-api";

afterEach(() => {
	document.querySelector('meta[name="apiBase"]')?.remove();
	vi.unstubAllGlobals();
});

test("online windows and the monthly metric capability are independent and fail closed", () => {
	const config = (
		enabled: boolean,
		days: number[],
		hours: number,
		authorization = true,
	) =>
		({
			authorization,
			plugins: {
				advanced_history: {
					enabled,
					online_history_days: days,
					metric_history_max_hours: hours,
				},
			},
		}) as SiteConfig;
	expect(historyAccess(config(true, [1, 7], 168))).toMatchObject({
		days: [1, 7],
		month: false,
	});
	expect(historyAccess(config(true, [], 720))).toMatchObject({
		days: [],
		month: true,
	});
	expect(historyAccess(config(true, [1, 7, 30], 720, false))).toMatchObject({
		days: [1],
		month: false,
	});
	expect(historyAccess(config(false, [1, 7, 30], 720))).toMatchObject({
		days: [],
		month: false,
	});
	expect(
		historyAccess({ authorization: true } as SiteConfig).canQuery("7d"),
	).toBe(true);
});

test("with multiple configured origins, capabilities, data, query scope and WS all use the same (first) Worker", async () => {
	const meta = document.createElement("meta");
	meta.name = "apiBase";
	meta.content = "https://one.example,https://two.example";
	document.head.append(meta);
	vi.resetModules();
	const { fetchConfig, fetchNodes, historyQuery, liveUrl, monitorOrigin } =
		await import("@/lib/monitor-api");
	const fetcher = vi.fn(async (url: string) => {
		if (new URL(url).pathname === "/api/config")
			return Response.json({
				authorization: true,
				plugins: { advanced_history: { enabled: false } },
			});
		return Response.json([]);
	});
	vi.stubGlobal("fetch", fetcher);
	const signal = new AbortController().signal;
	const access = historyAccess(await fetchConfig(signal));
	expect(access.month).toBe(false);
	await fetchNodes("same-id", signal);
	const query = historyQuery("same-id", "7d", access.scope);
	await query.queryFn({ signal });
	expect(query.queryKey).toContain("https://one.example");
	expect(liveUrl("same-id").host).toBe("one.example");
	expect(fetcher.mock.calls.map(([url]) => new URL(url).origin)).toEqual(
		Array(3).fill(monitorOrigin),
	);
	expect(monitorOrigin).toBe("https://one.example");
});
