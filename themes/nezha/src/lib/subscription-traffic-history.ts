import type { TrafficSample } from "./link-traffic-feed";

type Point = { at: number; speed: number };

function points(rows: unknown): Point[] {
	if (!Array.isArray(rows)) return [];
	const unique = new Map<number, number>();
	const numeric = (value: unknown) => typeof value === "number" || typeof value === "string" && value.trim() !== ""
		? Number(value) : NaN;
	for (const row of rows) {
		const at = numeric(row?.timestamp), up = numeric(row?.net_out_speed), down = numeric(row?.net_in_speed);
		if (Number.isSafeInteger(at) && at > 0 && at <= 8.64e15 &&
			Number.isFinite(up) && up >= 0 && Number.isFinite(down) && down >= 0 && Number.isFinite(up + down))
			unique.set(at, up + down);
	}
	return [...unique].sort(([a],[b]) => a-b).map(([at,speed])=>({at,speed}));
}

export function subscriptionTrafficHistory(rowsByNode: readonly unknown[], allowPartial: boolean): TrafficSample[] {
	const series = rowsByNode.map(points);
	const point = (at:number,speed:number):TrafficSample => ({at:new Date(at).toISOString(),speed});
	if (series.length <= 1) return (series[0] ?? []).map(({at,speed})=>point(at,speed));
	if (!allowPartial && series.some(rows=>!rows.length)) return [];
	const ages = series.map(rows=>{
		const intervals = rows.slice(1).map((p,i)=>p.at-rows[i].at).sort((a,b)=>a-b);
		// Accept report skew near a node's normal cadence, but never carry
		// a sample through a long gap. With only one sample allow small skew.
		const cadence = intervals.length >= 2 ? intervals[Math.floor((intervals.length-1)/2)] : 2_000;
		return Math.max(3_000,Math.min(75_000,Math.ceil(cadence * 1.25)));
	});
	const timeline = [...new Set(series.flatMap(rows=>rows.map(p=>p.at)))].sort((a,b)=>a-b);
	const index = series.map(()=>-1);
	return timeline.flatMap(at=>{
		let sum = 0, count = 0;
		for (const [n,rows] of series.entries()) {
			while (index[n]+1<rows.length && rows[index[n]+1].at<=at) ++index[n];
			const last=rows[index[n]];
			if (last && at-last.at<=ages[n]) {sum+=last.speed;count++}
		}
		return count && (allowPartial || count===series.length) && Number.isFinite(sum) ? [point(at,sum)] : [];
	});
}
