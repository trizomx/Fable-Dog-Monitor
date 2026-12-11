import { describe, expect, it, vi } from "vitest";
import { mergeTrafficSamples } from "@/features/servers/cali-link-traffic-chart";
import { dispatchLinkTraffic, type TrafficSample } from "./link-traffic-feed";

const now = 1_800_000_000_000;
const sample = (ts: number, input = 200, output = 100) => ({
	ts,
	data: { net_in_speed: input, net_out_speed: output },
});

describe("link card traffic feed", () => {
	it("keeps eight original sample times and receives two batches without losing either", () => {
		let points: TrafficSample[] = [];
		const listener = vi.fn((samples: TrafficSample[]) => {
			points = mergeTrafficSamples(points, samples, now);
		});
		const nodes = new Map([["link", true]]);
		const listeners = new Map([["link", new Set([listener])]]);
		const stamps = Array.from(
			{ length: 10 },
			(_, i) => now - 20_000 + i * 2_000,
		);
		dispatchLinkTraffic(
			[
				{
					serverId: "link",
					samples: stamps.slice(0, 8).map((ts) => sample(ts)),
				},
			],
			nodes,
			listeners,
		);
		expect(listener).toHaveBeenCalledTimes(1);
		expect(points).toHaveLength(8);
		for (const ts of stamps.slice(8))
			dispatchLinkTraffic(
				[{ serverId: "link", samples: [sample(ts)] }],
				nodes,
				listeners,
			);
		dispatchLinkTraffic(
			[{ serverId: "link", samples: [sample(stamps[6], 900)] }],
			nodes,
			listeners,
		);
		expect(points.map(({ at }) => Date.parse(at))).toEqual(stamps);
		expect(points[6].speed).toBe(1000);
	});

	it("only dispatches permitted, subscribed nodes with real measurements", () => {
		const allowed = vi.fn();
		const unknown = vi.fn();
		dispatchLinkTraffic(
			[
				{ serverId: "ordinary", samples: [sample(now)] },
				{ serverId: "unknown", samples: [sample(now)] },
				{
					serverId: "link",
					samples: [
						sample(now, 0, 0),
						sample(now + 1, -1),
						sample(0),
						{ ts: now + 2, data: { net_out_speed: 12 } },
						{
							ts: now + 3,
							payload: { net_in_speed: "8", net_out_speed: "12" },
						},
					],
				},
			],
			new Map([
				["link", true],
				["ordinary", true],
			]),
			new Map([
				["link", new Set([allowed])],
				["unknown", new Set([unknown])],
			]),
		);
		expect(unknown).not.toHaveBeenCalled();
		expect(allowed).toHaveBeenCalledExactlyOnceWith([
			{ at: new Date(now).toISOString(), speed: 0 },
			{ at: new Date(now + 3).toISOString(), speed: 20 },
		]);
	});
});
