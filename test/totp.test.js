import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { handleAdminAPI, sanitizeAdminSettings } from '../src/handlers/admin.js';
import { hashPassword } from '../src/utils/common.js';
import { generateToken } from '../src/middleware/auth.js';
import { beginTotpLogin } from '../src/features/totp/handlers.js';
import { codeAt, matchStep } from '../src/features/totp/crypto.js';
import { IMPORTABLE_SITE_FIELDS, SITE_FIELDS } from '../src/utils/settings.js';

const base32='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function independentCode(secret,now){
  const bits=[...secret].map(c=>base32.indexOf(c).toString(2).padStart(5,'0')).join('');
  const bytes=Buffer.from(bits.match(/.{8}/g).map(byte=>parseInt(byte,2)));
  const tick=Buffer.alloc(8);tick.writeBigUInt64BE(BigInt(Math.floor(now/30000)));
  const mac=createHmac('sha1',bytes).update(tick).digest(), offset=mac.at(-1)&15;
  return String((mac.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');
}
test('RFC 6238 SHA1 published timestamps, six-digit truncation, ±1 step only', async()=>{
  const seed='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for(const [time,expected] of [[59,'287082'],[1111111109,'081804'],[1111111111,'050471'],[1234567890,'005924'],[2000000000,'279037'],[20000000000,'353130']])
    assert.equal(await codeAt(seed,Math.floor(time/30)),expected);
  const now=1700000000000, step=Math.floor(now/30000);
  for(const d of [-2,-1,0,1,2]) assert.equal(await matchStep(seed,independentCode(seed,now+d*30000),now),Math.abs(d)<=1?step+d:-1);
});
test('D1 read failures cannot silently fall back to password-only',async()=>{
  const r=await beginTotpLogin({env:{},sys:{}});assert.equal(r.status,503);assert.equal(r.headers.has('Set-Cookie'),false);
});
test('actual admin API and Miniflare D1: enrollment, login, race, recovery, reset, deletion, independence of signing key', async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{DB:'fable-totp-test'}});
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('DB'),env={DB:db,API_SECRET:'local-test-deployment-key'};
  const pw='local-test-account-password',sys={username:'admin',password:await hashPassword(pw),jwt_secret:'A'.repeat(40)};
  let now=1800000000000;const original=Date.now;Date.now=()=>now;t.after(()=>{Date.now=original});
  async function act(action,extra={},token=null,currentSys=sys,extraHeaders={}) {
    const req=new Request('https://monitor.test/admin/api',{method:'POST',headers:{
      'Content-Type':'application/json',Origin:'https://monitor.test',...(token?{Authorization:'Bearer '+token}:{}),...extraHeaders
    },body:JSON.stringify({action,...extra})});
    const res=await handleAdminAPI(req,env,currentSys);
    const data=await res.json();
    return {status:res.status,data,cookie:res.headers.get('Set-Cookie'),cache:res.headers.get('Cache-Control')};
  }
  const login=()=>act('login',{username:'admin',password:pw});
  const verify=(ticket,code)=>act('totp_login_verify',{challenge:ticket,code});
  const ticket=async()=>{const r=await login();assert.ok(r.data.totpRequired);assert.ok(!r.data.token&&!r.cookie);return r.data.challenge};
  const code=seed=>independentCode(seed,now);
  const dayStep=()=>{now+=65000};
  let r=await login(),admin=r.data.token;
  assert.ok(admin&&r.cookie);assert.equal((await act('totp_status')).status,401);
  assert.deepEqual((await act('totp_status',{},admin)).data,{enabled:false,recoveryRemaining:0});
  assert.equal((await act('totp_setup',{password:env.API_SECRET},admin,{...sys,password:''})).status,409);
  assert.equal((await act('totp_setup',{password:'not-right'},admin)).status,422);
  const setup=await act('totp_setup',{password:pw},admin); assert.equal(setup.status,200);
  const seed=setup.data.secret;assert.equal(new URL(setup.data.uri).searchParams.get('secret'),seed);
  assert.ok(setup.cache.includes('no-store'));
  assert.ok((await login()).data.token,'unconfirmed seed does not prevent login');
  assert.equal((await act('totp_confirm',{code:code(seed)},await generateToken(env,sys))).status,410,'pending enrollment bound to the same session');
  assert.equal((await act('totp_confirm',{code:'wrong'},admin)).status,422);
  r=await act('totp_confirm',{code:code(seed)},admin);assert.equal(r.status,200);
  const recovery=r.data.recoveryCodes;
  assert.equal(new Set(recovery).size,8);
  const stored=await db.prepare('SELECT * FROM admin_totp WHERE id=1').first();
  assert.ok(!JSON.stringify(stored).includes(seed));assert.ok(!stored.recovery.includes(recovery[0].replace(/-/g,'')));
  assert.ok(!SITE_FIELDS.some(k=>k.includes('totp'))&&!IMPORTABLE_SITE_FIELDS.some(k=>k.includes('totp')));
  assert.ok(!Object.keys(sanitizeAdminSettings(sys)).some(k=>k.includes('totp') || ['password','jwt_secret'].includes(k)));
  const same=await ticket();assert.equal((await verify(same,code(seed))).status,422,'enrollment code already consumed');
  assert.equal((await act('totp_status',{},same)).status,401,'partial ticket is not a session');
  assert.equal((await act('totp_delete',{password:pw},admin)).status,422);
  dayStep();
  const [one,two]=await Promise.all([ticket(),ticket()]);
  const concurrent=await Promise.all([verify(one,code(seed)),verify(two,code(seed))]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,422]); const win=concurrent.findIndex(r=>r.status===200);
  assert.ok(concurrent[win].data.token&&concurrent[win].cookie);
  assert.equal((await verify([one,two][win],recovery[0])).status,410,'ticket cannot issue twice');
  assert.equal((await act('totp_reset',{password:pw,code:code(seed)},admin)).status,422,'no login/management replay');
  const expired=await ticket();now+=300001;assert.equal((await verify(expired,recovery[0])).status,410);
  const oldAccount=await ticket();
  const altered=await act('totp_login_verify',{challenge:oldAccount,code:recovery[0]},null,{...sys,password:'other hash'});
  assert.equal(altered.status,410);
  // Recovery consumption must remain one-use even with two simultaneous tickets.
  const [r1,r2]=await Promise.all([ticket(),ticket()]);
  const rescued=await Promise.all([verify(r1,recovery[0]),verify(r2,recovery[0])]);
  assert.deepEqual(rescued.map(r=>r.status).sort(),[200,422]);
  assert.equal((await act('totp_status',{},admin)).data.recoveryRemaining,7);
  const guesses=await ticket();
  for(let i=0;i<5;i++) assert.equal((await verify(guesses,'bad')).status,422);
  assert.equal((await verify(guesses,recovery[1])).status,410);
  dayStep();
  const oldTicket=await ticket();
  const changed=await act('totp_reset',{password:pw,code:recovery[1]},admin);assert.equal(changed.status,200);
  const next=changed.data.secret;assert.notEqual(next,seed);
  assert.ok((await verify(await ticket(),code(seed))).data.token,'old factor works until replacement is proven');
  r=await act('totp_confirm',{code:code(next)},admin);assert.equal(r.status,200);const newCodes=r.data.recoveryCodes;
  assert.equal((await verify(oldTicket,newCodes[0])).status,410);
  dayStep();
  assert.equal((await verify(await ticket(),recovery[2])).status,422,'old recovery set invalidated');
  sys.jwt_secret='B'.repeat(40);
  assert.equal((await act('totp_status',{},admin)).status,401);
  admin=(await verify(await ticket(),code(next))).data.token;assert.ok(admin,'new JWT key does not invalidate the seed');
  env.API_SECRET='rotated-local-deployment-secret';
  dayStep();
  const failedKey=await verify(await ticket(),code(next));assert.equal(failedKey.status,503);assert.ok(!failedKey.cookie);
  assert.ok((await verify(await ticket(),newCodes[1])).data.token,'recovery remains usable after storage key loss');
  assert.equal((await act('totp_delete',{code:newCodes[0],password:'wrong'},admin)).status,422);
  assert.equal((await act('totp_delete',{code:newCodes[0],password:pw},admin)).status,200);
  assert.deepEqual((await act('totp_status',{},admin)).data,{enabled:false,recoveryRemaining:0});
  assert.ok((await login()).data.token);
  const cleared=await db.prepare('SELECT seed,recovery,pending FROM admin_totp WHERE id=1').first();
  assert.deepEqual(cleared,{seed:'',recovery:'[]',pending:null});
  dayStep();
  const flood=await Promise.all(Array.from({length:10},()=>act('totp_setup',{password:'wrong'},admin)));
  assert.equal(flood.filter(r=>r.status===422).length,8);assert.equal(flood.filter(r=>r.status===429).length,2);
});
