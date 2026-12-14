import { monitorSnapshotStub } from '../features/monitoring/snapshot.js';
import { bucket, BLOCK, HOUR, PACKED_FINE_AGE, PACKED_HOUR_AGE, ensurePacked, hourlyStats, mergeHourlyContributions, mergePackedSamples, ordered, packedCutover, packedEnd, sampleKey } from '../features/monitoring/packed.js';
import { MAX_RESULT_AGE_MS, MONITOR_ID, MONITOR_TRACE_KINDS } from '../features/monitoring/protocol.js';
import { listMonitorPlan } from '../features/monitoring/store.js';

const REPLAY_AGE = 24 * HOUR;
const MAX_NODE_BLOCKS = 24;
const MAX_REPLAY_BLOCKS = 18;
const encoder = new TextEncoder();
const MAX_BLOCK_EVENTS = 144; // 12 eligible tasks × at most one sample per 30s bin, plus boundary room.
const stateKey = 'monitor-packed-v1';
const initial = () => ({ node:null, blocks:{}, basis:{}, latest:{}, dirty:{} });
const sealSQL=`INSERT INTO monitor_packed_blocks(node_id,at,payload) VALUES(?,?,?)
 ON CONFLICT(node_id,at) DO UPDATE SET payload=excluded.payload WHERE monitor_packed_blocks.payload=?`;
async function hashBlock(payload) {
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(payload)));
  return [...bytes].map(b=>b.toString(16).padStart(2,'0')).join('');
}
async function sealBlock(db,node,at,pending,now,basis) {
  for (let attempt=0;attempt<4;attempt++) {
    const row=await db.prepare('SELECT payload FROM monitor_packed_blocks WHERE node_id=? AND at=?').bind(node,at).first();
    const old=row?.payload??null;
    // Never resurrect expired fine history from a restored buffer.
    if (old===null && at<bucket(now-PACKED_FINE_AGE)) {
      return {sums:hourlyStats(pending),hash:await hashBlock(JSON.stringify(pending)),basis};
    }
    const merged=mergePackedSamples(old===null?[]:JSON.parse(old),pending);
    const payload=JSON.stringify(merged);
    if (payload===old) return {sums:hourlyStats(merged),hash:await hashBlock(payload),basis};
    const written=await db.prepare(sealSQL).bind(node,at,payload,old).run();
    if (written.meta?.changes) return {sums:hourlyStats(merged),hash:await hashBlock(payload),basis};
  }
  throw new Error('packed block changed during reconciliation');
}

const upsert = (table) => 'INSERT INTO ' + table +
  ' (node_id,at,payload) VALUES(?,?,?) ON CONFLICT(node_id,at) DO UPDATE SET payload=excluded.payload WHERE payload<>excluded.payload';

export class MonitorBuffer {
  constructor(ctx,env) {
    this.ctx = ctx;
    this.env = env;
    this.storage = ctx.storage;
    this.running = Promise.resolve();
    this.publishedVersion = 0;
    this.inlinePending = new Set();
  }

  serialize(op) {
    const p = this.running.then(op);
    this.running = p.catch(()=>{});
    return p;
  }

  snapshotPending(state) {
    return Boolean(this.env.MONITOR_SNAPSHOT && (state.snapshotVersion??0) > Math.max(state.snapshotPublished??0,this.publishedVersion));
  }

  async publishSnapshot(state) {
    if (!this.snapshotPending(state) || !state.snapshotCapturedAt) return;
    const hub=monitorSnapshotStub(this.env);
    try {
      const response=await hub.fetch('https://monitor-snapshot.internal/write',{
        method:'POST',body:JSON.stringify({node:state.node,version:state.snapshotVersion,capturedAt:state.snapshotCapturedAt,tasks:state.snapshotTasks,latest:state.latest}),
        signal:AbortSignal.timeout(1500)
      });
      if (response.ok) this.publishedVersion=state.snapshotVersion;
      else if (response.status===409) {
        const current=await response.json();
        // A confirmed newer generation means this older retry is obsolete.
        // A genuine post-restore live report carries a fresh Worker timestamp.
        if (current.capturedAt>state.snapshotCapturedAt ||
            (current.capturedAt===state.snapshotCapturedAt && current.version>state.snapshotVersion))
          this.publishedVersion=state.snapshotVersion;
      }
    } catch {
      // The node already acknowledged only durable samples. A failure here
      // keeps the version pending; the next report or alarm republishes it.
    }
  }

