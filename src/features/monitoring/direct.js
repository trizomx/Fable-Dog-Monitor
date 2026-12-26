import { BLOCK, HOUR, bucket } from './packed.js';
import { MONITOR_ID, MONITOR_LEASE_SECONDS, MonitorInputError, parseMonitorResultBatch } from './protocol.js';

export const MONITOR_DIRECT_CAPABILITY_HEADER = 'X-Monitor-Blocks';
export const MONITOR_DIRECT_MAX_NODES = 17;
export const MONITOR_DIRECT_REPLAY_AGE = 24 * HOUR;
export const MONITOR_DIRECT_CLOSE_GRACE = 120000;
const MAX_HISTORY_ROWS = 120;
const maxWireBytes = 16384; // Shared HTTP/WSS optional reporting envelope.
const maxStorageBytes = 131072;
const encoder = new TextEncoder();
const schemas = new WeakMap();
const statements = [
  'CREATE TABLE IF NOT EXISTS monitor_direct_control (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)))',

  'CREATE TABLE IF NOT EXISTS monitor_direct_epochs (node_id TEXT NOT NULL, starts INTEGER NOT NULL, owned INTEGER NOT NULL CHECK(owned IN (0,1)), roster TEXT NOT NULL, PRIMARY KEY(node_id,starts)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS monitor_direct_owned_starts ON monitor_direct_epochs(node_id,starts) WHERE owned=1',
  'CREATE TABLE IF NOT EXISTS monitor_direct_blocks (node_id TEXT NOT NULL, at INTEGER NOT NULL, epoch INTEGER NOT NULL, events TEXT NOT NULL CHECK(length(CAST(events AS BLOB))<=131072), summary_5m TEXT, PRIMARY KEY(node_id,at)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS monitor_direct_blocks_age ON monitor_direct_blocks(at)',
  'CREATE TABLE IF NOT EXISTS monitor_direct_hours (node_id TEXT NOT NULL, at INTEGER NOT NULL, summary TEXT NOT NULL, PRIMARY KEY(node_id,at)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS monitor_direct_hours_age ON monitor_direct_hours(at)',
  'CREATE TABLE IF NOT EXISTS monitor_direct_dirty (at INTEGER NOT NULL, node_id TEXT NOT NULL, generation INTEGER NOT NULL, PRIMARY KEY(at,node_id)) WITHOUT ROWID',
  ...['INSERT','UPDATE'].map(op=>`CREATE TRIGGER IF NOT EXISTS monitor_direct_dirty_${op.toLowerCase()} AFTER ${op} ON monitor_direct_blocks
    BEGIN INSERT INTO monitor_direct_dirty(at,node_id,generation) VALUES ((new.at/3600000)*3600000,new.node_id,1)
    ON CONFLICT(at,node_id) DO UPDATE SET generation=generation+1; END`)
];

const conflict = () => new MonitorInputError('monitorDirectOwnershipConflict',409);
const malformed = () => new MonitorInputError('monitorDirectInvalidBlock',400);
const initial = Object.freeze({ starts:0,d1:false,tasks:Object.freeze([]) });

export async function ensureDirect(db) {
  let ready=schemas.get(db);
  if (!ready) {
    ready=(async()=>{
      await db.batch(statements.map(sql=>db.prepare(sql)));
      const exists=()=>db.prepare("SELECT 1 FROM pragma_table_info('monitor_direct_blocks') WHERE name='summary_5m'").first();
      if (!await exists()) {
        try { await db.prepare('ALTER TABLE monitor_direct_blocks ADD COLUMN summary_5m TEXT').run(); }
        catch (err) { if (!await exists()) throw err; } // concurrent Worker migrated first
      }
      // Old rollout/rollback binaries can change events without touching the
      // new column. Invalidate even an equal-length legacy overwrite.
      await db.prepare(`CREATE TRIGGER IF NOT EXISTS monitor_direct_summary_invalidate
        AFTER UPDATE OF events ON monitor_direct_blocks
        WHEN new.events<>old.events AND new.summary_5m IS NOT NULL AND new.summary_5m=old.summary_5m
        BEGIN UPDATE monitor_direct_blocks SET summary_5m=NULL WHERE node_id=new.node_id AND at=new.at; END`).run();
    })().catch(err=>{schemas.delete(db);throw err;});
    schemas.set(db,ready);
  }
  await ready;
  schemaVisibility.set(db,{exists:true});
}

