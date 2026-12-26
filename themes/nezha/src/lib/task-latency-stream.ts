import type { TaskLatencyResponse } from "./monitor-api";

type Point=TaskLatencyResponse["series"][number]["points"][number];
export type LatencyRow=[task:string,series:number,revision:number,stamp:number,latency:number|null,p1:number|null,p2:number|null];
export type TaskLatencyEvent={type:"ready"|"disconnected"}|{
	type:"frame"; node:string; live:LatencyRow[]; archive:LatencyRow[];
};
export type LatencyLedger={live:Map<string,LatencyRow>;archive:Map<string,LatencyRow>;seq:number;seen:Map<string,{seq:number;at:number;archive:boolean}>};
const step=30_000,history=86_400_000;
const bucket=(stamp:number)=>Math.floor(stamp/step)*step;
const tag=(row:LatencyRow)=>row.slice(0,3).join(":");
const bucketKey=(row:LatencyRow)=>tag(row)+":"+bucket(row[3]);
const rounded=(n:number)=>Math.round(n*100)/100;
const finite=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n)&&n>=0;

export function parseTaskLatencyFrame(message:{node?:unknown;live?:unknown;archive?:unknown}): TaskLatencyEvent|null {
	if(typeof message.node!=="string") return null;
	const decode=(list:unknown,archive:boolean):LatencyRow[]=>Array.isArray(list)?list.slice(0,240).filter((row):row is LatencyRow=>{
		if(!Array.isArray(row)||row.length!==7||typeof row[0]!=="string"||
			!Number.isSafeInteger(row[1])||row[1]<1||!Number.isSafeInteger(row[2])||row[2]<1||
			!Number.isSafeInteger(row[3])||(row[4]!==null&&!finite(row[4])))return false;
		if(archive)return row[3]===bucket(row[3])&&(row[5]===null||(finite(row[5])&&row[5]<=100))&&Number.isSafeInteger(row[6])&&row[6]>0;
		return row[5]===null&&row[6]===null||(finite(row[5])&&finite(row[6])&&row[6]<=row[5]);
	}):[];
	return {type:"frame",node:message.node,live:decode(message.live,false),archive:decode(message.archive,true)};
}

export function emptyLatencyLedger():LatencyLedger {return {live:new Map(),archive:new Map(),seq:0,seen:new Map()};}
export function addLatencyFrame(ledger:LatencyLedger,event:Extract<TaskLatencyEvent,{type:"frame"}>,now:number){
	const from=now-history,to=now+60_000;
	let changed=false;
	for(const [key,r] of ledger.archive)if(r[3]<from){ledger.archive.delete(key);ledger.seen.delete(key);changed=true;}
	for(const [key,r] of ledger.live)if(r[3]<from){ledger.live.delete(key);ledger.seen.delete(key);changed=true;}
	for(const row of event.archive){
		if(row[3]<from||row[3]>to)continue;
		const key="a:"+bucketKey(row);
		// The database merge only adds identities, never overwrites an accepted
		// sample. Larger count wins even if responses arrive out of order.
		if((ledger.archive.get(key)?.[6]??0)>=(row[6]??0))continue;
		ledger.archive.set(key,row);ledger.seen.set(key,{seq:++ledger.seq,at:row[3],archive:true});changed=true;
	}
	for(const row of event.live){
		if(row[3]<from||row[3]>to||ledger.archive.has("a:"+bucketKey(row)))continue;
		const key="l:"+tag(row)+":"+row[3];
		if(!ledger.live.has(key)){ledger.live.set(key,row);ledger.seen.set(key,{seq:++ledger.seq,at:row[3],archive:false});changed=true;}
	}
	// Each accepted archive completely covers its aligned buckets.
	for(const [key,row] of ledger.live)if(ledger.archive.has("a:"+bucketKey(row))){ledger.live.delete(key);ledger.seen.delete(key);}
	return changed;
}

