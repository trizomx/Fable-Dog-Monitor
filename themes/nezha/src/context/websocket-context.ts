import { createContext } from "react";
import type { NezhaWebsocketResponse } from "@/types/nezha-api";

export interface WebSocketContextType {
	lastData: NezhaWebsocketResponse | null;
	siteOnlineCount: number | null;
	connected: boolean;
	reconnecting: boolean;
	messageHistory: NezhaWebsocketResponse[];
	reconnect: () => void;
	paused: boolean;
	loadError: Error | null;
}

export const WebSocketContext = createContext<WebSocketContextType>({
	lastData: null,
	siteOnlineCount: null,
	connected: false,
	reconnecting: false,
	messageHistory: [],
	reconnect: () => {},
	paused: false,
	loadError: null,
});
