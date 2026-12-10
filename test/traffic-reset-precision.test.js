import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { loadSiteSettings, saveSiteOptions } from '../src/utils/settings.js';
import { getLatestMetrics, saveMetricsHistory } from '../src/database/schema.js';
import { clearServersListCache } from '../src/utils/cache.js';
import { buildAgentConfig } from '../src/utils/agentConfig.js';
import { mergeMetricsIntoServer } from '../src/utils/metrics.js';
import { toBroadcastSamples } from '../src/handlers/update.js';
import { normalizeTrafficResetSchedule, supportsPreciseTrafficReset } from '../src/shared/traffic-reset-schedule.js';

test('precise traffic rule is gated to supported Agents and persisted/reported only for a matching schedule', async t => {
  const mf = new Miniflare({ modules:true, script:'export default {fetch(){return new Response()}}', d1Databases:['DB'] });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = { DB, API_SECRET:'traffic-precision-fixture-only' };
  const base = 'https://local.invalid', ctx = { waitUntil() {} };
  await worker.fetch(new Request(base+'/api/config'),env,ctx);
  await saveSiteOptions(DB,{password:'fixture-hash',jwt_secret:'z'.repeat(36)});
  const auth = 'Bearer '+await generateToken(env,await loadSiteSettings(DB));
  const id='10000000-0000-4000-8000-000000000001';
  await DB.prepare('INSERT INTO servers(id,name,is_hidden,history_partition_id,reset_day,expire_date) VALUES(?,?,?,?,?,?)')
    .bind(id,'Node','0',1,'31','2040-04-01').run();
  clearServersListCache();
  const edit = (patch = {}) => worker.fetch(new Request(base+'/admin/api',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:auth},
    body:JSON.stringify({action:'edit',id,name:'Node',expire_date:'2040-04-01',is_hidden:'0',
      collect_interval:0,report_interval:60,wss_report_interval:2,reset_day:31,connection_mode:'http',ping_mode:'tcp',...patch})
  }),env,ctx);
  const load = () => DB.prepare('SELECT * FROM servers WHERE id=?').bind(id).first();
  assert.equal((await edit({traffic_reset_time:'24:00',traffic_reset_timezone:'Asia/Tokyo'})).status,400);
  assert.equal((await edit({traffic_reset_time:'09:30',traffic_reset_timezone:'Asia/Tokyo'})).status,200);
  assert.equal((await edit()).status,200);
  const row = await load();
  assert.equal(row.traffic_reset_time,'09:30:00');
  assert.equal(row.traffic_reset_timezone,'Asia/Tokyo');
  assert.equal(row.expire_date,'2040-04-01');
  assert.equal(supportsPreciseTrafficReset('1.1.5m'),false);
  assert.equal(supportsPreciseTrafficReset('v1.1.5n'),true);
  assert.ok(!JSON.stringify(buildAgentConfig(row,null,7,true,false)).includes('traffic_reset_time'));
  assert.ok(JSON.stringify(buildAgentConfig(row,null,7,true,true)).includes('traffic_reset_time'));
  const start = Date.parse('2040-03-31T00:30:00Z'), next = Date.parse('2040-04-30T00:30:00Z');
  const observed = {traffic_reset_key:normalizeTrafficResetSchedule(31,'09:30','Asia/Tokyo').key,
    traffic_period_started_at_ms:start, traffic_next_reset_at_ms:next};
  await saveMetricsHistory(DB,id,1,observed,'',start,'1.1.5m');
  let data = await getLatestMetrics(DB,id,row);
  assert.equal(data.traffic_reset_key,null);
  await saveMetricsHistory(DB,id,1,observed,'',start+1000,'1.1.5n');
  data = await getLatestMetrics(DB,id,row);
  mergeMetricsIntoServer(row,data);
  assert.equal(row.traffic_next_reset_at_ms,next);
  row.traffic_reset_timezone='UTC';
  mergeMetricsIntoServer(row,data);
  assert.equal(row.traffic_next_reset_at_ms,undefined);
  assert.equal((await edit({reset_day:1})).status,200);
  assert.equal((await load()).traffic_reset_time,null);
});

test('the last live sample retains the confirmed traffic reset observation only for a capable Agent', () => {
  const ts = Date.parse('2030-04-01T08:00:00Z');
  const metrics={traffic_reset_key:'1|08:00:00|UTC',traffic_period_started_at_ms:ts,traffic_next_reset_at_ms:ts+30*86400000};
  const inputs=[{ts,metrics}];
  assert.equal(toBroadcastSamples('node',inputs,'','1.1.5m')[0].payload.traffic_next_reset_at_ms,undefined);
  assert.equal(toBroadcastSamples('node',inputs,'','1.1.5n')[0].payload.traffic_next_reset_at_ms,metrics.traffic_next_reset_at_ms);
});
