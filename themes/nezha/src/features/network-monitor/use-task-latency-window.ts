import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { assembleTaskLatencySeed,LATENCY_SEED_PARTS } from "./task-latency-seed";
import { useWebSocketContext } from "@/hooks/use-websocket-context";
import { addLatencyFrame, emptyLatencyLedger, projectTaskLatency, type TaskLatencyEvent } from "@/lib/task-latency-stream";
import { ApiError } from "@/lib/http";
import {
	fetchTaskLatency,
	taskLatencyQueryKey,
	type TaskLatencyPeriod,
	type TaskLatencyResponse,
	type TaskLatencyView,
} from "@/lib/monitor-api";
import { hasLatencyWindow, mergeTaskLatencyRepair, mergeTaskLatencyWindow } from "./task-latency-window";

const MINUTE_MS = 60_000;
const FRESH_MS = 5 * MINUTE_MS;
const MAX_RETRY_MS = 8 * FRESH_MS;
const GAP_MS = 15 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;
const CATCH_UP_MS = 5_000;
const REQUEST_MS = 20_000;
const REPAIR_MS = 4_000;
const INACTIVE_SEEDS = 3;
// These are HTTP reconciliation intervals, not sampling intervals.
const AUDIT_MS = 10 * MINUTE_MS;
const SILENT_MS = 150_000;
const CHECK_MS = 5_000;
const streamable = (data?: TaskLatencyResponse) => Number.isSafeInteger(data?.live_ws_until) && !!data?.window &&
    !data.window.has_more && data.series.some(t=>t.kind==="tcp" || t.kind==="icmp") &&
    data.series.every(t=>Number.isSafeInteger(t.series_id)&&Number.isSafeInteger(t.revision));

