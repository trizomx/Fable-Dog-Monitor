// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SubscriptionResumeRefresh } from "@/features/servers/subscription-resume-refresh";
import type { StandaloneSubscriptionLink } from "@/lib/monitor-api";
import type { NezhaServer } from "@/types/nezha-api";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: () => "刷新中" }) }));

const node = { id: "a", online: true, reportIntervalMs: 5_000,
	state: { net_in_speed: 2_000, net_out_speed: 3_000 },
} as NezhaServer;
const link: StandaloneSubscriptionLink = {
	kind: "subscription", id: "sub", name: "订阅",
	serviceNodeIds: ["a"], allowPartialOnline: false, subscription: { available: false },
};

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-13T00:00:00Z") }));
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function setHidden(hidden: boolean) {
	vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
	act(() => document.dispatchEvent(new Event("visibilitychange")));
}

function sleep(ms: number) {
	act(() => { vi.advanceTimersByTime(ms); });
}

function mount(hasHeldReadout?: () => boolean) {
	const original = { ...node, last_active: new Date(Date.now()).toISOString() };
	const reload = vi.fn();
	const dashboard = (current = original, enabled = true) => <SubscriptionResumeRefresh
		links={enabled ? [link] : []} nodes={new Map([["a", current]])} reload={reload} hasHeldReadout={hasHeldReadout}
	/>;
	const {rerender, unmount} = render(dashboard());
	return { reload, unmount, update: (updated?: NezhaServer, enabled?: boolean) => rerender(dashboard(updated, enabled)) };
}

test("shows the original top capsule and reloads once one second after a stale resume", () => {
	const { reload } = mount();
	setHidden(true);
	sleep(60_000);
	setHidden(false);
	const capsule = screen.getByRole("status");
	expect(capsule.textContent).toBe("刷新中...");
	expect(capsule.classList.contains("refresh-toast-animate")).toBe(true);
	sleep(999);
	expect(reload).not.toHaveBeenCalled();
	sleep(1);
	setHidden(false);
	sleep(5_000);
	expect(reload).toHaveBeenCalledTimes(1);
});

test.each(["quick return", "fresh rate", "server offline", "browser offline", "subscription removed", "hidden again", "unmount"] as const)(
	"avoids a page reload on %s", (reason) => {
		const { reload, update, unmount } = mount();
		setHidden(true);
		sleep(reason === "quick return" ? 4_000 : 60_000);
		if (reason === "fresh rate") update({ ...node, last_active: new Date(Date.now()).toISOString() });
		setHidden(false);
		if (reason === "server offline") update({ ...node, online: false });
		if (reason === "browser offline") act(() => window.dispatchEvent(new Event("offline")));
		if (reason === "subscription removed") update(undefined, false);
		if (reason === "hidden again") setHidden(true);
		if (reason === "unmount") unmount();
		sleep(1_001);
		expect(reload).not.toHaveBeenCalled();
		expect(screen.queryByRole("status")).toBeNull();
	},
);

test("a fresh document does not reload even if its first report is missing", () => {
	const { reload } = mount();
	sleep(60_000);
	setHidden(false);
	sleep(1_001);
	expect(reload).not.toHaveBeenCalled();
});

test("fresh data received during the pending toast suppresses the unnecessary reload", () => {
	const { reload, update } = mount();
	setHidden(true);
	sleep(60_000);
	setHidden(false);
	expect(screen.getByRole("status")).toBeTruthy();
	sleep(100);
	update({ ...node, last_active: new Date(Date.now()).toISOString() });
	sleep(900);
	expect(reload).not.toHaveBeenCalled();
	expect(screen.queryByRole("status")).toBeNull();
});

test("held readout cancels the subscription-only reload after a foreground return", () => {
	const { reload } = mount(() => true);
	setHidden(true);
	sleep(12_000);
	setHidden(false);
	sleep(1_500);
	expect(screen.queryByRole("status")).toBeNull();
	expect(reload).not.toHaveBeenCalled();
});
