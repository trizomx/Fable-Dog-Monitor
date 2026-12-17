import { MAX_MONITOR_SNAPSHOT_NODES } from '../features/monitoring/snapshot.js';
import { MAX_TASKS_PER_NODE, MONITOR_ID } from '../features/monitoring/protocol.js';

const key = node => 'node:'+node;

// Internal binding only. Public authorization stays in the Worker, and
// callers can ask only for explicit, already-filtered node ids.
export class MonitorSnapshot {
  constructor(ctx) {
    this.storage = ctx.storage;
    this.updates = Promise.resolve();
  }

  async fetch(request) {
    if (request.method !== 'POST') return new Response(null,{status:405});
    const {pathname} = new URL(request.url);
    if (pathname === '/read') {
      const {nodes} = await request.json();
      if (!Array.isArray(nodes) || nodes.length > MAX_MONITOR_SNAPSHOT_NODES ||
          nodes.some(node=>typeof node!=='string' || !MONITOR_ID.test(node))) return new Response(null,{status:400});
      const unique=[...new Set(nodes)];
      const batches=[];
      for (let i=0;i<unique.length;i+=64) batches.push(this.storage.get(unique.slice(i,i+64).map(key)));
      const rows=new Map((await Promise.all(batches)).flatMap(m=>[...m]));
      return Response.json({ nodes:Object.fromEntries(unique.flatMap(node=>{
        const row=rows.get(key(node));
        return row ? [[node,row.latest]] : [];
      })) });
    }
    if (pathname !== '/write') return new Response(null,{status:404});

    const {node,version,capturedAt,tasks,latest,appendObservations} = await request.json();
    if (typeof node!=='string' || !MONITOR_ID.test(node) || !Number.isSafeInteger(version) || version<1 ||
        !Number.isSafeInteger(capturedAt) || capturedAt<1 || !latest || typeof latest!=='object' || Array.isArray(latest) ||
        Object.keys(latest).length>MAX_TASKS_PER_NODE ||
        (tasks!==undefined && (!tasks || typeof tasks!=='object' || Array.isArray(tasks) ||
          Object.entries(tasks).length>MAX_TASKS_PER_NODE || Object.entries(tasks).some(([id,revision])=>
            !MONITOR_ID.test(id)||!Number.isSafeInteger(revision)||revision<1))))
      return new Response(null,{status:400});
    // A timed-out source may retry, and an older in-flight publish must not
    // overwrite the new snapshot if it arrives after the newer generation.
    const work=this.updates.then(async ()=>{
      const storageKey=key(node), current=await this.storage.get(storageKey);
      const prevTime=current?.capturedAt??0;
      if (current && (prevTime>capturedAt || (prevTime===capturedAt && current.version>version))) {
        return Response.json({ capturedAt:prevTime,version:current.version },{status:409});
      }
      if (!current || prevTime<capturedAt || current.version<version) {
        // A node restored from backup may publish one new task alongside
        // stale siblings. Keep the newest checked_at *per current task*.
        const active=tasks??Object.fromEntries(Object.entries(latest).map(([id,v])=>[id,v?.revision]));
        const projected=Object.fromEntries(Object.entries(active).flatMap(([id,revision])=>{
          const prev=current?.latest?.[id], incoming=latest[id];
          const valid=v=>v?.revision===revision&&Number.isSafeInteger(v?.checked_at);
          // Direct archive identity is (task, revision, checked_at).
          // An ACK can be lost after projection succeeds. In that case a
          // refreshed capturedAt must not replace the already-projected full
          // observation ring with the request's single raw observation.
          if (valid(prev)&&valid(incoming)&&prev.checked_at===incoming.checked_at&&
              (appendObservations===true||prev.monitor_direct===true)) return [[id,prev]];
          const candidates=[incoming,prev].filter(valid);
          const newest=candidates.reduce((a,b)=>!a||b.checked_at>a.checked_at?b:a,null);
          if (appendObservations===true && newest===incoming && newest?.checked_at>(valid(prev)?prev.checked_at:0)) {
            const prior=valid(prev) ? prev.link_observations??[] : [];
            newest.link_observations=[...prior,[newest.checked_at,newest.ok,newest.packets_sent,newest.packets_lost,
              newest.ok?newest.latency_ms:null]].slice(-81);
          }
          return newest?[[id,newest]]:[];
        }));
        await this.storage.put(storageKey,{version,capturedAt,latest:projected});
      }
      return new Response(null,{status:204});
    });
    this.updates=work.catch(()=>{});
    return work;
  }
}