// Worst case use the 36-byte protocol UUID, safe timestamp/revision,
// fixed result fields, JSON overhead and one previous 10s completion.
// Reserve ~1 KiB of the metrics lane; no second healthy upload planned.
export function directPlanBudget(tasks) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length>12 ||
      new Set(tasks.map(t=>t.id)).size!==tasks.length) return {fits:false};
  let samples=0;
  for (const t of tasks) {
    if (!MONITOR_ID.test(t.id) || !Number.isSafeInteger(t.revision) || t.revision<1 || t.revision>2147483647 ||
        !Number.isSafeInteger(t.series_id) || t.series_id<1 ||
        ![30,60].includes(t.interval_seconds) || !['icmp','tcp','http'].includes(t.kind) ||
        !Number.isInteger(t.timeout_seconds) || t.timeout_seconds<1 || t.timeout_seconds>10) return {fits:false};
    samples+=300/t.interval_seconds+1;
  }
  const wireBytes=1024+193*samples, packedBytes=2+353*samples;
  return {samples,wireBytes,packedBytes,fits:samples<=MAX_HISTORY_ROWS && wireBytes<=maxWireBytes && packedBytes<=maxStorageBytes};
}

const schemaVisibility = new WeakMap();

// Turning off admission never removes the previously issued authority.
export async function hasDirectFence(env,_node,now) {
  const db=env.DB;
  const known=schemaVisibility.get(db);
  if (known && (known.exists||known.until>now)) return known.exists;
  const exists=Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='monitor_direct_epochs'").first());
  schemaVisibility.set(db,{exists,until:now+60000});
  return exists;
}

const cutoffAfter = now => bucket(now+(MONITOR_LEASE_SECONDS+60)*1000)+BLOCK;
const enabledSQL="COALESCE((SELECT enabled FROM monitor_direct_control WHERE id=1),1)";
const epochHead="SELECT starts,owned,roster FROM monitor_direct_epochs WHERE node_id=? ORDER BY starts DESC LIMIT 1";
export async function readDirectControl(db,now=Date.now()) {
  if (!await hasDirectFence({DB:db},null,now)) return {enabled:true,maxNodes:MONITOR_DIRECT_MAX_NODES,cutbackAt:null};
  await ensureDirect(db);
  const row=await db.prepare("SELECT "+enabledSQL+" enabled,(SELECT MAX(starts) FROM monitor_direct_epochs e WHERE e.owned=0 AND e.starts>?1 AND e.starts=(SELECT MAX(x.starts) FROM monitor_direct_epochs x WHERE x.node_id=e.node_id)) last_cutback").bind(now).first();
  return {enabled:row.enabled===1,maxNodes:MONITOR_DIRECT_MAX_NODES,cutbackAt:row.enabled===0?row.last_cutback??null:null};
}

export async function setDirectControl(db,enabled,now=Date.now()) {
  if (typeof enabled!=='boolean') throw new MonitorInputError('monitorDirectInvalidSetting',400);
  await ensureDirect(db);
  const save=db.prepare("INSERT INTO monitor_direct_control(id,enabled) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled WHERE enabled<>excluded.enabled").bind(Number(enabled));
  if (enabled) await save.run();
  else {
    // Policy and cutbacks are atomic. Offline agents do not need to GET
    // their plans for the authoritative cutback to take effect.
    await db.batch([save,db.prepare(`INSERT INTO monitor_direct_epochs(node_id,starts,owned,roster)
      SELECT e.node_id,MAX(?1,e.starts+?2),0,'[]' FROM monitor_direct_epochs e
      WHERE e.owned=1 AND e.starts=(SELECT MAX(x.starts) FROM monitor_direct_epochs x WHERE x.node_id=e.node_id)
      AND (SELECT COUNT(*) FROM monitor_direct_epochs x WHERE x.node_id=e.node_id)<128`).bind(cutoffAfter(now),BLOCK)]);
  }
  return readDirectControl(db,now);
}

