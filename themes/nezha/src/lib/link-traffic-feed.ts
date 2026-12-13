import type { MonitorUpdate } from "./monitor-api";
import { numeric } from "./monitor-metrics";

export type TrafficSample = { at: string; speed: number };
export type TrafficListener = (samples: TrafficSample[]) => void;

// Read raw samples before the dashboard replaces them with one latest state.
export function dispatchLinkTraffic(
	updates: MonitorUpdate[],
	knownNodes: ReadonlyMap<string, unknown>,
	listeners: ReadonlyMap<string, ReadonlySet<TrafficListener>>,
) {
	if (!listeners.size) return;
	const batches = new Map<string, TrafficSample[]>();
	for (const update of updates) {
		if (
			!update ||
			!knownNodes.has(update.serverId) ||
			!listeners.has(update.serverId) ||
			!Array.isArray(update.samples)
		)
			continue;
		for (const sample of update.samples) {
			const at = numeric(sample?.ts);
			const data = sample?.data ?? sample?.payload ?? sample?.metrics;
			const input = numeric(data?.net_in_speed);
			const output = numeric(data?.net_out_speed);
			if (
				sample?.trafficPairValid === false ||
				at === undefined ||
				at <= 0 ||
				at > 8.64e15 ||
				input === undefined ||
				input < 0 ||
				output === undefined ||
				output < 0 ||
				!Number.isFinite(input + output)
			)
				continue;
			const batch = batches.get(update.serverId) ?? [];
			batch.push({ at: new Date(at).toISOString(), speed: input + output });
			batches.set(update.serverId, batch);
		}
	}
	for (const [id, batch] of batches)
		for (const listener of listeners.get(id) ?? []) listener(batch);
}
