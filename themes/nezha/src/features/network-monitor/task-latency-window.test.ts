import { describe, expect, it } from "vitest";
import type { TaskLatencyResponse } from "@/lib/monitor-api";
import { mergeTaskLatencyRepair, mergeTaskLatencyWindow } from "./task-latency-window";

const hour = 3_600_000;
const now = 500 * hour + 1_800_000;
const overlap = 500 * hour;
type Point = TaskLatencyResponse["series"][number]["points"][number];

function build(mode: "window" | "tail", points: Point[] = []): TaskLatencyResponse {
	return { id: "fixture", hours: 24, bucket_seconds: 30,
		window: { mode, through: now, start: now - 24 * hour, replace_from: mode === "tail" ? overlap : now - 24 * hour },
		repair_supported:true, direct_revisions: [[overlap - hour, 30, null], [overlap, null, 3]],
		series: [{ task_id: "probe", kind:"icmp", name:"probe", series_id:1, points }],
	};
}

const sample = (bucket_start: number, avg_latency_ms: number | null = 25, packet_loss_pct: number | null = 0): Point =>
	({ bucket_start, avg_latency_ms, packet_loss_pct });

describe("latency rolling window", () => {
	it("deduplicates, replaces corrections, keeps a warm point and prunes the 24h floor", () => {
		const previous = build("window", [sample(now - 25 * hour), sample(overlap - hour),
			sample(overlap + 60_000), sample(now - 30_000)]);
		const next = build("tail", [sample(overlap + 60_000, null, 100), sample(now, 0, 0)]);
		const joined = mergeTaskLatencyWindow(previous, next);
		expect(joined?.series[0]?.points).toEqual([
			sample(overlap - hour), sample(overlap + 60_000,null,100), sample(now - 30_000), sample(now,0,0),
		]);
	});
	it("does not reintroduce fine points when a canonical hourly fallback overlaps them", () => {
		const previous = build("window", [sample(now - 30_000)]);
		const next = build("tail", [{...sample(overlap), resolution_seconds:3600}]);
		expect(mergeTaskLatencyWindow(previous, next)?.series[0]?.points).toEqual(next.series[0]?.points);
	});
	it("never regresses on an out-of-order response, and reseeds on a gap or changed task identity", () => {
		const previous = build("window");
		const earlier = build("tail");
		if (earlier.window) earlier.window.through--;
		expect(mergeTaskLatencyWindow(previous,earlier)).toBe(previous);
		const gap = build("tail");
		if (gap.window) { gap.window.through+=2*hour; gap.window.replace_from+=hour; }
		expect(mergeTaskLatencyWindow(previous,gap)).toBeNull();
		const changed = build("tail");
		changed.series[0].series_id = 2;
		expect(mergeTaskLatencyWindow(previous,changed)).toBeNull();
		const wrongNode = build("tail");
		wrongNode.id = "other";
		expect(mergeTaskLatencyWindow(previous,wrongNode)).toBeNull();
	});
	it("queues a bounded repair for changes before the overlap, not current updates", () => {
		const historical=overlap-hour;
		const previous = build("window", [sample(historical),sample(historical+30_000),sample(overlap)]);
		const updates = build("tail", [sample(overlap),sample(now)]);
		updates.direct_revisions = [[historical, 30, null], [overlap, null, 4]];
		expect(mergeTaskLatencyWindow(previous,updates)?.repair_hours).toEqual([]);
		updates.direct_revisions[0] = [historical,30,1];
		const joined = mergeTaskLatencyWindow(previous,updates)!;
		expect(joined.repair_hours).toEqual([historical]);
		const repair = build("window", [sample(historical,40),sample(historical+30_000,null,100),sample(overlap,99)]);
		repair.window = {mode:"repair", repair_hour:historical, start:now-24*hour, replace_from:historical, through:overlap};
		repair.direct_revisions = [[historical,31,null]];
		const fixed = mergeTaskLatencyRepair(joined,repair,historical)!;
		expect(fixed.window).toEqual(joined.window);
		expect(fixed.repair_hours).toEqual([]);
		expect(fixed.series[0].points).toEqual([sample(historical,40),sample(historical+30_000,null,100),sample(overlap),sample(now)]);
		updates.direct_revisions[0] = [historical,31,null];
		expect(mergeTaskLatencyWindow(fixed,updates)?.repair_hours).toEqual([]);
		repair.series[0].revision = 3;
		expect(mergeTaskLatencyRepair(joined,repair,historical)).toBeNull();
	});
});
