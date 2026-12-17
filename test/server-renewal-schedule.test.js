import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { makeRenewalSchedule, nextRenewal, parseRenewalSchedule } from '../src/features/renewal/schedule.js';
import { advanceDueRenewals } from '../src/features/renewal/store.js';
import { checkExpiringServers } from '../src/services/notification.js';
import { clearServersListCache } from '../src/utils/cache.js';
import { parseExpiryWallTime } from '../src/shared/expiry-schedule.js';

test('fixed days and anchored calendar months have distinct, stable boundaries', () => {
  const d=(date)=>({expire_date:date,expire_at_ms:null,expire_timezone:null});
  const next=(node,rule,clock)=>nextRenewal(node,rule,Date.parse(clock))?.expire_date;
  const feb=d('2027-02-02');
  const days=makeRenewalSchedule({mode:'days',interval:30,zone:'UTC'},feb);
  const month=makeRenewalSchedule({mode:'months',interval:1,zone:'UTC'},feb);
  assert.equal(next(feb,days,'2027-02-02T00:00:00Z'),'2027-03-04');
  assert.equal(next(feb,month,'2027-02-02T00:00:00Z'),'2027-03-02');
  assert.equal(next(feb,month,'2027-02-01T23:59:59Z'),undefined);
  const january=d('2027-01-31');
  const anchored=makeRenewalSchedule({mode:'months',interval:1,zone:'Asia/Tokyo'},january);
  assert.equal(next(january,anchored,'2027-01-30T15:00:00Z'),'2027-02-28');
  assert.equal(next(d('2027-02-28'),anchored,'2027-02-28T00:00:00Z'),'2027-03-31');
  assert.equal(next(january,anchored,'2027-04-30T23:00:00Z'),'2027-05-31');
  const preset=makeRenewalSchedule({mode:'months',interval:3,zone:'UTC',day:31},d('2027-01-29'));
  assert.equal(next(d('2027-01-29'),preset,'2027-01-29T00:00:00Z'),'2027-04-30');
  assert.equal(next(d('2027-04-30'),preset,'2027-04-30T00:00:00Z'),'2027-07-31');
  const leap=d('2028-02-29');
  for (const [n,expect] of [[12,'2029-02-28'],[24,'2030-02-28'],[36,'2031-02-28']]) {
    assert.equal(next(leap,makeRenewalSchedule({mode:'months',interval:n,zone:'UTC'},leap),'2028-02-29T00:00:00Z'),expect);
  }
  const dst = parseExpiryWallTime('2027-03-13T12:18:09','America/New_York');
  const elapsed = makeRenewalSchedule({mode:'days',interval:1},dst);
  assert.equal(nextRenewal(dst,elapsed,dst.expire_at_ms-1),null);
  assert.equal(nextRenewal(dst,elapsed,dst.expire_at_ms).expire_at_ms-dst.expire_at_ms,86400000);
  assert.equal(makeRenewalSchedule({mode:'days',interval:0},feb),false);
  assert.equal(makeRenewalSchedule({mode:'months',interval:1,day:32},feb),false);
});