export async function directPlansForAgent(env,node,tasks,wanted,now,allowNew=true) {
  if (!(allowNew&&wanted&&directPlanBudget(tasks).fits) && !await hasDirectFence(env,node,now)) return null;
  const db=env.DB;
  await assignDirectEpoch(db,node,tasks,wanted,now,allowNew);
  const lookback=bucket(now-MONITOR_DIRECT_REPLAY_AGE);
  const rows=(await db.prepare('SELECT starts,owned,roster FROM monitor_direct_epochs WHERE node_id=? AND starts>=COALESCE((SELECT MAX(starts) FROM monitor_direct_epochs WHERE node_id=? AND starts<=?),0) ORDER BY starts LIMIT 129').bind(node,node,lookback).all()).results;
  if (!rows.length) return null;
  if (rows.length>128) throw conflict();
  const active=rows.findLast(row=>row.starts<=now);
  const next=rows.find(row=>row.starts>now);
  // Current full plan stays bounded. Old/future fences need IDs only, and
  // are replayed into the Agent's append-only local authority.
  const roster=active?.owned===1 ? JSON.parse(active.roster) : null;
  const kept=roster?tasks.filter(t=>roster.some(old=>old.id===t.id&&old.revision===t.revision)):tasks;
  return {epochs:rows.map(r=>({starts:r.starts,d1:r.owned===1})),active:active?.starts??0,activeD1:active?.owned===1,
    lease:next?Math.max(1,Math.min(MONITOR_LEASE_SECONDS,Math.floor((next.starts-now)/1000))):MONITOR_LEASE_SECONDS,
    tasks:kept};
}

export async function hasDirectSamples(env,node,samples,now) {
  if (!samples.length || !await hasDirectFence(env,node,now)) return false;
  const stamps=samples.map(r=>r.checked_at);
  const owner=await directWindow(env.DB,node,Math.min(...stamps),Math.max(...stamps));
  return stamps.some(stamp=>owner(stamp).d1);
}

const canonical = tasks => tasks.map(t => ({
  id:t.id, revision:t.revision, series_id:t.series_id, kind:t.kind, target:t.target,
  interval_seconds:t.interval_seconds, timeout_seconds:t.timeout_seconds
})).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
const decode = row => row ? {starts:row.starts,d1:row.owned===1,tasks:JSON.parse(row.roster)} : initial;

export async function directEpochAt(db,node,stamp) {
  await ensureDirect(db);
  const row=await db.prepare('SELECT starts,owned,roster FROM monitor_direct_epochs WHERE node_id=? AND starts<=? ORDER BY starts DESC LIMIT 1')
    .bind(node,stamp).first();
  return decode(row);
}

export async function directWindow(db,node,low,high) {
  await ensureDirect(db);
  const {results}=await db.prepare('SELECT starts,owned,roster FROM monitor_direct_epochs WHERE node_id=? AND starts BETWEEN COALESCE((SELECT MAX(starts) FROM monitor_direct_epochs WHERE node_id=? AND starts<=?),0) AND ? ORDER BY starts LIMIT 129')
    .bind(node,node,low,high).all();
  if (results.length>128) throw conflict();
  const plans=results.map(decode);
  return stamp=>plans.findLast(x=>x.starts<=stamp)??initial;
}

// Reader looks up only timestamps/owner; never loads a roster or expands
// both archives for a node without ownership in the requested interval.
export async function directHistorySpans(db,node,low,high) {
  await ensureDirect(db);
  const {results}=await db.prepare('SELECT starts,owned FROM monitor_direct_epochs WHERE node_id=? AND starts BETWEEN COALESCE((SELECT MAX(starts) FROM monitor_direct_epochs WHERE node_id=? AND starts<=?),0) AND ? ORDER BY starts LIMIT 129')
    .bind(node,node,low,high).all();
  if (results.length>128) throw conflict();
  const direct=[],legacy=[];
  let begin=low,owned=false;
  for (const row of results) {
    const boundary=Math.max(low,row.starts);
    if (begin<boundary && owned!==(row.owned===1)) (owned?direct:legacy).push([begin,boundary-1]);
    if (owned!==(row.owned===1)) begin=boundary;
    owned=row.owned===1;
  }
  if (begin<=high) (owned?direct:legacy).push([begin,high]);
  return {direct,legacy};
}

