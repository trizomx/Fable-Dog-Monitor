import type { TaskLatencyResponse } from "@/lib/monitor-api";

/** Assemble bounded, disjoint slices only after they are all authorized/ready. */
export const LATENCY_SEED_PARTS=9;

export function assembleTaskLatencySeed(parts:readonly TaskLatencyResponse[]):TaskLatencyResponse|null {
	const latest=parts[0],first=latest?.window;
	if (parts.length!==LATENCY_SEED_PARTS || !first || first.seed_part!==0 || first.seed_count!==LATENCY_SEED_PARTS ||
		first.mode!=="window" || latest.bucket_seconds!==30 || first.seed_end!==first.through) return null;
	const tasks=latest.series.map(t=>({...t,points:[] as typeof t.points}));
	const roster=(p:TaskLatencyResponse)=>JSON.stringify(p.series.map(t=>[t.task_id,t.series_id,t.revision,t.kind]));
	const key=roster(latest);
	let edge=first.through+1;
	for (let i=0;i<parts.length;i++) {
		const data=parts[i],w=data.window;
		if (!w || w.seed_part!==i || w.seed_count!==LATENCY_SEED_PARTS || w.seed_end!==edge-1 || w.through!==first.through ||
			w.start!==first.start || w.replace_from<w.start || w.replace_from>w.seed_end ||
			data.id!==latest.id || data.hours!==24 || data.bucket_seconds!==30 || roster(data)!==key) return null;
		for (let j=0;j<tasks.length;j++) for (const point of data.series[j].points) {
			if (point.bucket_start<w.replace_from || point.bucket_start>w.seed_end) return null;
			tasks[j].points.push(point);
		}
		edge=w.replace_from;
	}
	if (edge!==first.start) return null;
	const {seed_part:_p,seed_count:_n,seed_end:_e,seed_prime_version:_v,...window}=first;
	return {...latest,window:{...window,replace_from:window.start},
		series:tasks.map(t=>({...t,points:t.points.sort((a,b)=>a.bucket_start-b.bucket_start)}))};
}