test('D1 keeps legacy behavior and advances opted-in nodes once at due time, including edits and backups', async t => {
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database('DB');
  const env={DB,API_SECRET:'renewal-fixture-only'};
  const url='https://local.invalid', ctx={waitUntil(){}};
  const native=globalThis.fetch;
  t.mock.method(globalThis,'fetch',(input,...args)=>{
    const u=new URL(typeof input==='string'?input:input.url||input);
    return ['github.com','api.github.com','raw.githubusercontent.com'].includes(u.hostname)?Promise.resolve(new Response('{}',{status:503})):native(input,...args);
  });
  await worker.fetch(new Request(url+'/api/config'),env,ctx);
  await saveSiteOptions(DB,{password:'fixture-hash',jwt_secret:'z'.repeat(36),is_public:'true',expire_reminder:'5',
    notification_delivery:{channels:[],routes:{}}});
  const auth='Bearer '+await generateToken(env,await loadSiteSettings(DB));
  const post=(action,data={})=>worker.fetch(new Request(url+'/admin/api',{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify({action,...data})}),env,ctx);
  const id=i=>`00000000-0000-4000-8000-00000000000${i}`;
  const date='2040-01-31', wall=date+'T17:04:26', tz='Asia/Tokyo';
  const ms=Date.parse(wall+'+09:00');
  for(const i of [1,2,3,4]) await DB.prepare('INSERT INTO servers(id,name,is_hidden,auto_renewal,expire_date,history_partition_id) VALUES(?,?,?,?,?,?)')
    .bind(id(i),`Node ${i}`,'0','1',date,i).run();
  const edit=(i,data)=>post('edit',{id:id(i),name:`Node ${i}`,expire_date:date,auto_renewal:'1',billing_cycle:'month',
    is_hidden:'0',collect_interval:0,report_interval:60,wss_report_interval:2,reset_day:1,connection_mode:'http',ping_mode:'tcp',...data});
  const get=i=>DB.prepare('SELECT expire_date,expire_at_ms,expire_timezone,renewal_schedule FROM servers WHERE id=?').bind(id(i)).first();
  const exact={expire_mode:'precise',expire_at_local:wall,expire_timezone:tz};
  assert.equal((await edit(1,{...exact,renewal_schedule:{mode:'months',interval:1,day:999}})).status,400);
  assert.equal((await edit(1,{...exact,renewal_schedule:{mode:'months',interval:1}})).status,200);
  assert.equal((await edit(2,{renewal_schedule:{mode:'manual'}})).status,200);
  assert.equal((await edit(3,{...exact,renewal_schedule:{mode:'days',interval:30}})).status,200);
  assert.equal((await loadSiteSettings(DB)).renewal_schedule_enabled,'true');
  const active=(await get(1)).renewal_schedule;
  const oldEdit=await edit(1,{});
  assert.equal(oldEdit.status,200,await oldEdit.text());
  assert.equal((await get(1)).renewal_schedule,active);
  assert.equal((await get(1)).expire_at_ms,ms);
  clearServersListCache();
  await checkExpiringServers(DB,{now:ms-864e5}); // only legacy uses the old ahead-of-time rule
  assert.equal((await get(1)).expire_date,date);
  assert.equal((await get(2)).expire_date,date);
  assert.equal((await get(3)).expire_date,date);
  assert.equal((await get(4)).expire_date,'2040-02-29');
  assert.equal(await advanceDueRenewals(DB,ms-1),0);
  const raced=await Promise.all([advanceDueRenewals(DB,ms),advanceDueRenewals(DB,ms)]);
  assert.equal(raced[0]+raced[1],2);
  assert.equal((await get(1)).expire_at_ms,Date.parse('2040-02-29T17:04:26+09:00'));
  assert.equal((await get(3)).expire_at_ms,ms+30*864e5);
  assert.equal((await get(2)).expire_date,date);
  await advanceDueRenewals(DB,Date.parse('2040-02-29T17:04:26+09:00'));
  assert.equal((await get(1)).expire_date,'2040-03-31');
  assert.equal(parseRenewalSchedule((await get(1)).renewal_schedule).anchor_date,date);
  const backup=(await (await post('export_servers')).json()).servers.find(s=>s.id===id(1));
  assert.equal((await post('import_servers',{servers:[{...backup,id:id(5)}]})).status,200);
  assert.deepEqual(await get(5),await get(1));
  const publicRows=(await (await worker.fetch(new Request(url+'/api/servers'),env,ctx)).json()).servers;
  assert.ok(publicRows.every(r=>!Object.hasOwn(r,'renewal_schedule')));
  assert.equal((await edit(2,{renewal_schedule:{mode:'legacy'}})).status,200);
  assert.equal((await get(2)).renewal_schedule,null);

  const first=await get(1);
  const nextWall='2040-03-31T17:04:26';
  const ruleInput={mode:'months',interval:1};
  const pause=()=>edit(1,{...exact,expire_date:first.expire_date,expire_at_local:nextWall,
    auto_renewal:'0',renewal_schedule:{...ruleInput,enabled:false},expected_expiry:first});
  let racedPause=false;
  const sqlByStatement=new WeakMap();
  const racingDB={prepare(sql) {
    const prepared=DB.prepare(sql);
    if (!/^UPDATE servers SET expire_date/i.test(sql)) return prepared;
    return {bind(...params) {
      const bound=prepared.bind(...params);
      sqlByStatement.set(bound,sql);
      return bound;
    }};
  },batch:async batch=>{
    if (batch.some(statement=>/^UPDATE servers SET expire_date/i.test(sqlByStatement.get(statement) || ''))) {
      const result=await pause();
      assert.equal(result.status,200,await result.clone().text());
      racedPause=true;
    }
    return DB.batch(batch);
  }};
  const alertId=`expiry-online:${id(1)}:${first.expire_at_ms}`;
  await DB.prepare(`INSERT INTO fable_notice_events (id,server_id,kind,phase,occurred_at,expires_on,expire_at_ms,expire_timezone)
    VALUES (?,?,'expiry_online','notice',?,?,?,?)`).bind(alertId,id(1),first.expire_at_ms,first.expire_date,first.expire_at_ms,first.expire_timezone).run();
  await advanceDueRenewals(racingDB,first.expire_at_ms);
  assert.ok(await DB.prepare('SELECT id FROM fable_notice_events WHERE id=?').bind(alertId).first(),
    'a stale scheduled renewal cannot clear the alert for an occurrence that did not renew');
  assert.equal(racedPause,true,'pause executed after the cron read and before its stale write');
  const held=await get(1);
  assert.equal(held.expire_at_ms,first.expire_at_ms);
  const pausedRule=parseRenewalSchedule(held.renewal_schedule);
  assert.equal(pausedRule.mode,'manual');
  assert.equal(pausedRule.resume.anchor_date,date);
  assert.equal(pausedRule.resume.interval,1);
  assert.equal(nextRenewal(held,held.renewal_schedule,held.expire_at_ms),null);
  const stale=await edit(1,{...exact,renewal_schedule:{...ruleInput,enabled:false},expected_expiry:first});
  assert.equal(stale.status,400,'a stale modal cannot overwrite the paused baseline');
  assert.deepEqual(await get(1),held);
  const pausedBackup=(await (await post('export_servers')).json()).servers.find(s=>s.id===id(1));
  assert.equal((await post('import_servers',{servers:[{...pausedBackup,id:id(6)}]})).status,200);
  assert.deepEqual(await get(6),held,'backups preserve the paused state and retained schedule');
  const sameDate={...exact,expire_date:held.expire_date,expire_at_local:nextWall};
  const oldClient=await edit(1,{...sameDate,auto_renewal:'1',renewal_schedule:ruleInput});
  assert.equal(oldClient.status,200);
  assert.equal((await get(1)).renewal_schedule,held.renewal_schedule,'old clients cannot accidentally unpause');
  const resume=await edit(1,{...sameDate,renewal_schedule:{...ruleInput,enabled:true},expected_expiry:held});
  assert.equal(resume.status,200);
  assert.equal((await get(1)).expire_at_ms,held.expire_at_ms);
  assert.equal(parseRenewalSchedule((await get(1)).renewal_schedule).anchor_date,date);
  await advanceDueRenewals(DB,held.expire_at_ms-1);
  assert.equal((await get(1)).expire_at_ms,held.expire_at_ms);
  await advanceDueRenewals(DB,held.expire_at_ms);
  assert.equal((await get(1)).expire_at_ms,Date.parse('2040-04-30T17:04:26+09:00'));
  assert.equal((await get(6)).expire_at_ms,held.expire_at_ms);
});
