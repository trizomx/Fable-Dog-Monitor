const PATH = '/update/migration';
export const AGENT_MIGRATION_PATH = PATH;
export const AGENT_MIGRATION_PROOF_PATH = PATH + '/proof';
export const MIGRATION_TRIAL_HEADER = 'X-Fable-Migration-Trial';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const NONCE = /^[a-f0-9]{64}$/;
const HOURLY = 3600000;
const FRESH = 12 * 60000;
const PREFIX = 'fable-dog-endpoint-v1';
const enc = new TextEncoder();
const seen = new WeakSet();
const algorithm = { name:'ECDSA', namedCurve:'P-256' };
const signature = { name:'ECDSA', hash:'SHA-256' };
const hex = bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,'0')).join('');
const reply = (data, status=200) => Response.json(data, {status,headers:{'Cache-Control':'private, no-store'}});
const failure = (error,status=400) => reply({ error, code: status }, status);

export function migrationReportURL(value) {
  if (typeof value !== 'string' || value.length > 270) return '';
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash ||
        !u.hostname.includes('.') || /^(?:[0-9.]+)$/.test(u.hostname) ||
        /\.(?:localhost|local|internal|home\.arpa)$/.test(u.hostname) ||
        !u.hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        !['/','/update'].includes(u.pathname)) return '';
    const canonical = u.origin + '/update';
    return value === canonical || value === u.origin || value === u.origin + '/' ? canonical : '';
  } catch { return ''; }
}
function requestReportURL(request) {
  // Only the URL actually routed to this Worker counts. Do not read
  // X-Forwarded-Host, Host override headers or an origin supplied in a body.
  return migrationReportURL(new URL(request.url).origin);
}
async function ensure(db) {
  if (seen.has(db)) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS fable_endpoint_rollouts(
      id TEXT PRIMARY KEY, target TEXT NOT NULL, dry INTEGER NOT NULL, expires INTEGER NOT NULL,
      public_key TEXT NOT NULL, signing_key TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS fable_endpoint_nodes(
      node_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE, endpoint TEXT NOT NULL, allowed INTEGER NOT NULL, seen_at INTEGER NOT NULL,
      rollout_id TEXT REFERENCES fable_endpoint_rollouts(id) ON DELETE SET NULL, source TEXT, state TEXT,
      claim TEXT, detail TEXT, updated_at INTEGER)`),
    db.prepare('CREATE INDEX IF NOT EXISTS fable_endpoint_rollouts_expiry ON fable_endpoint_rollouts(expires)')
  ]);
  seen.add(db);
}
const nodeJobSql = `SELECT n.node_id,n.source,n.endpoint,n.state,n.claim,n.detail,r.id,r.target,r.dry,r.expires,
  r.public_key,r.signing_key FROM fable_endpoint_nodes n JOIN fable_endpoint_rollouts r ON r.id=n.rollout_id WHERE n.node_id=? AND r.id=?`;
const jobFor = (db,node,job) => db.prepare(nodeJobSql).bind(node,job).first();
const validJob = (row,now) => row && row.expires > now;
const terminal = new Set(['applied','tested','failed','declined','cancelled']);
const knownFailures = new Set(['invalid_target','proof_failed','report_failed','local_changed','persist_failed','unavailable','wss_unavailable']);
async function authorized(request, secret) {
  const bearer=request.headers.get('Authorization') || '';
  if (!secret || bearer.length > 4103 || !bearer.startsWith('Bearer ')) return false;
  const [a,b]=await Promise.all([bearer.slice(7),secret].map(s=>crypto.subtle.digest('SHA-256',enc.encode(s))));
  return new Uint8Array(a).reduce((diff,x,i)=>diff | (x ^ new Uint8Array(b)[i]),0) === 0;
}
async function signed(row, nonce, action) {
  const key = await crypto.subtle.importKey('jwk', JSON.parse(row.signing_key), algorithm, false, ['sign']);
  const payload = [PREFIX,action,row.id,row.node_id,row.source,row.target,nonce,row.dry ? 'test' : 'apply'].join('\n');
  return hex(await crypto.subtle.sign(signature,key,enc.encode(payload)));
}
async function makeRollout(request, db, data, now) {
  const target = migrationReportURL(data.target);
  // An administrator starts a migration from the new HTTPS dashboard. This
  // guarantees the target is already routed here without making server-side
  // HTTP requests to user-chosen URLs. The Agent independently proves this.
  if (!target || target !== requestReportURL(request)) return failure('migrationOpenTarget',409);
  if (typeof data.dry !== 'boolean' || !(data.all === true || Array.isArray(data.ids))) return failure('migrationInvalidSelection');
  const ids = data.all === true ? [] : [...new Set(data.ids)];
  if (ids.length > 1000 || (!data.all && (!ids.length || ids.some(id=>typeof id!=='string'||!UUID.test(id))))) return failure('migrationInvalidSelection');
  const key = await crypto.subtle.generateKey(algorithm,true,['sign','verify']);
  const [pub,priv] = await Promise.all([crypto.subtle.exportKey('raw',key.publicKey),crypto.subtle.exportKey('jwk',key.privateKey)]);
  const id = crypto.randomUUID();
  const [,queued] = await db.batch([
    db.prepare(`INSERT INTO fable_endpoint_rollouts(id,target,dry,expires,public_key,signing_key) VALUES(?,?,?,?,?,?)`)
      .bind(id,target,Number(data.dry),now+HOURLY,hex(pub),JSON.stringify(priv)),
    db.prepare(`UPDATE fable_endpoint_nodes SET rollout_id=?,source=endpoint,state='queued',claim=NULL,detail=NULL,updated_at=?
      WHERE allowed=1 AND seen_at>=? AND endpoint<>? AND node_id IN (SELECT id FROM servers)
      AND (?=1 OR node_id IN (SELECT value FROM json_each(?)))
      AND (rollout_id IS NULL OR state IN ('applied','tested','failed','declined','cancelled') OR NOT EXISTS(
        SELECT 1 FROM fable_endpoint_rollouts r WHERE r.id=rollout_id AND r.expires>?))`)
      .bind(id,now,now-FRESH,target,data.all===true?1:0,JSON.stringify(ids),now)
  ]);
  if (!queued.meta?.changes) {
    await db.prepare('DELETE FROM fable_endpoint_rollouts WHERE id=?').bind(id).run();
    return failure('migrationNoEligibleNodes',409);
  }
  return reply({ id, queued:queued.meta.changes });
}
export const migrationAdminActions = Object.fromEntries(['migrationStatus','migrationQueue','migrationCancel'].map(action=>[action,
  async ({request,env,data}) => {
    try {
      const db=env.DB, now=Date.now();
      await ensure(db);
      const origin=requestReportURL(request);
      if (action!=='migrationStatus') {
        const browserOrigin=request.headers.get('Origin');
        const contentType=(request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
        const explicitBearer=(request.headers.get('Authorization') || '').startsWith('Bearer ');
        if (!origin || contentType!=='application/json' ||
          (browserOrigin ? browserOrigin!==new URL(request.url).origin : !explicitBearer)) {
          return failure('migrationInvalidOrigin',403);
        }
      }
      if (action==='migrationQueue') return await makeRollout(request,db,data,now);
      if (action==='migrationCancel') {
        if (typeof data.id!=='string'||!UUID.test(data.id)) return failure('migrationInvalidSelection');
        // A confirmed report may already have been persisted by the Agent.
        // Only queued/verifying nodes can still be cancelled.
        const cancel=await db.prepare(`UPDATE fable_endpoint_nodes SET state='cancelled',updated_at=?
          WHERE rollout_id=? AND state IN ('queued','checking')`).bind(now,data.id).run();
        return reply({ cancelled:cancel.meta?.changes || 0 });
      }
      const {results}=await db.prepare(`SELECT s.id,s.name,n.endpoint,n.allowed,n.seen_at,n.updated_at,n.state,n.detail,
          r.id AS job,r.target,r.expires,r.dry FROM servers s LEFT JOIN fable_endpoint_nodes n ON n.node_id=s.id
          LEFT JOIN fable_endpoint_rollouts r ON r.id=n.rollout_id ORDER BY s.id LIMIT 1001`).all();
      return reply({ target:origin, nodes:results.map(row=>({
        ...row,
        fresh:row.seen_at != null && row.seen_at>=now-FRESH,
        state: row.state && !terminal.has(row.state) && row.expires<=now?'expired':row.state
      })), capped:results.length>1000 });
    } catch { return failure('migrationUnavailable',503); }
  }
]));

export async function handleMigrationAgent(request,env,now=Date.now()) {
  try {
    const source=requestReportURL(request);
    const httpURL=new URL(request.url);
    const node=request.headers.get('X-Server-ID') || '';
    if (!source||httpURL.search||!UUID.test(node)||!['GET','POST'].includes(request.method)) return failure('migrationInvalidRequest');
    if (!await authorized(request,env.API_SECRET)) return failure('migrationUnauthorized',401);
    if (request.headers.get('X-Fable-Migration-Capability')!=='1') return failure('migrationUnsupported',403);
    const db=env.DB;
    await ensure(db);
    if (request.method==='GET') {
      const allowed=request.headers.get('X-Fable-Migration-Allowed')==='1' ? 1 : 0;
      if (!(await db.prepare('SELECT id FROM servers WHERE id=?').bind(node).first())) return failure('migrationUnknownNode',404);
      const job=request.headers.get('X-Fable-Migration-Applied') || '';
      if (UUID.test(job)) await db.prepare(`UPDATE fable_endpoint_nodes
        SET state='applied',endpoint=?,seen_at=?,allowed=?,updated_at=?
        WHERE node_id=? AND rollout_id=? AND state='verified' AND EXISTS (
          SELECT 1 FROM fable_endpoint_rollouts r WHERE r.id=? AND r.target=?
        )`).bind(source,now,allowed,now,node,job,job,source).run();
      await db.prepare(`INSERT INTO fable_endpoint_nodes(node_id,endpoint,allowed,seen_at) VALUES(?,?,?,?)
        ON CONFLICT(node_id) DO UPDATE SET endpoint=excluded.endpoint,allowed=excluded.allowed,seen_at=excluded.seen_at
        WHERE (endpoint=excluded.endpoint AND (allowed<>excluded.allowed OR seen_at<=?)) OR
          (endpoint<>excluded.endpoint AND NOT EXISTS (SELECT 1 FROM fable_endpoint_rollouts r WHERE r.id=rollout_id
            AND r.expires>? AND state IN ('queued','checking','verified')))`)
        .bind(node,source,allowed,now,now-60000,now).run();
      const row=await db.prepare(`SELECT r.id,r.target,r.dry,r.public_key,r.expires FROM fable_endpoint_nodes n
        JOIN fable_endpoint_rollouts r ON n.rollout_id=r.id
        WHERE node_id=? AND n.source=? AND n.state IN ('queued','checking','verified') AND r.expires>?`).bind(node,source,now).first();
      return reply({ job:row || null });
    }
    const id=request.headers.get('X-Fable-Migration-Job') || '';
    const reason=request.headers.get('X-Fable-Migration-Error') || '';
    if (!UUID.test(id)||(!knownFailures.has(reason)&&reason!=='declined')) return failure('migrationInvalidRequest');
    const updated=await db.prepare(`UPDATE fable_endpoint_nodes SET state=?,detail=?,updated_at=?
      WHERE node_id=? AND rollout_id=? AND source=? AND state IN ('queued','checking','verified')`)
      .bind(reason==='declined'?'declined':'failed',reason,now,node,id,source).run();
    return updated.meta?.changes ? reply({ok:true}):failure('migrationJobChanged',409);
  } catch { return failure('migrationUnavailable',503); }
}

export async function handleMigrationProof(request,env,now=Date.now()) {
  try {
    const route=new URL(request.url), target=requestReportURL(request);
    const id=request.headers.get('X-Fable-Migration-Job') || '';
    const node=request.headers.get('X-Server-ID') || '', nonce=request.headers.get('X-Fable-Migration-Nonce') || '';
    if (request.method!=='POST'||route.search||!target||!UUID.test(id)||!UUID.test(node)||!NONCE.test(nonce)) return failure('migrationInvalidRequest');
    const db=env.DB;
    await ensure(db);
    const job=await jobFor(db,node,id);
    if (!validJob(job,now)||job.target!==target||!['queued','checking','verified'].includes(job.state)) return failure('migrationJobChanged',409);
    const row=await db.prepare(`UPDATE fable_endpoint_nodes SET state='checking',claim=?,updated_at=? WHERE node_id=?
      AND rollout_id=? AND state IN ('queued','checking','verified') RETURNING node_id`).bind(nonce,now,node,id).first();
    if (!row) return failure('migrationJobChanged',409);
    return reply({ signature:await signed(job,nonce,'origin') });
  } catch { return failure('migrationUnavailable',503); }
}

export async function validateMigrationTrial(request,env,node,now=Date.now()) {
  const id=request.headers.get(MIGRATION_TRIAL_HEADER) || '', nonce=request.headers.get('X-Fable-Migration-Nonce') || '';
  if (!request.headers.has(MIGRATION_TRIAL_HEADER)) return null;
  if (!UUID.test(node)||!UUID.test(id)||!NONCE.test(nonce)||new URL(request.url).search) return false;
  await ensure(env.DB);
  const job=await jobFor(env.DB,node,id);
  if (!validJob(job,now)||job.target!==requestReportURL(request)||job.claim!==nonce||job.state!=='checking') return false;
  return job;
}

export async function acknowledgeMigrationTrial(env,job,now=Date.now()) {
  const changed=await env.DB.prepare(`UPDATE fable_endpoint_nodes SET state=?,updated_at=?
    WHERE node_id=? AND rollout_id=? AND claim=? AND state='checking' AND EXISTS (
      SELECT 1 FROM fable_endpoint_rollouts WHERE id=? AND expires>?
    ) RETURNING node_id`).bind(job.dry?'tested':'verified',now,job.node_id,job.id,job.claim,job.id,now).first();
  return changed ? signed(job,job.claim,'report') : '';
}