function watchVisibility(listener:()=>void) {
	document.addEventListener("visibilitychange",listener);
	return ()=>document.removeEventListener("visibilitychange",listener);
}
const isVisible=()=>!document.hidden;
function denied(error: unknown) {
	return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

export function useTaskLatencyWindow(
	id: string,
	period: TaskLatencyPeriod,
	scope: string,
	enabled: boolean,
) {
	const queryClient = useQueryClient();
	const key = taskLatencyQueryKey(id, period, scope);
	const [namespace, origin] = key;
	const slot = JSON.stringify(key);
	const policy = useRef({slot, failures:0, until:0, force:false, revoked:false, primeDisabled:false});
	if (policy.current.slot !== slot) policy.current = {slot, failures:0, until:0, force:false, revoked:false, primeDisabled:false};
	const lane = policy.current;
	const {subscribeTaskLatency,getTaskLatencySeedAnchor} = useWebSocketContext();
	const ledger = useMemo(emptyLatencyLedger, [slot,enabled]);
	const [liveVersion,bump] = useState(0);
	const hasTransport = Boolean(subscribeTaskLatency);
	const autoHTTP = (data?: TaskLatencyResponse) => !hasTransport || !streamable(data);
	const visible=useSyncExternalStore(watchVisibility,isVisible,()=>true);
	const query = useQuery<TaskLatencyResponse>({
		queryKey: key,
		enabled: q=>enabled && (visible || Boolean(q.state.data)),
		staleTime: period==="1d" ? FRESH_MS : MINUTE_MS,
		gcTime: period === "1d" ? DAY_MS : 0,
		refetchIntervalInBackground: false,
		retry: false,
		retryOnMount: false,
		refetchOnMount: period!=="1d" ? "always" as const : (q) => isVisible() && period === "1d" && Boolean(q.state.data?.window) && !denied(q.state.error) && Date.now() >= lane.until,
		refetchOnWindowFocus: period!=="1d" ? true : (q) => period === "1d" && Boolean(q.state.data?.window) && autoHTTP(q.state.data) && !denied(q.state.error) && Date.now() >= lane.until,
		refetchOnReconnect: period!=="1d" ? true : (q) => isVisible() && period === "1d" && Boolean(q.state.data?.window) && autoHTTP(q.state.data) && !denied(q.state.error) && Date.now() >= lane.until,
		refetchInterval: (q) => {
			if (period!=="1d") return MINUTE_MS;
			if (denied(q.state.error)) return false;
			if (!q.state.data && q.state.error && lane.failures>0 && lane.failures<=2)
				return Math.max(FRESH_MS, lane.until-Date.now());
			return q.state.data?.window && autoHTTP(q.state.data)
				? Math.max(q.state.data.window.has_more ? CATCH_UP_MS : FRESH_MS, lane.until-Date.now()) : false;
		},
		queryFn: async ({signal}) => {
			const previous = queryClient.getQueryState<TaskLatencyResponse>(key);
			const seed = lane.revoked || denied(previous?.error) ? undefined : previous?.data;
			// Drop only entries that predated this read and the HTTP result actually
			// covers. Packets received during the read stay in the overlay.
			const cut = ledger.seq;
			const force = lane.force;
			lane.force = false;
			if (period === "1d" && !force && previous?.error && (denied(previous.error) || Date.now() < lane.until))
				throw previous.error;
			const controller = new AbortController();
			const cancel = () => controller.abort(signal.reason);
			if (signal.aborted) cancel();
			else signal.addEventListener("abort", cancel, { once:true });
			const timeout = setTimeout(() => controller.abort(new Error("Task latency request timed out")), REQUEST_MS);
			const read = async (view?: TaskLatencyView, after?: number, signal=controller.signal, part?:number, anchor?:number, prime=false) => {
				const data = await fetchTaskLatency(id, period, signal, view, after, part, anchor, prime);
				if (!data || data.id !== id || data.hours !== Number(key[4]) || !Array.isArray(data.series) ||
					(data.window !== undefined && (!hasLatencyWindow(data) || data.window.mode !== view)))
					throw new Error("Invalid task latency history");
				return data;
			};
			const readSeed=async()=>{
				try {
					const anchorHint=!lane.primeDisabled?getTaskLatencySeedAnchor?.(id)??null:null;
					let parts:TaskLatencyResponse[]=[];
					if (anchorHint!==null) {
						const wave=await Promise.allSettled([0,1,2].map(part=>
							read("window",undefined,controller.signal,part,anchorHint,true).catch(error=>{
								if (denied(error)) controller.abort(error);
								throw error;
							})));
						const rejected=wave.flatMap(p=>p.status==="rejected"?[p.reason]:[]);
						const noAccess=rejected.find(denied);
						if (noAccess) throw noAccess;
						controller.signal.throwIfAborted();
						const head=wave[0];
						// A preceding Worker can ignore part on the first request
						// and already produce the whole chart. Never ask it twice.
						if (head.status==="fulfilled" && head.value.window?.seed_part===undefined) {
							lane.primeDisabled=true;
							return head.value;
						}
						if (!rejected.length) {
							const proposed=wave.map(p=>(p as PromiseFulfilledResult<TaskLatencyResponse>).value);
							if (proposed.some((p,i)=>p.window?.seed_part!==i || p.window.seed_count!==LATENCY_SEED_PARTS ||
								p.window.through!==anchorHint || p.bucket_seconds!==30))
								throw new Error("Inconsistent task latency prime window");
							// During a rollback/rolling deploy the detail endpoint can advertise V1
							// while an older history isolate merely echoes this anchor. It cannot
							// confirm freshness; repeat only the ordinary first-anchor handshake.
							if (proposed.every(p=>p.window?.seed_prime_version===1)) parts=proposed;
							else lane.primeDisabled=true;
						}
						else if (rejected.every(error=>error instanceof ApiError &&
							((error.status===409 && error.message==="monitorLatencySeedAnchorStale") ||
							 (error.status===400 && error.message==="monitorInvalidHistory"))))
							lane.primeDisabled=true; // exactly one next attempt through the old handshake
						else throw rejected[0];
					}
					if (!parts.length) parts=[await read("window",undefined,controller.signal,0)];
					const head=parts[0];
					if (head.window?.seed_part===undefined) return head;
					if (head.window.seed_part!==0 || head.window.seed_count!==LATENCY_SEED_PARTS || head.bucket_seconds!==30)
						throw new Error("Invalid task latency seed header");
					const anchor=head.window.through;
					for (let begin=parts.length;begin<LATENCY_SEED_PARTS;begin+=3) {
						const batch=await Promise.all(Array.from({length:Math.min(3,LATENCY_SEED_PARTS-begin)},(_,i)=>
							read("window",undefined,controller.signal,begin+i,anchor)));
						parts.push(...batch);
					}
					const joined=assembleTaskLatencySeed(parts);
					if (!joined) throw new Error("Incomplete task latency history");
					return joined;
				} catch (error) {
					controller.abort(error); // terminate siblings, never refetch the raw day by mistake
					throw error;
				}
			};
			try {
				const age = seed?.window ? Date.now() - seed.window.through : DAY_MS;
				let data: TaskLatencyResponse;
				let coverFrom = -Infinity;
				let repaired: {from:number;until:number}|null = null;
				if (period === "1d" && !force && seed?.window && age < DAY_MS) {
					const cursor = seed.window.through;
					let after = seed.window.has_more || age >= GAP_MS ? cursor : undefined;
					try {
						let tail = await read("tail", after);
						if (tail.window && after === undefined && tail.window.replace_from > cursor) {
							// Server clocks and a rolled-over hour can uncover a
							// gap the browser's timer did not notice.
							after = cursor;
							tail = await read("tail", after);
						}
						// Older Workers may ignore view=tail (one compatibility
						// payload). Never restore minute polling in that case.
						coverFrom = tail.window?.replace_from ?? -Infinity;
						const joined=tail.window ? mergeTaskLatencyWindow(seed,tail) : tail;
						if (!joined) coverFrom=-Infinity;
						data=joined??await readSeed();
						const hour=joined?.repair_hours?.[0];
						if (joined && hour!==undefined && tail.window && !tail.window.has_more && !controller.signal.aborted) {
							// A repair is independent of the current tail. Never refetch
							// the full day if it fails, and retry at normal tail cadence.
							clearTimeout(timeout); // the required tail has finished
							const optional=new AbortController();
							const cancelOptional=()=>optional.abort(controller.signal.reason);
							controller.signal.addEventListener("abort",cancelOptional,{once:true});
							const limit=setTimeout(()=>optional.abort(new Error("Task history repair timed out")),REPAIR_MS);
							try {
								const patch = await read("repair",hour,optional.signal);
								const fixed = mergeTaskLatencyRepair(joined,patch,hour);
								if (fixed && patch.window) {
									data = fixed;
									repaired = {from:patch.window.replace_from,until:patch.window.through};
								}
							} catch (error) {
								if (denied(error)) throw error;
							} finally {
								clearTimeout(limit);
								controller.signal.removeEventListener("abort",cancelOptional);
							}
						}
					} catch (error) {
						if (!(after !== undefined && error instanceof ApiError &&
							error.status === 409 && error.message === "monitorLatencyGapExpired")) throw error;
						data = await readSeed();
					}
				} else {
					data = await (period==="1d"?readSeed():read());
				}
				controller.signal.throwIfAborted();
				lane.revoked = false;
				lane.failures = 0;
				lane.until = 0;
				if (data.window && seed?.window && data.window.through < seed.window.through)
					return seed;
				if (data.window) {
					const through=data.window.through;
					// A live observation may not have sealed yet. Do not retract
					// a drawn point on a transiently incomplete hot snapshot.
					const warm=new Set(data.series.flatMap(t=>t.points.filter(p=>p.bucket_start>=through-7*MINUTE_MS)
						.map(p=>[t.task_id,t.series_id,t.revision,p.bucket_start].join(":"))));
					for (const [k,ticket] of ledger.seen) {
						const repairedHere=repaired && ticket.at>=repaired.from && ticket.at<repaired.until;
						if (ticket.seq>cut || (!repairedHere && (ticket.at>through || ticket.at<coverFrom))) continue;
						const group=ticket.archive?ledger.archive:ledger.live;
						const r=group.get(k);
						if (r && ticket.at>=through-7*MINUTE_MS &&
							!warm.has([...r.slice(0,3),Math.floor(ticket.at/30000)*30000].join(":"))) continue;
						group.delete(k); ledger.seen.delete(k);
					}
				}
				return data;
			} catch (error) {
				if (denied(error)) {
					lane.revoked = true;
					ledger.live.clear();ledger.archive.clear();ledger.seen.clear();
					queryClient.getQueryCache().find({queryKey:key, exact:true})?.setState({data:undefined, dataUpdatedAt:0});
				}
				if (!signal.aborted) {
					lane.failures++;
					lane.until = Date.now() + Math.min(MAX_RETRY_MS, FRESH_MS * 2 ** lane.failures);
				}
				throw error;
			} finally {
				clearTimeout(timeout);
				signal.removeEventListener("abort", cancel);
			}
		},
	});
	// No second HTTP hook or cursor: this subscriber only overlays observations
	// and asks the same React Query to repair. It never advances its HTTP cursor.
	const canStream = enabled && period === "1d" && streamable(query.data) && !denied(query.error) && hasTransport;
	const readAgain = query.refetch;
	useEffect(() => {
		if (!canStream || !subscribeTaskLatency) return;
		const k = JSON.parse(slot);
		let ready=false, lastRecent=0, lastStamp=0, lastAttempt=-Infinity;
		let dispose: (()=>void) | undefined;
		const state=()=>queryClient.getQueryState<TaskLatencyResponse>(k);
		const stop=()=>{
			dispose?.();dispose=undefined;
			ready=false;lastRecent=0;lastStamp=0;
		};
		const check=()=>{
			const q=state(), now=Date.now(), data=q?.data;
			if (document.hidden || navigator.onLine===false || !q || !data?.window || denied(q.error)) {
				stop();
				return;
			}
			const on=streamable(data) && now<(data.live_ws_until??0);
			if (!on) stop();
			else dispose??=subscribeTaskLatency(id,listener);
			if (q.fetchStatus!=="idle" || now<lane.until || now-lastAttempt<FRESH_MS) return;
			// Query dataUpdatedAt is updated only by HTTP. Real-time observations
			// use a local overlay and cannot starve this archive/permission audit.
			const healthy=on && ready && lastRecent>0 && now-lastRecent<SILENT_MS &&
				data.series.every(t=>t.kind==="tcp" || t.kind==="icmp");
			if (now-q.dataUpdatedAt<(healthy?AUDIT_MS:FRESH_MS)) return;
			lastAttempt=now;
			void readAgain({cancelRefetch:false});
		};
		const listener=(event:TaskLatencyEvent)=>{
			if (document.hidden) return;
			if (event.type==="disconnected") {ready=false;lastRecent=0;lastStamp=0;return;}
			if (event.type==="ready") {ready=true;return;}
			if (event.type!=="frame" || event.node!==id || !ready) return;
			const current=state()?.data,now=Date.now();
			if (!current || !streamable(current) || now>=(current.live_ws_until??0)) return;
			const known=new Set(current.series.map(t=>[t.task_id,t.series_id,t.revision].join(":")));
			const live=event.live.filter(r=>known.has(r.slice(0,3).join(":")));
			for (const r of live) {
				if (r[3]>lastStamp && r[3]>=now-SILENT_MS && r[3]<=now+MINUTE_MS) {
					lastStamp=r[3];lastRecent=now;
				}
			}
			if (addLatencyFrame(ledger,{...event,live,archive:[]},now)) bump(v=>v+1);
		};
		const visibility=()=>{
			if (document.hidden || navigator.onLine===false) stop();
			else check();
		};
		visibility();
		const timer=window.setInterval(check,CHECK_MS);
		document.addEventListener("visibilitychange",visibility);
		window.addEventListener("online",visibility);
		window.addEventListener("offline",visibility);
		return ()=>{dispose?.();window.clearInterval(timer);
			document.removeEventListener("visibilitychange",visibility);
			window.removeEventListener("online",visibility);window.removeEventListener("offline",visibility);};
	},[canStream,id,slot,lane,ledger,queryClient,readAgain,subscribeTaskLatency]);
	const displayed=useMemo(()=>!query.data?.window || !liveVersion ? query.data :
		projectTaskLatency(query.data,ledger,Date.now()),[query.data,liveVersion,ledger,query.dataUpdatedAt]);
	// Keep only a few usable inactive windows. Retaining one after a route
	// change lets a revisited detail screen fill its gap like a hidden tab.
	useEffect(() => {
		const inactive = queryClient.getQueryCache().findAll({ queryKey:[namespace] })
			.filter((entry) => !entry.getObserversCount());
		const current = inactive
			.filter((entry) => entry.queryKey[1] === origin && entry.queryKey[2] === scope)
			.sort((a,b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
		const keep = new Set(current.slice(0, INACTIVE_SEEDS));
		for (const entry of inactive)
			if (!keep.has(entry)) queryClient.removeQueries({ queryKey:entry.queryKey, exact:true });
	}, [queryClient, namespace, origin, scope, query.dataUpdatedAt]);
	return {
		...query,
		// Ordinary transport failures preserve the graph; access failures do not.
		data: lane.revoked || denied(query.error) ? undefined : displayed,
		refreshFull: () => {
			const current = queryClient.getQueryState(key);
			if (!enabled || current?.fetchStatus !== "idle") return;
			lane.force = true;
			void query.refetch({ cancelRefetch: false });
		},
	};
}