  fetch(request) {
    return this.serialize(async () => {
      const {pathname:path,searchParams} = new URL(request.url);
      const state = await this.storage.get(stateKey) || initial();
      if (path === '/latest' && request.method === 'GET') {
        const since=searchParams.get('since');
        const blocks=since===null?{}:Object.fromEntries(Object.entries(state.blocks).filter(([at])=>Number(at)>=Number(since)));
        return Response.json({ latest:state.latest, blocks });
      }
      if (request.method !== 'POST') return new Response(null,{status:404});
      if (path === '/reports-inline') {
        const {node, live, history, replayId, now} = await request.json();
        const primary = await this.ingest(state, node, live, false, now);
        if (!primary.ok) return primary;
        const previous = replayId && Object.hasOwn(state.inlineReceipts??{}, replayId)
          ? state.inlineReceipts[replayId] : null;
        const historyReceipt = previous?.expiresAt > now ? previous : null;
        if (!historyReceipt && history?.length && replayId && !this.inlinePending.has(replayId)) {
          this.inlinePending.add(replayId);
          // The live receipt must not wait for the replay read, write or ACK.
          // Schedule behind this serialized live ingestion, then return.
          const job = this.serialize(async () => {
            const persisted = await this.storage.get(stateKey) || initial();
            if (!(persisted.inlineReceipts?.[replayId]?.expiresAt > now)) {
              await this.ingest(persisted, node, history, true, now, replayId);
            }
          }).catch(() => {}).finally(() => this.inlinePending.delete(replayId));
          if (typeof this.ctx.waitUntil === 'function') this.ctx.waitUntil(job);
        }
        return Response.json({live:await primary.json(), historyReceipt});
      }
      if (path !== '/reports') return new Response(null,{status:404});
      const { node, events, replay, now } = await request.json();
      return this.ingest(state, node, events, replay, now);
    });
  }