function projectOverview(base:TaskLatencyResponse,ledger:LatencyLedger,now:number):TaskLatencyResponse {
	const span=300_000;
	const earliest=Math.ceil((now-history)/span)*span;
	return {...base,series:base.series.map(task=>{
		const byStamp=new Map<number, [number,number|null,number|null,number|null]>();
		for (const [at,ok,sent,lost,latency] of task.preview_samples??[])
			byStamp.set(at,[at,ok===1?latency:null,sent,lost]);
		for (const row of ledger.live.values()) if (row[0]===task.task_id &&
			row[1]===task.series_id && row[2]===task.revision && !byStamp.has(row[3]))
			byStamp.set(row[3],[row[3],row[4],row[5],row[6]]);
		const points=new Map(task.points.filter(p=>p.bucket_start>=earliest).map(p=>[p.bucket_start,p]));
		const hour=new Set(task.points.filter(p=>p.resolution_seconds===3600).map(p=>Math.floor(p.bucket_start/3_600_000)));
		const current=new Map<number,{n:number,total:number,sum:number,sent:number,lost:number}>();
		for (const [at,latency,sent,lost] of byStamp.values()) {
			const key=Math.floor(at/span)*span,existing=points.get(key);
			if (key<earliest || at<now-420_000 || (existing && !existing.provisional) || hour.has(Math.floor(at/3_600_000))) continue;
			const acc=current.get(key)??{n:0,total:0,sum:0,sent:0,lost:0};
			acc.total++;
			if (latency!==null) {acc.n++;acc.sum+=latency;}
			if (sent!==null && lost!==null) {acc.sent+=sent;acc.lost+=lost;}
			current.set(key,acc);
		}
		for (const [key,a] of current) points.set(key,{bucket_start:key,
			avg_latency_ms:a.n?rounded(a.sum/a.n):null,
			packet_loss_pct:task.kind==="icmp"&&a.sent?rounded(100*a.lost/a.sent):null,
			probe_count:a.total,success_count:a.n,provisional:true});
		return {...task,points:[...points.values()].sort((a,b)=>a.bucket_start-b.bucket_start)};
	})};
}

export function projectTaskLatency(base:TaskLatencyResponse,ledger:LatencyLedger,now:number):TaskLatencyResponse {
	if (base.bucket_seconds===300) return projectOverview(base,ledger,now);
	const elapsedWindow=bucket(now-history);
	// Keep historical coarse buckets coarse. A real failed probe is still a
	// data point with null latency, unlike an unobserved bucket (no point).
	const byTask=new Map<string,Map<number,{point:Point}|{n:number,sum:number,sent:number,lost:number}>>();
	for(const row of ledger.archive){
		const r=row[1],id=tag(r), stamp=bucket(r[3]);
		const points=byTask.get(id)??new Map();
		points.set(stamp,{point:{bucket_start:stamp,avg_latency_ms:r[4],packet_loss_pct:r[5]}});
		byTask.set(id,points);
	}
	for(const r of ledger.live.values()){
		const id=tag(r),stamp=bucket(r[3]),points=byTask.get(id)??new Map();
		const acc=points.get(stamp)??{n:0,sum:0,sent:0,lost:0};
		if("point" in acc)continue;
		if(r[4]!==null){acc.n++;acc.sum+=r[4];}
		if(r[5]!=null&&r[6]!=null){acc.sent+=r[5];acc.lost+=r[6];}
		points.set(stamp,acc);byTask.set(id,points);
	}
	return {...base,series:base.series.map(task=>{
		const points=new Map(task.points.filter(p=>p.bucket_start>=elapsedWindow).map(p=>[p.bucket_start,p]));
		const coarse=new Set(task.points.filter(p=>(p.resolution_seconds??0)>=3600).map(p=>Math.floor(p.bucket_start/3_600_000)));
		for(const [at,entry] of byTask.get([task.task_id,task.series_id,task.revision].join(":"))??[]){
			if(at<elapsedWindow||coarse.has(Math.floor(at/3_600_000)))continue;
			if("point" in entry){
				// A delayed frame might have been committed BEFORE the HTTP
				// snapshot, then delivered after it. Do not overwrite an official
				// bucket with that older aggregate. Subsequent HTTP audits pick up
				// real late appends to already populated historical buckets.
				if (!points.has(at) || at>bucket(base.window?.through??0)) points.set(at,entry.point);
				continue;
			}
			// Seed/delta buckets already cover samples at or before their
			// snapshot. Only additive new buckets may use tentative raw events.
			if(points.has(at)&&at<=bucket(base.window?.through??0))continue;
			points.set(at,{bucket_start:at,avg_latency_ms:entry.n?rounded(entry.sum/entry.n):null,
				packet_loss_pct:entry.sent?rounded(100*entry.lost/entry.sent):null});
		}
		return {...task,points:[...points.values()].sort((a,b)=>a.bucket_start-b.bucket_start)};
	})};
}
