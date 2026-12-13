type Options = {
	color?: string;
	theme?: "light" | "dark";
	loading?: boolean;
	windowSecs?: number;
	displayRows?: TrafficChartRow[];
};
export type TrafficChartRow = { time: number; download: number };

export class HomeDashCollapse {
	constructor(
		canvas: HTMLCanvasElement,
		options?: Options & { autoStart?: boolean; nowSeconds?: () => number; displayWindowSecs?: number },
	);
	setOptions(options: Options): void;
	setData(rows: TrafficChartRow[]): void;
	switchData(rows: TrafficChartRow[], options?: Options): void;
	start(): void;
	stop(): void;
	destroy(): void;
	render(ms: number, dt?: number): void;
}

export function heldTrafficTime(
	wall: number,
	windowSecs: number,
	previous: number,
	latest: number,
): number;