  async ingest(state, node, events, replay, now, receiptId = null) {
      const from = packedCutover(this.env);
      const until = packedEnd(this.env);
      if (!MONITOR_ID.test(node) || (state.node && state.node !== node) || !from || (replay && from > now)) return new Response(null,{status:409});
      state.node = node;
      const plan = new Map((await listMonitorPlan(this.env.DB,node,true,true,true)).map(x=>[x.id,x]));
      const accepted=[], rejected=[];
      let modified=false;
      const sealed=new Map();
      state.basis??={};
      for (const e of events) {
        const identity={id:e.id,revision:e.revision,checked_at:e.checked_at};
        const t=plan.get(e.id);
        if (e.checked_at < Math.max(from,now-(replay ? REPLAY_AGE : MAX_RESULT_AGE_MS)) || e.checked_at > now+60_000 || (until && e.checked_at>=until)) {
          rejected.push({...identity,code:'stale_time'}); continue;
        }
        if (!t || e.revision !== t.revision) {
          rejected.push({...identity,code:'unassigned_stale_or_repeat'}); continue;
        }
        const last=state.latest[e.id];
        const measured=t.kind==='icmp' || (MONITOR_TRACE_KINDS.includes(t.kind) && e.ok && e.packets_sent===2 && e.packets_lost>=0 && e.packets_lost<=1);
        const at=bucket(e.checked_at);
        const s=[e.id,t.series_id,e.revision,e.checked_at,e.ok?1:0,e.latency_ms,measured?e.packets_sent:null,measured?e.packets_lost:null,e.code,replay?0:1];
        let block=state.blocks[at];
        if (!block && at<bucket(now)) {
          if (!sealed.has(at)) {
            await ensurePacked(this.env.DB);
            const row=await this.env.DB.prepare('SELECT payload FROM monitor_packed_blocks WHERE node_id=? AND at=?').bind(node,at).first();
            sealed.set(at,row?JSON.parse(row.payload):[]);
            if (row&&!state.basis[at]) state.basis[at]=await hashBlock(row.payload);
          }
          block=sealed.get(at);
        }
        block ??= [];
        const sameBin=block.find(x=>x[0]===e.id && x[2]===e.revision && bucket(x[3],30_000)===bucket(e.checked_at,30_000));
        if (sameBin && (replay || sameBin[9]!==0)) {
          const duplicate=sampleKey(sameBin)===sampleKey(s);
          (replay&&duplicate?accepted:rejected).push(replay&&duplicate?identity:{...identity,code:'unassigned_stale_or_repeat'});
          continue;
        }
        if (!replay && last?.revision===e.revision && e.checked_at < last.checked_at+Math.max(45_000,t.interval_seconds*750)) {
          rejected.push({...identity,code:'unassigned_stale_or_repeat'}); continue;
        }
        if ((!state.blocks[at] && Object.keys(state.blocks).length >= (replay?MAX_REPLAY_BLOCKS:MAX_NODE_BLOCKS)) ||
            (!sameBin && block.length>=MAX_BLOCK_EVENTS)) {
          // Reserve both bytes and slots for current live blocks.
          return new Response(null,{status:503});
        }
        // A delayed historical copy cannot add another point when live has
        // already occupied its bin. If history arrived first, live replaces it.
        state.blocks[at]=ordered([...block.filter(x=>x!==sameBin),s]);
        if (!replay) {
          const recent=last?.revision===e.revision ? last.link_observations : [];
          state.latest[e.id]={
            ...identity,ok:s[4],latency_ms:s[5],packets_sent:s[6],packets_lost:s[7],code:e.code,
            link_observations:[...recent,[s[3],s[4],s[6],s[7],s[4]?s[5]:null]].slice(-81)
          };
        }
        accepted.push(identity); modified=true;
      }
      if (receiptId) {
        const receipts = Object.entries(state.inlineReceipts??{}).filter(([,r])=>r.expiresAt>now).slice(-7);
        state.inlineReceipts = Object.fromEntries([...receipts,[receiptId,{accepted:accepted.length,rejected:rejected.length,expiresAt:now+REPLAY_AGE}]]);
        // Record terminal accepted/rejected status with the accepted samples
        // in one output-gated storage write. Failed ingestion has no receipt.
      }
      if (modified || receiptId) {
        if (!replay && this.env.MONITOR_SNAPSHOT) {
          state.snapshotVersion=(state.snapshotVersion??0)+1;
          state.snapshotCapturedAt=Math.max(now,state.snapshotCapturedAt??0);
          state.snapshotTasks=Object.fromEntries([...plan].map(([id,t])=>[id,t.revision]));
        }
        if (this.publishedVersion>(state.snapshotPublished??0)) state.snapshotPublished=this.publishedVersion;
        for (const id of Object.keys(state.latest)) if (!plan.has(id)) delete state.latest[id];
        // Leave a reserved band so queued historical replay cannot fill
        // the per-key DO storage limit ahead of live reports.
        if (encoder.encode(JSON.stringify(state)).byteLength > (replay?72:112)*1024) return new Response(null,{status:503});
        // Install an alarm before persisting. A crash between the two can
        // produce an empty alarm, but never a persisted block without a wake.
        if (modified && await this.storage.getAlarm()===null) await this.storage.setAlarm(bucket(now)+BLOCK+1000);
        await this.storage.put(stateKey,state);
      }
      if (!replay) await this.publishSnapshot(state);
      return Response.json({accepted,rejected});
  }