// One D1 lookup for explicitly scoped admin nodes before asking any of
// their old Buffer objects to wake. Mixed windows still keep legacy hot.
export async function neededLegacyHotNodes(db,nodes,from,now) {
  if (!nodes.length) return new Set();
  await ensureDirect(db);
  const sql=`SELECT j.value node_id FROM json_each(?1) j WHERE COALESCE(
    (SELECT e.owned FROM monitor_direct_epochs e WHERE e.node_id=j.value AND e.starts<=?2 ORDER BY e.starts DESC LIMIT 1),0)=0
    OR EXISTS(SELECT 1 FROM monitor_direct_epochs e WHERE e.node_id=j.value AND e.starts>?2 AND e.starts<=?3 AND e.owned=0)`;
  const {results}=await db.prepare(sql).bind(JSON.stringify(nodes),from,now).all();
  return new Set(results.map(row=>row.node_id));
}

// Internal, service-controlled call only, never from a client's claimed
// roster. Plan cannot change already-issued ownership. Schedule far enough
// ahead for the current Agent lease, including a bounded clock skew.
export async function assignDirectEpoch(db,node,tasks,wanted,now,allowNew=true) {
  if (!MONITOR_ID.test(node) || !Number.isSafeInteger(now) || now<=0) throw malformed();
  await ensureDirect(db);
  const head=await db.prepare(epochHead).bind(node).first();
  const fits=wanted&&directPlanBudget(tasks).fits;
  const proposed=fits?JSON.stringify(canonical(tasks)):'[]';
  const available=fits&&(allowNew||(head?.owned===1&&head.roster===proposed));
  const setting=available?await db.prepare("SELECT "+enabledSQL+" enabled").first():null;
  const eligible=Boolean(available && setting?.enabled===1);
  const offered=eligible?proposed:'[]';
  if (!head && !eligible) return initial;
  // Renewing an unchanged roster consumes no epoch and remains possible at
  // the cap. Reserve the very last slot for a future-only rollback. If an
  // edited roster cannot claim D1, use that slot for legacy instead.
  if (head && head.owned===Number(eligible) && head.roster===offered) return decode(head);
  // Only a genuine roster change needs the bounded epoch count.
  const epochCount=eligible&&head ? (await db.prepare("SELECT COUNT(*) n FROM monitor_direct_epochs WHERE node_id=?").bind(node).first()).n : 0;
  const d1=eligible && epochCount<127;
  const roster=d1 ? offered : '[]';
  if (head && head.owned===Number(d1) && head.roster===roster) return decode(head);
  const starts=Math.max(cutoffAfter(now),(head?.starts??0)+BLOCK);
  // Count actual registered nodes once, indexed by each node's last
  // effective owner and future reservations. Do not scan the epoch history
  // of a full cohort on every unsuccessful plan refresh.
  const result=await db.prepare(`INSERT INTO monitor_direct_epochs(node_id,starts,owned,roster)
    SELECT ?1,?2,?3,?4 WHERE COALESCE((SELECT MAX(starts) FROM monitor_direct_epochs WHERE node_id=?1),0)=?5
    AND (SELECT COUNT(*) FROM monitor_direct_epochs WHERE node_id=?1)<CASE WHEN ?3=1 THEN 127 ELSE 128 END
    AND (?3=0 OR (${enabledSQL}=1 AND (SELECT COUNT(*) FROM (
      SELECT s.id FROM servers s WHERE s.id<>?1 AND
      (COALESCE((SELECT e.owned FROM monitor_direct_epochs e WHERE e.node_id=s.id AND e.starts<=?2
        ORDER BY e.starts DESC LIMIT 1),0)=1
       OR EXISTS(SELECT 1 FROM monitor_direct_epochs e INDEXED BY monitor_direct_owned_starts
         WHERE e.node_id=s.id AND e.starts>?2 AND e.owned=1))
      LIMIT ?6
    ))<?6))`)
    .bind(node,starts,Number(d1),roster,head?.starts??0,MONITOR_DIRECT_MAX_NODES).run();
  if (result.meta?.changes!==1) {
    // Losing an optional admission does not cut short a normal Agent lease.
    // Use the authoritative head after any concurrent winner or opt-out.
    return decode(await db.prepare(epochHead).bind(node).first());
  }
  return decode({starts,owned:Number(d1),roster});
}

