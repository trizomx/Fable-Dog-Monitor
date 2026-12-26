// Shared, pure merge for modern browsers and the bounded legacy-client bridge.

const HOUR = 3_600_000;
const SAFE_WARM = 7 * 60_000;

export function hasLatencyWindow(data) {
	const w = data.window;
	return (
		w !== undefined &&
		(w.mode === "window" || w.mode === "tail" ||
			(w.mode === "repair" && Number.isSafeInteger(w.repair_hour) &&
				w.repair_hour % HOUR === 0 && w.through === w.repair_hour + HOUR &&
				w.replace_from === Math.max(w.repair_hour,w.start))) &&
		Number.isSafeInteger(w.through) &&
		Number.isSafeInteger(w.start) &&
		Number.isSafeInteger(w.replace_from) &&
		w.start <= w.replace_from &&
		w.replace_from <= w.through &&
		data.hours === 24 &&
		[30,300].includes(data.bucket_seconds)
	);
}

function rosterMatches(previous, next) {
	if (previous.series.length !== next.series.length) return false;
	const old = new Map(previous.series.map((series) => [series.task_id, series]));
	return next.series.every((series) => {
		const prior = old.get(series.task_id);
		return prior && prior.kind === series.kind && Number.isSafeInteger(series.series_id) &&
			prior.series_id === series.series_id && prior.revision === series.revision;
	});
}

function changedHours(previous, next) {
	const window = next.window;
	const visibleOlder = (at) => at < window.replace_from && at + HOUR > window.start;
	const pending = new Set((previous.repair_hours ?? []).filter(visibleOlder));
	if (next.repair_supported && next.direct_revisions) {
		const old = new Map(previous.direct_revisions?.map((entry) => [entry[0], entry]));
		for (const marker of next.direct_revisions) {
			const hour = marker[0], before = old.get(hour);
			old.delete(hour);
			if (visibleOlder(hour) && (!before || before[1] !== marker[1] || before[2] !== marker[2]))
				pending.add(hour);
		}
		for (const hour of old.keys()) if (visibleOlder(hour)) pending.add(hour);
	}
	return [...pending].sort((a,b) => a-b);
}

/** Repair one closed hour without advancing or regressing the live HTTP cursor. */
export function mergeTaskLatencyRepair(data, patch, hour) {
	const window=data.window, fixed=patch.window;
	if (!window || !fixed || !hasLatencyWindow(patch) || fixed.mode !== "repair" || fixed.repair_hour !== hour ||
		fixed.through > window.through || hour+HOUR <= window.start || data.id !== patch.id || data.bucket_seconds!==patch.bucket_seconds ||
		!data.repair_hours?.includes(hour) || !rosterMatches(data,patch)) return null;
	// Patches are scoped exactly to this hour, even when the server's rolling
	// floor has advanced during the request. Keep unrelated series metadata.
	const byTask=new Map(patch.series.map(t=>[t.task_id,t.points]));
	const marker=patch.direct_revisions?.find(entry=>entry[0]===hour);
	const markers=(data.direct_revisions??[]).filter(entry=>entry[0]!==hour);
	if(marker) markers.push(marker);
	return {...data,direct_revisions:markers,repair_hours:data.repair_hours.filter(at=>at!==hour),
		series:data.series.map(task=>({...task,points:[
			...task.points.filter(p=>p.bucket_start<fixed.replace_from || p.bucket_start>=fixed.through),
			...(byTask.get(task.task_id)??[]).filter(p=>p.bucket_start>=Math.max(window.start,fixed.replace_from) && p.bucket_start<fixed.through),
		].sort((a,b)=>a.bucket_start-b.bucket_start)}))};
}

/** null means reseed, not skip: scope, revisions or gap cannot safely merge. */
export function mergeTaskLatencyWindow(
	previous,
	next,
) {
	const a = previous.window;
	const b = next.window;
	if (!a || !b || !hasLatencyWindow(previous) || !hasLatencyWindow(next) ||
		b.mode !== "tail" || previous.id !== next.id || previous.bucket_seconds!==next.bucket_seconds) return null;
	if (b.through < a.through) return previous;
	if (b.replace_from > a.through || !rosterMatches(previous,next)) return null;
	const old = new Map(previous.series.map((series) => [series.task_id, series]));
	const through = b.through;
	const start = b.start;
	return {
		...next,
		window: { ...b, mode: "window", replace_from: start },
		direct_revisions: next.direct_revisions ?? previous.direct_revisions,
		repair_supported: next.repair_supported ?? previous.repair_supported,
		repair_hours: changedHours(previous,next),
		series: next.series.map((current) => {
			const incoming = new Map(current.points.map((point) => [point.bucket_start, point]));
			const coarse = new Set(current.points.filter((point) => point.resolution_seconds === 3600).map((point) => point.bucket_start));
			for (const point of old.get(current.task_id)?.points ?? []) {
				const tick = point.bucket_start;
				if (tick < start || tick > through || incoming.has(tick)) continue;
				if (tick < b.replace_from || (
					// A transient shared snapshot gap must not retract already
					// rendered observations while the block is still sealing.
					tick >= through - SAFE_WARM && point.resolution_seconds !== 3600 &&
					!coarse.has(Math.floor(tick / HOUR) * HOUR)
				)) incoming.set(tick, point);
			}
			return {
				...current,
				...(next.bucket_seconds===300 ? {
					preview_samples:[...new Map([
						...(old.get(current.task_id)?.preview_samples??[]),
						...(current.preview_samples??[]),
					].filter(row=>row[0]>=through-SAFE_WARM && row[0]<=through).map(row=>[row[0],row])).values()]
				} : {}),
				points: [...incoming.values()]
					.filter((point) => point.bucket_start >= start && point.bucket_start <= through)
					.sort((x, y) => x.bucket_start - y.bucket_start),
			};
		}),
	};
}
