import { getAuthenticatedToken, validateCredentials } from '../../middleware/auth.js';
import { ensure, reserve, state, useFactor } from './store.js';
import { digest, matchStep, newSecret, randomId, recoveryCode, seal, unseal } from './crypto.js';

const json = (value, status=200) => Response.json(value, { status, headers: {
  'Cache-Control': 'private, no-store', ...status === 429 ? {'Retry-After':'60'} : {}
}});
const fail = (key, status=400) => json({ error: key, code: status }, status);
const limited = () => fail('totpRateLimited',429);
const username = (env,sys) => sys?.username || env.API_USER_NAME || 'admin';
const binding = (env,sys,extra='') => digest(JSON.stringify(['totp-v1',username(env,sys),sys?.password || env.API_SECRET,extra]));
const timeout = 5 * 60000;
const unavailable = () => fail('totpUnavailable',503);

// Called only after password + any existing Turnstile requirement have succeeded.
// Never mark this intermediate response as authenticated or issue a cookie/JWT.
export async function beginTotpLogin({env,sys}) {
  try {
    const db = env.DB;
    await ensure(db);
    const active = await db.prepare('SELECT gen FROM admin_totp WHERE id=1').first();
    if (!active) return unavailable();
    if (!active.gen) return null;
    if (!await reserve(db,'login-begin',12)) return limited();
    const ticket = randomId(), now = Date.now();
    await db.batch([
      db.prepare('DELETE FROM admin_totp_logins WHERE expires <= ?').bind(now),
      db.prepare('INSERT INTO admin_totp_logins(ticket,binding,gen,expires) VALUES(?,?,?,?)')
        .bind(await digest(ticket),await binding(env,sys),active.gen,now+timeout)
    ]);
    return json({totpRequired:true,challenge:ticket});
  } catch { return unavailable(); }
}

// A login ticket is purpose-specific opaque random data, NOT a JWT. Never hand
// it to the normal session verifier. Factor consumption and final ticket claim
// are conditional writes so neither is usable twice across Worker instances.
export async function finishTotpLogin({env,sys,data}, issueSession) {
  try {
    const db=env.DB, {challenge,code}=data;
    if (typeof challenge !== 'string' || !/^[a-f0-9]{48}$/.test(challenge)) return fail('totpExpired',410);
    await ensure(db);
    const key=await digest(challenge);
    const challengeRow=await db.prepare(`UPDATE admin_totp_logins SET tries=tries+1
      WHERE ticket=? AND binding=? AND gen=(SELECT gen FROM admin_totp WHERE id=1)
      AND expires>? AND tries<5 RETURNING gen`).bind(key,await binding(env,sys),Date.now()).first();
    if (!challengeRow) return fail('totpExpired',410);
    if (!await reserve(db,'login-verify',10)) return limited();
    const row=await state(db);
    if (!row || row.gen !== challengeRow.gen || !await useFactor(db,env,row,code)) return fail('totpInvalid',422);
    const consumed=await db.prepare(`DELETE FROM admin_totp_logins WHERE ticket=? AND expires>?
      AND gen=(SELECT gen FROM admin_totp WHERE id=1) RETURNING ticket`).bind(key,Date.now()).first();
    if (!consumed) return fail('totpExpired',410);
    return await issueSession();
  } catch { return unavailable(); }
}
async function manage({request,env,sys,data}) {
  const db=env.DB;
  // Management is called after normal administrator authentication in admin.js.
  // Reject browser cross-origin form submissions; explicit authenticated API
  // clients and the multi-endpoint dashboard may use a bearer token.
  const origin=request.headers.get('Origin');
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json') ||
    (origin && origin!==new URL(request.url).origin && !request.headers.get('Authorization')?.startsWith('Bearer '))) return fail('totpInvalidRequest');
  await ensure(db);
  const row=await state(db);
  if (!row) return unavailable();
  const active=Boolean(row.seed);
  if (data.action==='totp_status') return json({ enabled:active, recoveryRemaining:JSON.parse(row.recovery).length });
  const token=await getAuthenticatedToken(request,env,sys);
  if (!token) return fail('Unauthorized',401);
  const owner=await binding(env,sys,token);
  if (data.action==='totp_confirm') {
    if (!row.pending || row.expires<=Date.now() || row.owner!==owner) return fail('totpExpired',410);
    if (!await reserve(db,'enroll-confirm',6)) return limited();
    const candidateStep=await matchStep(await unseal(env,row.pending),data.code);
    if (candidateStep<0) return fail('totpInvalid',422);
    const codes=Array.from({length:8},recoveryCode);
    const hashes=await Promise.all(codes.map(c=>digest(c.replace(/-/g,''))));
    const changed=await db.prepare(`UPDATE admin_totp SET gen=?,seed=pending,last_step=?,recovery=?,pending=NULL,owner=NULL,expires=NULL
      WHERE id=1 AND gen=? AND pending=? AND owner=? AND expires>? RETURNING id`)
      .bind(randomId(),candidateStep,JSON.stringify(hashes),row.gen,row.pending,owner,Date.now()).first();
    return changed ? json({enabled:true,recoveryCodes:codes}) : fail('totpExpired',410);
  }
  if (!['totp_setup','totp_reset','totp_delete'].includes(data.action)) return fail('unknownAction');
  if ((data.action==='totp_setup')===active) return fail('totpStateChanged',409);
  // The bootstrap API secret may be visible to dashboard administrators and is
  // shared with Agents, so it must not be used as fresh account reauthentication.
  if (!sys?.password) return fail('totpSetAdminPassword',409);
  if (!await reserve(db,'manage',8)) return limited();
  if (typeof data.password!=='string' || !data.password || data.password.length>2048 ||
      !(await validateCredentials(username(env,sys),data.password,env,sys)).valid) return fail('totpReauthFailed',422);
  if (active && !await useFactor(db,env,row,data.code)) return fail('totpReauthFailed',422);
  if (data.action==='totp_delete') {
    const changed=await db.prepare(`UPDATE admin_totp SET gen='',seed='',last_step=-1,recovery='[]',pending=NULL,owner=NULL,expires=NULL
      WHERE id=1 AND gen=? RETURNING id`).bind(row.gen).first();
    return changed ? json({enabled:false}) : fail('totpStateChanged',409);
  }
  const secret=newSecret(), sealed=await seal(env,secret);
  const changed=await db.prepare('UPDATE admin_totp SET pending=?,owner=?,expires=? WHERE id=1 AND gen=? RETURNING id')
    .bind(sealed,owner,Date.now()+timeout,row.gen).first();
  if (!changed) return fail('totpStateChanged',409);
  // Limit the human-readable label (not the credential identity) for QR capacity.
  const issuer='Fable Dog Monitor', account=Array.from(username(env,sys)).slice(0,32).join('')+'@'+new URL(request.url).hostname;
  const uri='otpauth://totp/'+encodeURIComponent(issuer)+':'+encodeURIComponent(account)+'?'+new URLSearchParams({
    secret,issuer,algorithm:'SHA1',digits:'6',period:'30'
  });
  return json({secret,uri,expiresIn:timeout/1000});
}
export async function handleTotpAction(context) {
  try { return await manage(context); } catch { return unavailable(); }
}