// The same physical row atomically holds exact sums and the authoritative
// deduped events. The length guard also detects append-only writes by an old
// Worker during a rolling deployment (and allows an exact raw fallback).
const additionSQL=`SELECT json_group_object(incoming.key,json(incoming.value)) FROM json_each(excluded.events) incoming
 WHERE (monitor_direct_blocks.events -> ('$."' || incoming.key || '"')) IS NULL`;
const mergedSQL=`json_patch(monitor_direct_blocks.events,(${additionSQL}))`;
const summarySQL=`(SELECT json_object('n',length(CAST(body.p AS BLOB)),'s',json((
   SELECT json_group_array(json_array(task,series,revision,total,latency,ok,sent,lost)) FROM (
     SELECT j.value->>0 task,j.value->>1 series,j.value->>2 revision,COUNT(*) total,
     SUM(CASE WHEN j.value->>4=1 THEN j.value->>5 ELSE 0 END) latency,SUM(j.value->>4) ok,
     SUM(COALESCE(j.value->>6,0)) sent,SUM(COALESCE(j.value->>7,0)) lost
     FROM json_each(body.p) j GROUP BY 1,2,3 ORDER BY 1,2,3
   )))) FROM (SELECT ${mergedSQL} p) AS body)`;
const mergeSQL=`INSERT INTO monitor_direct_blocks(node_id,at,epoch,events,summary_5m) VALUES (?,?,?,?,?)
 ON CONFLICT(node_id,at) DO UPDATE SET events=${mergedSQL}, summary_5m=${summarySQL}
 WHERE monitor_direct_blocks.epoch=excluded.epoch AND EXISTS(
 SELECT 1 FROM json_each(excluded.events) incoming
 WHERE (monitor_direct_blocks.events -> ('$."' || incoming.key || '"')) IS NULL)`;

export function summarizeDirectBlock(rows,before=Infinity) {
  const groups=new Map();
  for (const [task,series,revision,at,ok,delay,sent,lost] of Object.values(rows)) {
    if (at>before) continue;
    const key=task+':'+series+':'+revision;
    const a=groups.get(key)??[task,series,revision,0,0,0,0,0];
    a[3]++; if (ok) {a[4]+=delay;a[5]++;}
    a[6]+=sent??0;a[7]+=lost??0;
    groups.set(key,a);
  }
  return [...groups.values()].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:a[1]-b[1]||a[2]-b[2]);
}

const identity = r => ({id:r.id,revision:r.revision,checked_at:r.checked_at});

export async function directDigest(input) {
  const body=encoder.encode(JSON.stringify({schema:input.schema,results:input.results}));
  const hash=await crypto.subtle.digest('SHA-256',body);
  return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('');
}

// Authoritative caller already authenticated the metrics frame / node.
export async function storeDirectBlock(db,node,input,now) {
  if (!MONITOR_ID.test(node) || !input || !Number.isSafeInteger(input.epoch) ||
      !/^[a-f0-9]{64}$/.test(input.sha256) || encoder.encode(JSON.stringify(input)).byteLength > maxWireBytes)
    throw malformed();
  const events=parseMonitorResultBatch(input,true);
  if (await directDigest(input)!==input.sha256) throw malformed();
  const at=bucket(events[0].checked_at);
  if (at+BLOCK+MONITOR_DIRECT_CLOSE_GRACE>now || at<bucket(now-MONITOR_DIRECT_REPLAY_AGE)) throw conflict();
  const plan=await directEpochAt(db,node,at);
  if (!plan.d1 || plan.starts!==input.epoch) throw conflict();
  const active=new Map(plan.tasks.map(x=>[x.id,x]));
  const records={};
  for (const e of events) {
    const t=active.get(e.id);
    if (e.revision!==t?.revision) throw conflict();
    records[e.id+':'+e.revision+':'+e.checked_at]=[
      e.id,t.series_id,e.revision,e.checked_at,e.ok?1:0,e.latency_ms,
      t.kind==='icmp'?e.packets_sent:null,t.kind==='icmp'?e.packets_lost:null,e.code,0
    ];
  }
  const payload=JSON.stringify(records);
  if (events.length>MAX_HISTORY_ROWS || encoder.encode(payload).byteLength>maxStorageBytes) throw malformed();
  // Once the bucket is closed its persisted epoch cannot be changed.
  // A retry of exactly committed identities does not consume a row write.
  const frozen=JSON.stringify({n:encoder.encode(payload).byteLength,s:summarizeDirectBlock(records)});
  const result=await db.prepare(mergeSQL).bind(node,at,input.epoch,payload,frozen).run();
  if (!result.meta?.changes) {
    // An unexpected conflicting stored fixture / bad prior migration is not
    // an ACK. Distinguish it from an exact idempotent replay without turning
    // the healthy INSERT path into a read-through cache.
    const actual=await db.prepare('SELECT epoch,events FROM monitor_direct_blocks WHERE node_id=? AND at=?').bind(node,at).first();
    if (actual?.epoch!==input.epoch) throw conflict();
    const existing=JSON.parse(actual.events);
    if (Object.keys(records).some(key=>!Object.hasOwn(existing,key))) throw conflict();
  }
  return {schema:1,epoch:input.epoch,batch_sha256:input.sha256,accepted:events.map(identity),rejected:[]};
}

