import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createLinkCollapseGroup } from "@/features/servers/link-collapse-group";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
});
afterEach(() => vi.useRealTimers());

test("visible charts with staggered data collapse in the same tick", () => {
	const group = createLinkCollapseGroup();
	const started: Array<[string, number]> = [];
	const a = group.register(() => started.push(["a", performance.now()]));
	const b = group.register(() => started.push(["b", performance.now()]));
	a.update(true, true);
	b.update(true, false);
	vi.advanceTimersByTime(650);
	expect(started).toEqual([]);
	b.update(true, true);
	expect(started).toEqual([["a", 650], ["b", 650]]);
});

test("a never-ready card and an offscreen card cannot hold the visible ones indefinitely", () => {
	const group = createLinkCollapseGroup();
	const startA = vi.fn(), startB = vi.fn(), startC = vi.fn();
	const a = group.register(startA);
	const b = group.register(startB);
	const c = group.register(startC);
	a.update(true, true);
	b.update(true, false);
	c.update(false, true);
	vi.advanceTimersByTime(1199);
	expect(startA).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(startA).toHaveBeenCalledTimes(1);
	expect(startB).not.toHaveBeenCalled();
	expect(startC).not.toHaveBeenCalled();
	expect(b.update(true, true)).toBe(false);
	expect(c.update(true, true)).toBe(false);
});

test("a single visible chart only observes the original minimum wave", () => {
	const group = createLinkCollapseGroup();
	const start = vi.fn();
	group.register(vi.fn()).update(false, false);
	group.register(start).update(true, true);
	vi.advanceTimersByTime(499);
	expect(start).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(start).toHaveBeenCalledTimes(1);
});

test("removing or hiding a chart releases its peers once, without reanimating it", () => {
	const group = createLinkCollapseGroup();
	const start = vi.fn(), blocked = vi.fn();
	group.register(start).update(true, true);
	const b = group.register(blocked);
	b.update(true, false);
	vi.advanceTimersByTime(600);
	b.remove();
	expect(start).toHaveBeenCalledOnce();
	vi.advanceTimersByTime(1_200);
	expect(start).toHaveBeenCalledOnce();
	expect(blocked).not.toHaveBeenCalled();
});
