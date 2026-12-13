// Optional preview: per-node reports are acknowledged only after the DO
// persists them. D1 stores closed, idempotent blocks, not individual probes.
export const BLOCK = 300_000;
export const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const PACKED_FINE_AGE=25*HOUR;
export const PACKED_HOUR_AGE=30*DAY;
export const bucket = (at, size = BLOCK) => Math.floor(at / size) * size;
const schemas = new WeakMap();
const ddl = [
  'CREATE TABLE IF NOT EXISTS monitor_packed_blocks (node_id TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(node_id,at)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS monitor_packed_blocks_age ON monitor_packed_blocks(at)',
  'CREATE TABLE IF NOT EXISTS monitor_packed_hours (node_id TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(node_id,at)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS monitor_packed_hours_age ON monitor_packed_hours(at)'
];

export function packedCutover(env) {
  const n = Number(env?.MONITOR_PACKED_FROM);
  return env?.MONITOR_BUFFER && Number.isSafeInteger(n) && n > 0 && n % HOUR === 0 ? n : null;
}

// A forward-only cutback keeps the local binding and both history readers.
export function packedEnd(env) {
  const n=Number(env?.MONITOR_PACKED_UNTIL), from=packedCutover(env);
  return from!==null && Number.isSafeInteger(n) && n>from && n%HOUR===0 ? n : null;
}

export function packedContext(env, now = Date.now()) {
  const from = packedCutover(env);
  return from !== null && from <= now ? { from, until:packedEnd(env), env } : null;
}

export async function ensurePacked(db) {
  let wait = schemas.get(db);
  if (!wait) {
    wait = db.batch(ddl.map(sql => db.prepare(sql))).catch(err => { schemas.delete(db); throw err; });
    schemas.set(db, wait);
  }
  await wait;
}

export function stubFor(env, node) {
  return env.MONITOR_BUFFER.get(env.MONITOR_BUFFER.idFromName(node));
}

export async function readHot(context, node, since = null) {
  if (!context) return null;
  const response = await stubFor(context.env, node).fetch('https://monitor.internal/latest'+(since===null?'':'?since='+since));
  if (!response.ok) throw new Error('monitor hot read failed');
  return response.json();
}

export const sampleKey = s => [s[0], s[2], s[3]].join(':');
export const ordered = input => [...new Map(input.map(s => [sampleKey(s), s])).values()]
  .sort((a,b) => a[3]-b[3] || a[0].localeCompare(b[0]) || a[2]-b[2]);

// Prefer an already committed live sample over an older restored copy of
// the same slot; a true live point can still replace a historical estimate.
export function mergePackedSamples(committed,pending) {
  const result=new Map();
  for (const row of [...committed,...pending]) {
    const position=[row[0],row[2],bucket(row[3],30_000)].join(':');
    const found=result.get(position);
    if (!found || (found[9]===0 && row[9]!==0)) result.set(position,row);
  }
  return ordered([...result.values()]);
}

export async function reconcilePackedHot(db, blocks) {
  if (!blocks.length) return blocks;
  const {results}=await db.prepare(`WITH requested AS (
    SELECT json_extract(value,'$[0]') AS node_id,json_extract(value,'$[1]') AS at FROM json_each(?)
  ) SELECT b.node_id,b.at,b.payload FROM requested r CROSS JOIN monitor_packed_blocks b WHERE b.node_id=r.node_id AND b.at=r.at`)
    .bind(JSON.stringify(blocks.map(([node,at])=>[node,at]))).all();
  const sealed=new Map(results.map(row=>[row.node_id+':'+row.at,JSON.parse(row.payload)]));
  return blocks.map(([node,at,samples])=>{
    const current=sealed.get(node+':'+at);
    return [node,at,current?mergePackedSamples(current,samples):samples];
  });
}

// [task, series, revision, time, ok, latency, sent, lost, code]
export function hourlyStats(samples) {
  const groups = new Map();
  for (const s of ordered(samples)) {
    const half = bucket(s[3], HOUR / 2);
    const key = [s[0],s[1],half].join(':');
    const out = groups.get(key) || [s[0],s[1],half,0,0,0,0,0,0];
    out[3]++;
    out[4] += s[4];
    if (s[4] && s[5] !== null) { out[5] += s[5]; out[6]++; }
    out[7] += s[6] ?? 0; out[8] += s[7] ?? 0;
    groups.set(key,out);
  }
  return [...groups.values()];
}

// Keep small per-block contributions inside closed hours. Replacing a late
// block then stays exact even when original fine rows have already expired.
export function mergeHourlyContributions(blocks) {
  const groups=new Map();
  for (const b of Object.keys(blocks).sort((a,b)=>Number(a)-Number(b))) {
    for (const row of blocks[b]) {
      const key=row.slice(0,3).join(':');
      const next=groups.get(key)??[...row.slice(0,3),0,0,0,0,0,0];
      for (let i=3;i<9;i++) next[i]+=row[i];
      groups.set(key,next);
    }
  }
  return [...groups.values()];
}

const quote = x => "'" + String(x).replaceAll("'", "''") + "'";
const val = (alias,i) => "json_extract(" + alias + ".value,'$[" + i + "]')";
const cols = (alias,n) => Array.from({length:n},(_,i)=>val(alias,i)).join(',');
const range = (from,to,node, size) =>
  'at BETWEEN ' + bucket(from,size) + ' AND ' + bucket(to,size) + (node ? ' AND node_id=' + quote(node) : '');

