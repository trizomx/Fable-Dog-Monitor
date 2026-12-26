import { createContext } from "react";
import type { TrafficListener } from "@/lib/link-traffic-feed";
import type { TaskLatencyEvent } from "@/lib/task-latency-stream";
import type { NezhaWebsocketResponse } from "@/types/nezha-api";

/** Number = received on the frontend socket. Null = network unavailable. */
export type VisitorFeed = number | null | "waiting" | "fallback";

export interface WebSocketContextType {
	visitorFeed: VisitorFeed;
	lastData: NezhaWebsocketResponse | null;
	homeSnapshotPending?: boolean;
	connected: boolean;
	messageHistory: NezhaWebsocketResponse[];
	reconnect: () => void;
	loadError: Error | null;
	getTaskLatencySeedAnchor?: (id: string) => number | null;
	subscribeTaskLatency?: (id: string, listener: (event: TaskLatencyEvent) => void) => () => void;
	subscribeLinkTraffic: (id: string, listener: TrafficListener) => () => void;
}

export const WebSocketContext = createContext<WebSocketContextType>({
	lastData: null,
	visitorFeed: "waiting",
	connected: false,
	messageHistory: [],
	reconnect: () => {},
	loadError: null,
	subscribeLinkTraffic: () => () => {},
});
