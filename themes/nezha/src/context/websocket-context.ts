import { createContext } from "react";
import type { NezhaWebsocketResponse } from "@/types/nezha-api";

export interface WebSocketContextType {
	lastData: NezhaWebsocketResponse | null;
	connected: boolean;
	messageHistory: NezhaWebsocketResponse[];
	reconnect: () => void;
	paused: boolean;
	loadError: Error | null;
}

export const WebSocketContext = createContext<WebSocketContextType>({
	lastData: null,
	connected: false,
	messageHistory: [],
	reconnect: () => {},
	paused: false,
	loadError: null,
});