// Restrict physical reads before opening JSON. The caller reconciles hot
// samples with each overlapping sealed block before hot takes precedence.
export function packedSources(context, { node, from, now, grain = 0, hotParameter = null }) {
  if (!context) return { hour:'monitor_hourly', fine:'monitor_subhour' };
  const cutoff = context.from;
  const until = context.until;
  const legacyBoundary = '(bucket_start < '+cutoff+(until ? ' OR bucket_start >= '+until : '')+')';
  const packedNow = Math.min(now,until===null||until===undefined?now:until-1);
  const hourNow = bucket(now,HOUR);
  const open = hotParameter || "'{}'";
  const hotNode = quote(node ?? '');
  const hotBlocks = node
    ? 'SELECT ' + hotNode + ' node_id,CAST(j.key AS INTEGER) at,j.value payload FROM json_each(' + open + ') j'
    : hotParameter ? "SELECT json_extract(j.value,'$[0]') node_id,CAST(json_extract(j.value,'$[1]') AS INTEGER) at,json_extract(j.value,'$[2]') payload FROM json_each(" + open + ') j'
    : "SELECT '' node_id,0 at,'[]' payload WHERE 0";
  const raw = (start,end) => '(' +
    'SELECT b.node_id,b.at,b.payload FROM monitor_packed_blocks b WHERE ' + range(start,end,node,BLOCK) +
    (hotParameter ? ' AND NOT EXISTS(SELECT 1 FROM (' + hotBlocks + ') z WHERE z.at=b.at AND z.node_id=b.node_id)' : '') +
    ' UNION ALL SELECT h.node_id,h.at,h.payload FROM (' + hotBlocks + ') h WHERE ' + range(start,end,node,BLOCK) + ')';
  const hourRows = '(SELECT h.node_id,' + cols('s',9) + ' FROM monitor_packed_hours h,json_each(CASE WHEN json_type(h.payload,\'$.s\')=\'array\' THEN json_extract(h.payload,\'$.s\') ELSE h.payload END) s WHERE ' +
    range(Math.max(from,cutoff),Math.min(hourNow-1,packedNow),node,HOUR) +
    ' UNION ALL SELECT b.node_id,' + val('s',0) + ',' + val('s',1) + ',(CAST(' + val('s',3) +
    ' AS INTEGER)/1800000)*1800000,COUNT(*),SUM(' + val('s',4) + '),SUM(CASE WHEN ' + val('s',4) + '=1 THEN ' + val('s',5) +
    ' ELSE 0 END),SUM(CASE WHEN ' + val('s',4) + '=1 THEN 1 ELSE 0 END),SUM(COALESCE(' + val('s',6) +
    ',0)),SUM(COALESCE(' + val('s',7) + ',0)) FROM ' + raw(Math.max(hourNow-HOUR,cutoff),packedNow) +
    ' b,json_each(b.payload) s WHERE CAST('+val('s',3)+' AS INTEGER)<='+now+
    ' AND NOT EXISTS(SELECT 1 FROM monitor_packed_hours p WHERE p.node_id=b.node_id AND p.at=(b.at/3600000)*3600000) GROUP BY 1,2,3,4)';
  const summary = 'WITH packed(node_id,task_id,series_id,half,total_count,ok_count,latency_sum,latency_count,packets_sent,packets_lost) AS ' + hourRows;
  const legacyNode = node ? ' AND node_id=' + quote(node) : '';
  const startHour = bucket(from,HOUR);
  const hour = '(' + summary +
    ' SELECT task_id,series_id,bucket_start,node_id,ok_count,total_count,latency_sum,latency_count,packets_sent,packets_lost FROM monitor_hourly WHERE bucket_start >= ' + startHour + ' AND ' + legacyBoundary + legacyNode +
    ' UNION ALL SELECT task_id,series_id,(half/3600000)*3600000,node_id,SUM(ok_count),SUM(total_count),SUM(latency_sum),SUM(latency_count),SUM(packets_sent),SUM(packets_lost) FROM packed GROUP BY 1,2,3,4)';
  const fineSelect = grain === 1800000
    ? summary + ' SELECT node_id,task_id,series_id,1800000 grain_ms,half bucket_start,total_count,latency_sum,latency_count,packets_sent,packets_lost FROM packed'
    : 'SELECT b.node_id,' + val('s',0) + ' task_id,' + val('s',1) + ' series_id,30000 grain_ms,(CAST(' + val('s',3) +
      ' AS INTEGER)/30000)*30000 bucket_start,COUNT(*) total_count,SUM(CASE WHEN ' + val('s',4) + '=1 THEN ' + val('s',5) +
      ' ELSE 0 END) latency_sum,SUM(' + val('s',4) + ') latency_count,SUM(COALESCE(' + val('s',6) + ',0)) packets_sent,SUM(COALESCE(' + val('s',7) +
      ',0)) packets_lost FROM ' + raw(Math.max(startHour,cutoff),packedNow) + ' b,json_each(b.payload) s WHERE CAST('+val('s',3)+' AS INTEGER)<='+now+' GROUP BY 1,2,3,4,5';
  const fine = '(' + fineSelect +
    ' UNION ALL SELECT node_id,task_id,series_id,grain_ms,bucket_start,total_count,latency_sum,latency_count,packets_sent,packets_lost FROM monitor_subhour WHERE bucket_start >= ' +
    startHour + ' AND ' + legacyBoundary + ' AND grain_ms=' + grain + legacyNode + ')';
  return { hour, fine };
}

export async function prunePacked(db, now) {
  if (!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='monitor_packed_blocks'").first()) return;
  for (const [table, age] of [['monitor_packed_blocks',PACKED_FINE_AGE],['monitor_packed_hours',PACKED_HOUR_AGE]]) {
    await db.prepare('DELETE FROM ' + table + ' WHERE (node_id,at) IN (SELECT node_id,at FROM ' + table + ' WHERE at<? ORDER BY at LIMIT 1000)')
      .bind(bucket(now-age, table.endsWith('hours') ? HOUR : BLOCK)).run();
  }
}