  alarm() {
    return this.serialize(async ()=>{
      const state=await this.storage.get(stateKey);
      if (!state?.node) return;
      const now=Date.now();
      const before=state.snapshotPublished??0;
      await this.publishSnapshot(state);
      if (this.publishedVersion>before) state.snapshotPublished=this.publishedVersion;
      try {
        const flushed=await this.flush(state,now);
        if (!flushed && (state.snapshotPublished??0)>before) await this.storage.put(stateKey,state);
      } catch {
        // A daily quota failure can exceed the runtime's short automatic
        // retry window. Keep the durable queue and retry on the next slot.
        await this.storage.setAlarm(bucket(Date.now())+BLOCK+1000);
        return;
      }
      if (Object.keys(state.blocks).length || Object.keys(state.dirty).length || this.snapshotPending(state)) await this.storage.setAlarm(bucket(Date.now())+BLOCK+1000);
    });
  }

  async flush(state, now) {
    const db=this.env.DB;
    await ensurePacked(db);
    // One older block plus the normal just-closed live block per node/window.
    // Closed replay hours are recomputed from original samples, not added twice.
    const candidates=Object.keys(state.blocks).map(Number).filter(at=>at<bucket(now)).sort((a,b)=>a-b);
    const newest=bucket(now)-BLOCK;
    const old=candidates.find(at=>at!==newest);
    const due=[...(candidates.includes(newest)?[newest]:[]),...(old===undefined?[]:[old])];
    // The old experimental state had only hour ids. The preview never
    // shipped; reject that state rather than make a potentially lossy merge.
    if (Array.isArray(state.dirty)) {
      if (state.dirty.length) throw new Error('migration of unsealed preview not supported');
      state.dirty={};
    }
    for (const at of due) {
      if (at>=bucket(now-PACKED_HOUR_AGE,HOUR)) {
        state.dirty[at]=await sealBlock(db,state.node,at,state.blocks[at],now,state.basis?.[at]??null);
      }
      delete state.blocks[at];
      if (state.basis) delete state.basis[at];
    }
    const hours=[...new Set(Object.keys(state.dirty).map(at=>bucket(Number(at),HOUR)))].filter(h=>
      h<bucket(now,HOUR) && !Object.keys(state.blocks).some(at=>bucket(Number(at),HOUR)===h)
    );
    for (const h of hours) {
      const row=await db.prepare('SELECT payload FROM monitor_packed_hours WHERE node_id=? AND at=?').bind(state.node,h).first();
      const existing=row ? JSON.parse(row.payload) : null;
      if (existing&&!existing.b) throw new Error('cannot safely merge an unversioned packed hour');
      const contributions={...existing?.b}, hashes={...existing?.v};
      const {results:sealed}=await db.prepare('SELECT at,payload FROM monitor_packed_blocks WHERE node_id=? AND at>=? AND at<? ORDER BY at')
        .bind(state.node,h,h+HOUR).all();
      const raw=new Map(sealed.map(r=>[String(r.at),r.payload]));
      for (const [at,value] of Object.entries(state.dirty)) {
        if (bucket(Number(at),HOUR)!==h) continue;
        const current=raw.get(at);
        if (current) {
          // Restored dirty markers cannot replace newer sealed data.
          contributions[at]=hourlyStats(JSON.parse(current));
          hashes[at]=await hashBlock(current);
        } else if (!Object.hasOwn(contributions,at) || (hashes[at] && hashes[at]===value?.basis)) {
          // With fine rows pruned, add a confirmed late block only when no
          // earlier block existed, or the admitted base matches its hash.
          contributions[at]=Array.isArray(value)?value:value.sums;
          if (value?.hash) hashes[at]=value.hash;
        }
        delete state.dirty[at];
      }
      if (h>=bucket(now-PACKED_HOUR_AGE,HOUR)) {
        const payload={s:mergeHourlyContributions(contributions),b:contributions,v:hashes};
        await db.prepare(upsert('monitor_packed_hours')).bind(state.node,h,JSON.stringify(payload)).run();
      }
    }
    if (due.length || hours.length) await this.storage.put(stateKey,state);
    return Boolean(due.length || hours.length);
  }
}