// Schedule only once per hour. The recompute and marker deletion share a
// transaction; replay arriving later creates a new marker, never erases one.
// An outage holds raw rows until their dirty hour has actually been compacted.
export async function runDirectMaintenance(env,now) {
  if (!await hasDirectFence(env,'',now)) return;
  const db=env.DB;
  await ensureDirect(db);
  const due=(await db.prepare('SELECT node_id,at FROM monitor_direct_dirty WHERE at<? ORDER BY at,node_id LIMIT 64')
    .bind(bucket(now,HOUR)).all()).results;
  for (let i=0;i<due.length;i+=16) {
    const part=due.slice(i,i+16);
    await db.batch(part.flatMap(({node_id,at})=>[
      db.prepare(`INSERT INTO monitor_direct_hours(node_id,at,summary)
       SELECT ?1,?2,json_group_array(json_array(task,series,half,total,ok,delay,points,sent,lost))
       FROM (SELECT json_extract(j.value,'$[0]') task,json_extract(j.value,'$[1]') series,
        (json_extract(j.value,'$[3]')/1800000)*1800000 half,COUNT(*) total,SUM(json_extract(j.value,'$[4]')) ok,
        SUM(CASE WHEN json_extract(j.value,'$[4]')=1 THEN json_extract(j.value,'$[5]') ELSE 0 END) delay,
        SUM(json_extract(j.value,'$[4]')) points,SUM(COALESCE(json_extract(j.value,'$[6]'),0)) sent,
        SUM(COALESCE(json_extract(j.value,'$[7]'),0)) lost FROM monitor_direct_blocks b,json_each(b.events) j
        WHERE b.node_id=?1 AND b.at>=?2 AND b.at<?2+3600000 GROUP BY 1,2,3 ORDER BY 1,2,3)
       WHERE EXISTS(SELECT 1 FROM monitor_direct_dirty WHERE node_id=?1 AND at=?2)
       ON CONFLICT(node_id,at) DO UPDATE SET summary=excluded.summary WHERE summary<>excluded.summary`).bind(node_id,at),
      db.prepare('DELETE FROM monitor_direct_dirty WHERE node_id=? AND at=?').bind(node_id,at)
    ]));
  }
  await db.batch([
    db.prepare(`DELETE FROM monitor_direct_blocks WHERE (node_id,at) IN (
      SELECT b.node_id,b.at FROM monitor_direct_blocks b WHERE b.at<? AND EXISTS(SELECT 1 FROM monitor_direct_hours h
        WHERE h.node_id=b.node_id AND h.at=(b.at/3600000)*3600000) AND NOT EXISTS(SELECT 1 FROM monitor_direct_dirty d
        WHERE d.node_id=b.node_id AND d.at=(b.at/3600000)*3600000) ORDER BY b.at LIMIT 512)`).bind(bucket(now-25*HOUR)),
    db.prepare('DELETE FROM monitor_direct_hours WHERE (node_id,at) IN (SELECT node_id,at FROM monitor_direct_hours WHERE at<? ORDER BY at LIMIT 128)')
      .bind(bucket(now-30*24*HOUR,HOUR))
  ]);
}
