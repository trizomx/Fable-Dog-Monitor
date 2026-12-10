import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { saveMetricsHistory } from '../src/database/schema.js';
import { clearServersListCache } from '../src/utils/cache.js';
import { buildAgentConfig } from '../src/utils/agentConfig.js';
import { toBroadcastSamples } from '../src/handlers/update.js';

test('follow expiry confirms only current D1 boundaries, retains a due edge across renewal and exports no usable old generation', async t => {
  const { expiryTrafficBoundary, expiryTrafficDirective } = await import('../src/features/trafficExpiry/follow.js');
  const { describeConfirmedAgentConfig } = await import('../src/utils/agentConfig.js');
  const { advanceDueRenewals } = await import('../src/features/renewal/store.js');
  const { MetricsBroadcaster } = await import('../src/durable/MetricsBroadcaster.js');
  const { checkExpiringServers } = await import('../src/services/notification.js');
  const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = {DB,API_SECRET:'traffic-follow-fixture-only'}, base='https://local.invalid',ctx={waitUntil(){}};
  await worker.fetch(new Request(base+'/api/config'),env,ctx);
  await saveSiteOptions(DB,{password:'fixture-hash',jwt_secret:'z'.repeat(36),show_expire:'true',is_public:'true',expire_reminder:'5',expire_notification_timezone:'Asia/Tokyo'});
  const auth='Bearer '+await generateToken(env,await loadSiteSettings(DB));
  const admin = (action, values={}) => worker.fetch(new Request(base+'/admin/api',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:auth},body:JSON.stringify({action,...values})}),env,ctx);
  const node='10000000-0000-4000-8000-000000000051', copy='10000000-0000-4000-8000-000000000052';
  await DB.prepare('INSERT INTO servers(id,name,is_hidden,history_partition_id,reset_day) VALUES(?,?,?,?,?)').bind(node,'Follow','0',25,1).run();
  clearServersListCache();
  const edit = (expiry, patch={}) => admin('edit',{id:node,name:'Follow',is_hidden:'0',collect_interval:0,report_interval:60,wss_report_interval:2,
    reset_day:0,connection_mode:'http',ping_mode:'tcp',expire_date:expiry.slice(0,10),expire_mode:'precise',expire_at_local:expiry,expire_timezone:'UTC',
    traffic_reset_recurrence:'expiry',...patch});
  const read = (id=node) => DB.prepare('SELECT * FROM servers WHERE id=?').bind(id).first();
  const present = Math.floor(Date.now()/1000)*1000;
  const past = present - 90_000;
  const stamp = time => new Date(time).toISOString().slice(0,19);
  assert.equal((await edit(stamp(past),{renewal_schedule:{mode:'manual',enabled:false,zone:'UTC'}})).status,200);
  const expired=await read();
  assert.equal(expired.traffic_reset_recurrence,'expiry');
  assert.equal(Number(expired.reset_day),0);
  assert.equal(expiryTrafficDirective(expired,past-1).split('|')[3],'0');
  assert.equal(expiryTrafficDirective(expired,past).split('|')[3],String(past/1000));
  const expiryReport = await worker.fetch(new Request(base+'/update',{method:'POST',
    headers:{'Content-Type':'application/json','X-Agent-Config-Schema':'7','X-Agent-Version':'1.1.5p'},
    body:JSON.stringify({id:node,secret:env.API_SECRET,metrics:{cpu:1}})
  }),env,ctx);
  assert.equal(expiryReport.status,200);
  assert.equal(new URLSearchParams(await expiryReport.text()).get('traffic_reset_follow').split('|')[3],String(past/1000));
  assert.equal(buildAgentConfig(expired,null,7,true,true,true,false).traffic_reset_follow,undefined);
  assert.equal(Number(buildAgentConfig(expired,null,7,true,true,true,false).reset_day),0);
  // Manual movement wins over a cached candidate owned by the old revision.
  const future = Date.parse('2040-02-02T03:04:05Z');
  assert.equal((await edit(stamp(future),{renewal_schedule:{mode:'months',enabled:true,interval:1,zone:'UTC'},auto_renewal:true})).status,200);
  const scheduled=await read();
  assert.notEqual(scheduled.traffic_expiry_revision,expired.traffic_expiry_revision);
  const descriptor = await describeConfirmedAgentConfig(DB,expired,null,7,true,true,true,true);
  assert.equal(descriptor.config.traffic_reset_follow.split('|')[1],scheduled.traffic_expiry_revision);
  assert.equal(descriptor.config.traffic_reset_follow.split('|')[3],'0');
  const ws = Object.create(MetricsBroadcaster.prototype);
  ws.env={DB};
  ws._getAgentServerDetail = async () => expired; // deliberately stale DO cache
  const plan = version => ws._buildAgentConfigAck({serverId:node,agentVersion:version,agentConfig:{requested:true,schema:7,md5:''}});
  assert.equal((await plan('1.1.5o')).payload.traffic_reset_follow,undefined);
  assert.equal((await plan('1.1.5p')).payload.traffic_reset_follow,descriptor.config.traffic_reset_follow);

  // At the true boundary, rollover and the pending confirmation are atomically retained.
  assert.equal(await advanceDueRenewals(DB,future-1),0);
  assert.equal(await advanceDueRenewals(DB,future),1);
  assert.equal(await advanceDueRenewals(DB,future+1),0);
  const advanced=await read();
  assert.equal(advanced.traffic_expiry_revision,scheduled.traffic_expiry_revision);
  assert.equal(advanced.traffic_expiry_due_ms,future);
  assert.equal(advanced.expire_at_ms,Date.parse('2040-03-02T03:04:05Z'));
  assert.equal(expiryTrafficDirective(advanced,future).split('|')[3],String(future/1000));
  const backup=(await (await admin('export_servers')).json()).servers.find(row=>row.id===node);
  assert.equal((await admin('import_servers',{servers:[{...backup,id:copy,traffic_expiry_revision:advanced.traffic_expiry_revision,traffic_expiry_due_ms:future}]})).status,200);
  const restored=await read(copy);
  assert.notEqual(restored.traffic_expiry_revision,advanced.traffic_expiry_revision);
  assert.equal(restored.traffic_expiry_due_ms,null);
  assert.equal(restored.traffic_reset_recurrence,'expiry');
  // Date-only time uses the frozen provider fallback and is not advanced five days early.
  assert.equal((await edit('2040-07-02T00:00:00',{expire_mode:'date',renewal_schedule:null,auto_renewal:true,billing_cycle:'month'})).status,200);
  const dateOnly=await read(), due=Date.parse('2040-07-02T00:00:00+09:00');
  assert.equal(expiryTrafficBoundary(dateOnly),due);
  await checkExpiringServers(DB,{now:due-1});
  assert.equal((await read()).expire_date,'2040-07-02');
  clearServersListCache();
  await checkExpiringServers(DB,{now:due});
  const legacyAdvanced=await read();
  assert.equal(legacyAdvanced.expire_date,'2040-08-02');
  assert.equal(legacyAdvanced.traffic_expiry_due_ms,due);
  // Never reveal a derived precise expiry time when expiry display is disabled.
  const observed={traffic_reset_key:`e1|${legacyAdvanced.traffic_expiry_revision}`,traffic_period_started_at_ms:due,
    traffic_next_reset_at_ms:expiryTrafficBoundary(legacyAdvanced)};
  await saveMetricsHistory(DB,node,25,observed,'',due+1000,'1.1.5p');
  const visible=await (await worker.fetch(new Request(base+'/api/server?id='+node),env,ctx)).json();
  assert.equal(visible.traffic_next_reset_at_ms,observed.traffic_next_reset_at_ms);
  await saveSiteOptions(DB,{show_expire:'false'});
  const hidden=await (await worker.fetch(new Request(base+'/api/server?id='+node),env,ctx)).json();
  for(const k of ['traffic_next_reset_at_ms','traffic_period_started_at_ms','traffic_expiry_due_ms']) assert.equal(hidden[k],undefined);
  assert.equal(toBroadcastSamples(node,[{ts:due,metrics:observed}],'','1.1.5p')[0].payload.traffic_next_reset_at_ms,undefined);
  assert.equal(expiryTrafficBoundary({traffic_reset_recurrence:'expiry',expire_date:''}),null);
  assert.equal(expiryTrafficBoundary({expire_date:'2040-07-02',traffic_expiry_zone:'UTC',renewal_schedule:{v:1,mode:'manual',
    resume:{v:1,mode:'months',interval:1,day:2,zone:'Asia/Tokyo',anchor_date:'2040-07-02',anchor_ms:null}}}),due);
});
