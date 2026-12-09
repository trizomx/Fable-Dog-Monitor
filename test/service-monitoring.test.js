import assert from 'node:assert/strict';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { clearSiteSettingsCache, loadSiteSettings } from '../src/utils/settings.js';
import { AUTH_COOKIE_NAME, generateToken } from '../src/middleware/auth.js';
import { describeAgentConfig } from '../src/utils/agentConfig.js';
import { normalizeMonitorTarget } from '../src/features/monitoring/protocol.js';

const SITE = 'https://synthetic.invalid';
const SECRET = 'synthetic-agent-hmac-password';
const ID_A = '3f04f54f-ded2-45bc-a400-d96a983ad995';
const ID_B = '245296ef-018d-4f34-bc52-868181787faf';
const ID_C = '1a4f45f4-0000-4000-a000-123456789abc';

async function fixture(t) {
  const mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("fixture"); } }', d1Databases: ['DB'] });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const env = { DB: db, API_SECRET: SECRET };
  const context = { waitUntil() {} };
  await db.batch([
    db.prepare('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    db.prepare('CREATE TABLE servers (id TEXT PRIMARY KEY,name TEXT,custom_ct TEXT,custom_cu TEXT,ping_mode TEXT,is_hidden TEXT DEFAULT 0)'),
    db.prepare('CREATE TABLE metrics_history (id INTEGER PRIMARY KEY,timestamp INTEGER,cpu REAL,ping_ct REAL)'),
    db.prepare("INSERT INTO metrics_history VALUES (1,1500,70.5,6.25)"),
    db.prepare("INSERT INTO servers (id,name,custom_ct,custom_cu,ping_mode) VALUES (?,?,?,?,'icmp')").bind(ID_A, 'selected synthetic', '', '0'),
    db.prepare("INSERT INTO servers (id,name) VALUES (?,?)").bind(ID_B, 'other synthetic')
  ]);
  clearSiteSettingsCache();
  const auth = { Cookie: AUTH_COOKIE_NAME + '=' + encodeURIComponent(await generateToken(env, await loadSiteSettings(db))) };
  return {
    db, auth,
    public(path, headers) {
      return worker.fetch(new Request(SITE + path, { headers }), env, context);
    },
    admin(data, headers = auth) {
      return worker.fetch(new Request(SITE + '/admin/api', { method: 'POST', body: JSON.stringify(data), headers }), env, context);
    },
    plan(node = ID_A, token = SECRET, flexibleInterval = false, nextTrace = false) {
      return worker.fetch(new Request(SITE + '/update/monitors', {
        headers: { Authorization: 'Bearer ' + token, 'X-Server-ID': node, ...(flexibleInterval ? { 'X-Monitor-Interval-Schema': '2' } : {}), ...(nextTrace ? { 'X-Monitor-NextTrace': '1' } : {}) }
      }), env, context);
    },
    send(node, data) {
      return worker.fetch(new Request(SITE + '/update/monitors', {
        method: 'POST', headers: { Authorization: 'Bearer ' + SECRET, 'X-Server-ID': node },
        body: typeof data === 'string' ? data : JSON.stringify({ schema: 1, results: data })
      }), env, context);
    },
  };
}

function validTask(overrides = {}) {
  return {
    name: 'Synthetic TCP probe', kind: 'tcp', target: 'example.com:443',
    interval_seconds: 60, timeout_seconds: 5, enabled: true, node_ids: [ID_A], ...overrides
  };
}

test('monitor management/configuration stays behind the existing admin login; Agent plan is restricted to assigned known UUIDs', async t => {
  const f = await fixture(t);
  assert.equal((await f.admin({ action: 'monitorList' }, {})).status, 401);
  assert.equal((await f.admin({ action: 'monitorSave', task: validTask() }, { Authorization: 'Bearer ' + SECRET })).status, 401);
  assert.equal((await f.plan(ID_A, 'incorrect')).status, 401);
  assert.equal((await f.plan(ID_C)).status, 404);
  assert.equal(await f.db.prepare('SELECT id FROM servers WHERE id=?').bind(ID_C).first(), null);
  assert.deepEqual(await (await f.plan(ID_A)).json(), { schema: 1, lease_seconds: 300, tasks: [] });
  const result = await f.admin({ action: 'monitorSave', task: validTask() });
  assert.equal(result.status, 200, await result.clone().text());
  const { task } = await result.json();
  assert.equal(task.revision, 1);
  assert.deepEqual((await (await f.plan(ID_A)).json()).tasks, [
    { id: task.id, revision: 1, kind: 'tcp', target: 'example.com:443', interval_seconds: 60, timeout_seconds: 5 }
  ]);
  assert.deepEqual((await (await f.plan(ID_B)).json()).tasks, []);
  assert.equal((await (await f.admin({ action: 'monitorList' })).json()).tasks[0].name, task.name);
  assert.equal((await f.admin({ action: 'monitorSave', task: validTask({ node_ids: [ID_C] }) })).status, 400);
});

test('short and long intervals reach capable Agents without breaking old Agent plans', async t => {
  const f = await fixture(t);
  for (const seconds of [0, -1, 1.5, 2_147_483_648]) {
    assert.equal((await f.admin({ action: 'monitorSave', task: validTask({ interval_seconds: seconds }) })).status, 400);
  }
  for (const seconds of [1, 30, 60, 259200]) {
    const resp = await f.admin({ action: 'monitorSave', task: validTask({ name: 'Interval ' + seconds, interval_seconds: seconds }) });
    assert.equal(resp.status, 200, await resp.clone().text());
    assert.equal((await resp.json()).task.interval_seconds, seconds);
  }
  const intervals = async response => (await (await response).json()).tasks.map(t => t.interval_seconds).sort((a,b)=>a-b);
  assert.deepEqual(await intervals(f.plan()), [60]);
  assert.deepEqual(await intervals(f.plan(ID_A, SECRET, true)), [1, 30, 60, 259200]);
  assert.deepEqual(await intervals(f.plan(ID_B, SECRET, true)), []);
});

test('results are isolated by assignment, revision and freshness, and a retry does not overwrite or grow storage', async t => {
  const f = await fixture(t);
  const { task } = await (await f.admin({ action: 'monitorSave', task: validTask() })).json();
  const t0 = Date.now() - 60_000;
  const first = { id: task.id, revision: 1, checked_at: t0, ok: true, latency_ms: 3.5, code: 'ok' };
  const key = { id: task.id, revision: 1, checked_at: t0 };
  const wrong = await (await f.send(ID_B, [first])).json();
  assert.deepEqual(wrong.accepted, []);
  assert.equal(wrong.rejected[0].id, task.id);
  assert.deepEqual((await (await f.send(ID_A, [first])).json()).accepted, [key]);
  assert.equal((await (await f.send(ID_A, [{ ...first, latency_ms: 9999 }])).json()).rejected.length, 1);
  assert.equal((await (await f.send(ID_A, [{ ...first, checked_at: t0 + 1000 }])).json()).rejected.length, 1);
  let list = await (await f.admin({ action: 'monitorList' })).json();
  assert.deepEqual(list.tasks[0].results, [{ node_id: ID_A, checked_at: t0, ok: true, latency_ms: 3.5, code: 'ok', packet_loss_pct: null }]);
  assert.equal((await f.db.prepare('SELECT count(*) AS n FROM monitor_results').first()).n, 1);

  const moved = await f.admin({ action: 'monitorSave', task: { ...task, node_ids: [ID_B] } });
  assert.equal(moved.status, 200, await moved.clone().text());
  assert.equal((await moved.json()).task.revision, 2);
  assert.deepEqual((await (await f.plan(ID_A)).json()).tasks, []);
  assert.equal((await (await f.plan(ID_B)).json()).tasks[0].revision, 2);
  assert.equal((await f.admin({ action: 'monitorSave', task })).status, 409);
  const t1 = t0 + 60_000;
  assert.equal((await (await f.send(ID_A, [{ ...first, revision: 2, checked_at: t1 }])).json()).accepted.length, 0);
  assert.equal((await (await f.send(ID_B, [{ ...first, checked_at: t1 }])).json()).accepted.length, 0);
  assert.equal((await (await f.send(ID_B, [{ ...first, revision: 2, checked_at: t1 }])).json()).accepted.length, 1);
  list = await (await f.admin({ action: 'monitorList' })).json();
  assert.deepEqual(list.tasks[0].results.map(r => r.node_id), [ID_B]);
  assert.equal((await f.admin({ action: 'monitorRemove', id: task.id, revision: 1 })).status, 409);
  assert.equal((await f.admin({ action: 'monitorRemove', id: task.id, revision: 2 })).status, 200);
  assert.deepEqual((await (await f.plan(ID_B)).json()).tasks, []);
  assert.deepEqual((await (await f.admin({ action: 'monitorList' })).json()).tasks, []);
  assert.equal((await f.db.prepare('SELECT count(*) AS n FROM monitor_results').first()).n, 2);
  assert.equal((await f.send(ID_B, 'x'.repeat(17_000))).status, 413);
});

test('legacy schema-7 config and saved legacy values are unchanged by creating and removing tasks', async t => {
  const f = await fixture(t);
  const oldHistory = () => f.db.prepare('SELECT * FROM metrics_history WHERE id=1').first();
  const savedHistory = await oldHistory();
  const stored = () => f.db.prepare('SELECT custom_ct,custom_cu,ping_mode FROM servers WHERE id=?').bind(ID_A).first();
  const site = { custom_ct: 'example.com:443', custom_cu: 'example.org:80', custom_ct_name: 'Synthetic line' };
  const before = await describeAgentConfig(await stored(), site, 7);
  const { task } = await (await f.admin({ action: 'monitorSave', task: validTask() })).json();
  await f.send(ID_A, [{ id: task.id, revision: 1, checked_at: Date.now(), ok: true, latency_ms: 3, code: 'ok' }]);
  await f.admin({ action: 'monitorRemove', id: task.id, revision: 1 });
  assert.deepEqual(await stored(), { custom_ct: '', custom_cu: '0', ping_mode: 'icmp' });
  assert.deepEqual(await describeAgentConfig(await stored(), site, 7), before);
  assert.deepEqual(await oldHistory(), savedHistory);
  const decoded = new URLSearchParams(before.serialized);
  assert.equal(decoded.get('ping_mode'), 'icmp');
  assert.equal(decoded.get('custom_ct'), site.custom_ct);
  assert.equal(decoded.get('custom_cu'), '');
});

test('simultaneous edits cannot overwrite another revision’s assignment and per-node plan slots are bounded', async t => {
  const f = await fixture(t);
  const { task } = await (await f.admin({ action: 'monitorSave', task: validTask() })).json();
  const [saveA, saveB] = await Promise.all([
    f.admin({ action: 'monitorSave', task: { ...task, name: 'first', node_ids: [ID_A] } }),
    f.admin({ action: 'monitorSave', task: { ...task, name: 'second', node_ids: [ID_B] } })
  ]);
  assert.deepEqual([saveA.status, saveB.status].sort(), [200, 409]);
  const winningNode = saveA.ok ? ID_A : ID_B;
  const losingNode = saveA.ok ? ID_B : ID_A;
  assert.equal((await (await f.plan(winningNode)).json()).tasks[0].revision, 2);
  assert.deepEqual((await (await f.plan(losingNode)).json()).tasks, []);
  for (let i = 1; i < 12; i++) {
    assert.equal((await f.admin({ action: 'monitorSave', task: validTask({ node_ids: [winningNode] }) })).status, 200);
  }
  assert.equal((await f.admin({ action: 'monitorSave', task: validTask({ node_ids: [winningNode] }) })).status, 409);
  assert.equal((await (await f.plan(winningNode)).json()).tasks.length, 12);
});

test('monitor target contract supports only a single ordinary predeclared service', () => {
  assert.equal(normalizeMonitorTarget('http', 'https://example.com/health'), '');
  assert.equal(normalizeMonitorTarget('tcp', 'example.com:443'), 'example.com:443');
  assert.equal(normalizeMonitorTarget('tcp', '[2606:4700::1]:443'), '[2606:4700::1]:443');
  assert.equal(normalizeMonitorTarget('icmp', 'example.com'), 'example.com');
  for (const value of ['https://user:pw@example.com/health','https://example.com/path?token=secret',
    'https://127.1/', 'http://169.254.169.254/', 'https://[::1]/', 'file:///etc/passwd', 'https://example.com/#frag']) {
    assert.equal(normalizeMonitorTarget('http', value), '', value);
  }
  for (const value of ['example.com:0','example.com:65536', '10.1.2.3:443', 'example.com:1-65535', '1.2.3.4/24:443']) {
    assert.equal(normalizeMonitorTarget('tcp', value), '', value);
  }
  assert.equal(normalizeMonitorTarget('icmp', 'localhost'), '');
  assert.equal(normalizeMonitorTarget('icmp', 'example.com:443'), '');
});

test('latency response covers scoped nodes, short exact time, and no target, status or TCP rate', async t => {
  const f = await fixture(t);
  const create = async overrides => {
    const response = await f.admin({action:'monitorSave',task:validTask(overrides)});
    assert.equal(response.status,200,await response.clone().text());
    return (await response.json()).task;
  };
  const a = await create({name:'TCP assigned to all',node_mode:'all',node_ids:[],is_public:true,sort_order:4});
  const b = await create({name:'DNS RTT',kind:'icmp',target:'example.net',node_mode:'exclude',node_ids:[ID_B],sort_order:-1});
  const disabled = await create({name:'Disabled task',node_ids:[ID_A],enabled:false});
  assert.deepEqual((await (await f.plan(ID_A)).json()).tasks.map(x=>x.id).sort(),[a.id,b.id].sort());
  assert.deepEqual((await (await f.plan(ID_B)).json()).tasks.map(x=>x.id),[a.id]);
  await f.db.prepare("UPDATE servers SET is_hidden='0.0' WHERE id=?").bind(ID_A).run();
  await f.db.prepare("INSERT INTO servers (id,name,is_hidden) VALUES (?,?, '1.0')").bind(ID_C,'Synthetic hidden').run();
  assert.deepEqual((await (await f.plan(ID_C)).json()).tasks.map(x=>x.id).sort(),[a.id,b.id].sort());

  const when=Date.now()-60_000;
  const good={id:a.id,revision:1,checked_at:when,ok:true,latency_ms:12.34,code:'ok',cert_expires_at:Date.now()+600_000};
  const failed={...good,id:b.id,ok:false,latency_ms:null,code:'timeout'};
  await f.send(ID_A,[good,failed]); await f.send(ID_C,[{...good,latency_ms:986}]);
  const path=(id,hours)=>`/api/monitor/latency?id=${id}&hours=${hours}`;
  for (const hours of [0.167,0.5,1]) {
    const short=await f.public(path(ID_A,hours));
    assert.equal(short.status,200,await short.clone().text());
    assert.deepEqual(await short.json(),{id:ID_A,hours,bucket_seconds:0,series:[
      {task_id:b.id,name:b.name,kind:'icmp',points:[{bucket_start:when,avg_latency_ms:null,packet_loss_pct:null}]},
      {task_id:a.id,name:a.name,kind:'tcp',points:[{bucket_start:when,avg_latency_ms:12.34,packet_loss_pct:null}]}
    ]});
  }
  const res=await f.public(path(ID_A,24));
  assert.equal(res.status,200); assert.match(res.headers.get('Cache-Control'),/no-store/);
  const history=await res.json();
  assert.equal(history.bucket_seconds,30);
  assert.deepEqual(history.series[1].points,[{bucket_start:Math.floor(when/30_000)*30_000,avg_latency_ms:12.34,packet_loss_pct:null}]);
  assert.deepEqual(history.series[0].points,[{bucket_start:Math.floor(when/30_000)*30_000,avg_latency_ms:null,packet_loss_pct:null}]);
  assert.equal(history.series.some(s=>s.task_id===disabled.id),false);
  assert.equal((await f.public(path(ID_C,24))).status,404);
  const privateRead=await f.public(path(ID_C,24),f.auth);
  assert.equal(privateRead.status,200);
  assert.equal((await privateRead.json()).series[1].points[0].avg_latency_ms,986);
  assert.equal((await f.public(path(ID_A,168))).status,401);
  assert.equal((await f.public(path(ID_A,720))).status,401);
  assert.equal((await f.public(path(ID_A,168),f.auth)).status,200);
  assert.equal((await f.public(path(ID_A,720),f.auth)).status,200);
  await f.db.prepare("INSERT INTO settings VALUES ('plugin:advanced_history:enabled','false')").run();
  assert.equal((await f.public(path(ID_A,720),f.auth)).status,404);
  assert.equal((await f.public('/api/monitors')).status,404);
  assert.equal((await f.public('/api/monitor/history')).status,404);
  const inapp=await (await f.admin({action:'monitorHistory',id:a.id,node_id:ID_C,days:30})).json();
  assert.equal(inapp.bucket_seconds,86_400); assert.equal(inapp.points[0].avg_latency_ms,986);
  assert.deepEqual(Object.keys(inapp.points[0]).sort(),['avg_latency_ms','bucket_start','ok_count','packet_loss_pct','total_count']);
  await f.db.prepare("UPDATE settings SET value=json_set(value,'$.is_public','false') WHERE key='site_options'").run();
  assert.equal((await f.public(path(ID_A,24))).status,401);
  assert.equal((await f.public(path(ID_A,24),f.auth)).status,200);
  await f.db.prepare("UPDATE settings SET value=json_set(value,'$.turnstile_enabled','true') WHERE key='site_options'").run();
  assert.equal((await f.public(path(ID_A,24),f.auth)).status,403);
});

test('new latency-only release ignores obsolete options and never issues HTTP tasks', async t => {
  const f=await fixture(t);
  const removed=await f.admin({action:'monitorSave',task:validTask({kind:'http',target:'https://example.com'})});
  assert.equal(removed.status,400);
  const saved=await f.admin({action:'monitorSave',task:validTask({is_public:true,notify_down:true,cert_expiry_days:30})});
  assert.equal(saved.status,200);
  const { task }=await saved.json();
  assert.equal(task.is_public,undefined); assert.equal(task.notify_down,undefined);
  assert.equal(task.cert_expiry_days,undefined);
  // Simulate a row from the review branch: keep stored data but never execute it.
  await f.db.prepare("UPDATE monitor_tasks SET kind='http' WHERE id=?").bind(task.id).run();
  assert.deepEqual((await (await f.plan(ID_A)).json()).tasks,[]);
  assert.deepEqual((await (await f.admin({action:'monitorList'})).json()),{tasks:[]});
  assert.equal((await (await f.send(ID_A,[{id:task.id,revision:1,checked_at:Date.now(),ok:true,latency_ms:1,code:'ok'}])).json()).accepted.length,0);
  assert.equal((await f.db.prepare('SELECT target FROM monitor_tasks WHERE id=?').bind(task.id).first()).target,'example.com:443');
  assert.equal((await f.admin({action:'monitorHistory',id:task.id,days:1})).status,404);
});

test('latency survives cosmetic changes; target change creates a distinct series', async t => {
  const f=await fixture(t);
  const {task}=await (await f.admin({action:'monitorSave',task:validTask()})).json();
  const when=Date.now()-60_000;
  const good={id:task.id,revision:1,checked_at:when,ok:true,latency_ms:10,code:'ok'};
  await f.send(ID_A,[good]); await f.send(ID_A,[good]);
  const path=`/api/monitor/latency?id=${ID_A}&hours=24`;
  const getPoints=async()=> (await (await f.public(path)).json()).series[0].points;
  assert.equal((await getPoints())[0].avg_latency_ms,10);
  const cosmetic=(await (await f.admin({action:'monitorSave',task:{...task,name:'Rename only'}})).json()).task;
  assert.equal((await getPoints())[0].avg_latency_ms,10);
  const cosmeticShort=await (await f.public(`/api/monitor/latency?id=${ID_A}&hours=0.167`)).json();
  assert.deepEqual(cosmeticShort.series[0].points,[]);
  const changed=await f.admin({action:'monitorSave',task:{...cosmetic,target:'example.net:443'}});
  assert.equal(changed.status,200);
  assert.deepEqual(await getPoints(),[]);
  const rows=await f.db.prepare('SELECT SUM(total_count) AS n FROM monitor_hourly').first();
  assert.equal(rows.n,1);
  assert.equal((await f.db.prepare('SELECT cpu FROM metrics_history WHERE id=1').first()).cpu,70.5);
});

test('bounded service retention removes only expired monitoring buckets', async t => {
  const { pruneMonitorHistory } = await import('../src/features/monitoring/store.js');
  const f=await fixture(t);
  await pruneMonitorHistory(f.db); // no tables and no work on older installations
  assert.equal(await f.db.prepare("SELECT name FROM sqlite_master WHERE name='monitor_hourly'").first(),null);
  const {task}=await (await f.admin({action:'monitorSave',task:validTask()})).json();
  const now=Date.now(); const bucket=Math.floor(now/3_600_000)*3_600_000;
  await f.db.prepare(`INSERT INTO monitor_hourly (task_id,series_id,bucket_start,node_id,ok_count,total_count,latency_sum,latency_count) VALUES (?,1,?,?,1,1,5,1),(?,1,?,?,1,1,5,1)`)
    .bind(task.id,bucket-31*86_400_000,ID_A,task.id,bucket,ID_A).run();
  await pruneMonitorHistory(f.db,now);
  const remaining=await f.db.prepare('SELECT bucket_start FROM monitor_hourly').all();
  assert.deepEqual(remaining.results,[{bucket_start:bucket}]);
  assert.equal((await f.db.prepare('SELECT cpu FROM metrics_history WHERE id=1').first()).cpu,70.5);
});

test('a pre-extension database migrates its selected TCP task without changing existing metrics or recreating alert schema', async t => {
  const f=await fixture(t);
  const task='1a4f45f4-1000-4000-a000-123456789abc';
  await f.db.batch([
    f.db.prepare(`CREATE TABLE monitor_tasks(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,
      target TEXT NOT NULL,interval_seconds INTEGER NOT NULL,timeout_seconds INTEGER NOT NULL,enabled INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,deleted_at INTEGER,write_id TEXT NOT NULL)`),
    f.db.prepare(`INSERT INTO monitor_tasks VALUES (?,1,'Legacy TCP','tcp','example.net:443',60,5,1,1,NULL,'saved')`).bind(task),
    f.db.prepare('CREATE TABLE monitor_task_nodes(task_id TEXT NOT NULL,node_id TEXT NOT NULL,PRIMARY KEY(task_id,node_id)) WITHOUT ROWID'),
    f.db.prepare('INSERT INTO monitor_task_nodes VALUES (?,?)').bind(task,ID_A)
  ]);
  const loaded=await (await f.admin({action:'monitorList'})).json();
  assert.equal(loaded.tasks[0].node_mode,'selected');
  assert.equal((await (await f.plan(ID_A)).json()).tasks[0].id,task);
  assert.equal(await f.db.prepare("SELECT name FROM sqlite_master WHERE name = 'monitor_alert_state'").first(),null);
  assert.equal((await f.db.prepare('SELECT cpu FROM metrics_history WHERE id=1').first()).cpu,70.5);
});

test('display reorder persists atomically without revising plans or samples and reaches every network history range', async t => {
  const f = await fixture(t);
  const create = async overrides => {
    const response = await f.admin({ action: 'monitorSave', task: validTask(overrides) });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).task;
  };
  const list = async () => (await (await f.admin({ action: 'monitorList' })).json()).tasks;
  const idsOf = tasks => tasks.map(task => task.id);
  const telecom = await create({ name: '上海电信', sort_order: 0 });
  const unicom = await create({ name: '上海联通', sort_order: 0 });
  const mobile = await create({ name: '上海移动', sort_order: 0 });
  const inactive = await create({ name: '暂停', enabled: false });
  const other = await create({ name: '不同节点', node_ids: [ID_B] });
  const removed = await create({ name: '已删除' });
  assert.equal((await f.admin({ action: 'monitorRemove', id: removed.id, revision: 1 })).status, 200);
  const when = Date.now() - 60_000;
  const samples = [telecom, unicom, mobile].map(({ id }, index) => ({
    id, revision: 1, checked_at: when, ok: true, latency_ms: 20 + index, code: 'ok'
  }));
  assert.equal((await (await f.send(ID_A, samples)).json()).accepted.length, 3);
  const plan = await (await f.plan(ID_A)).json();
  const tasksBefore = await list();
  const expected = idsOf(tasksBefore);
  const publicBefore = expected.filter(id => samples.some(s => s.id === id));
  const publicSeries = async hours => (await (await f.public('/api/monitor/latency?id=' + ID_A + '&hours=' + hours, f.auth)).json()).series;
  assert.deepEqual((await publicSeries(1)).map(s => s.task_id), publicBefore, 'old ties use the same sort fallback');
  const order = [other.id, mobile.id, inactive.id, telecom.id, unicom.id];
  const payload = { action: 'monitorReorder', ids: order, expected };
  assert.equal((await f.admin(payload, {})).status, 401);
  assert.equal((await f.admin({ ...payload, ids: [other.id, other.id, telecom.id, unicom.id, mobile.id] })).status, 400);
  assert.equal((await f.admin({ ...payload, ids: order.slice(1), expected: expected.filter(id => id !== other.id) })).status, 409);
  const result = await f.admin(payload);
  assert.equal(result.status, 200, await result.clone().text());
  assert.deepEqual(await result.json(), { ids: order });
  assert.deepEqual(idsOf(await list()), order);
  for (const hours of [0.167, 0.5, 1, 24, 168, 720]) {
    const series = await publicSeries(hours);
    assert.deepEqual(series.map(t => t.name), ['上海移动', '上海电信', '上海联通']);
    assert.deepEqual(series.map(t => t.points[0].avg_latency_ms), [22, 20, 21]);
  }
  assert.deepEqual(await (await f.plan(ID_A)).json(), plan, 'probe plans are unchanged');
  for (const task of await list()) {
    const before = tasksBefore.find(old => task.id === old.id);
    assert.deepEqual({ ...task, sort_order: 0 }, { ...before, sort_order: 0 });
  }
  assert.equal((await f.db.prepare('SELECT sort_order FROM monitor_tasks WHERE id=?').bind(removed.id).first()).sort_order, removed.sort_order);
  assert.equal((await f.admin({ action: 'monitorSave', task: validTask({ id: mobile.id, revision: 1, name: '已改名' }) })).status, 200);
  assert.deepEqual(idsOf(await list()), order, 'editing preserves the dragged position');
  const appended = await create({ name: '新任务' });
  const newOrder = [...order, appended.id];
  assert.deepEqual(idsOf(await list()), newOrder);
  assert.equal((await f.admin({ ...payload, expected: order })).status, 409, 'new tasks cannot disappear');
  const [r1, r2] = await Promise.all([
    f.admin({ ...payload, ids: [...newOrder].reverse(), expected: newOrder }),
    f.admin({ ...payload, ids: newOrder.slice(1).concat(newOrder[0]), expected: newOrder })
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  assert.deepEqual(idsOf(await list()), (await (r1.status === 200 ? r1 : r2).json()).ids);
});

async function initializeLegacyMonitorSchema(db) {
  const create = [
    `CREATE TABLE IF NOT EXISTS monitor_tasks (
      id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0),
      name TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL,
      interval_seconds INTEGER NOT NULL, timeout_seconds INTEGER NOT NULL,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), updated_at INTEGER NOT NULL,
      deleted_at INTEGER, write_id TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS monitor_task_nodes (
      task_id TEXT NOT NULL REFERENCES monitor_tasks(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      PRIMARY KEY(task_id, node_id)
    ) WITHOUT ROWID`,
    `CREATE INDEX IF NOT EXISTS monitor_task_nodes_by_node ON monitor_task_nodes(node_id, task_id)`,
    `CREATE TABLE IF NOT EXISTS monitor_results (
      task_id TEXT NOT NULL REFERENCES monitor_tasks(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL, revision INTEGER NOT NULL,
      checked_at INTEGER NOT NULL, ok INTEGER NOT NULL CHECK(ok IN (0,1)),
      latency_ms REAL, code TEXT NOT NULL, PRIMARY KEY(task_id, node_id)
    ) WITHOUT ROWID`
  ];
  const hourly = `CREATE TABLE IF NOT EXISTS monitor_hourly (
    task_id TEXT NOT NULL REFERENCES monitor_tasks(id) ON DELETE CASCADE,
    series_id INTEGER NOT NULL,
    bucket_start INTEGER NOT NULL,
    node_id TEXT NOT NULL,
    ok_count INTEGER NOT NULL, total_count INTEGER NOT NULL,
    latency_sum REAL NOT NULL, latency_count INTEGER NOT NULL,
    PRIMARY KEY(task_id, series_id, bucket_start, node_id)
  ) WITHOUT ROWID`;
  const triggers = ['INSERT', 'UPDATE'].map(event => `
    CREATE TRIGGER IF NOT EXISTS monitor_hourly_after_${event.toLowerCase()} AFTER ${event} ON monitor_results
    BEGIN
      INSERT INTO monitor_hourly (task_id,series_id,bucket_start,node_id,ok_count,total_count,latency_sum,latency_count)
        SELECT new.task_id,series_id,(new.checked_at / 3600000) * 3600000,
          new.node_id,new.ok,1,CASE WHEN new.ok=1 THEN COALESCE(new.latency_ms,0) ELSE 0 END,
          CASE WHEN new.ok=1 AND new.latency_ms IS NOT NULL THEN 1 ELSE 0 END
        FROM monitor_tasks WHERE id=new.task_id AND revision=new.revision
        ON CONFLICT(task_id,series_id,bucket_start,node_id) DO UPDATE SET
          ok_count=monitor_hourly.ok_count+excluded.ok_count,
          total_count=monitor_hourly.total_count+1,
          latency_sum=monitor_hourly.latency_sum+excluded.latency_sum,
          latency_count=monitor_hourly.latency_count+excluded.latency_count;
    END`);

  await db.batch([
    ...create.map(sql => db.prepare(sql)),
    db.prepare("ALTER TABLE monitor_tasks ADD COLUMN node_mode TEXT NOT NULL DEFAULT 'selected'"),
    db.prepare('ALTER TABLE monitor_tasks ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0'),
    db.prepare('ALTER TABLE monitor_tasks ADD COLUMN series_id INTEGER NOT NULL DEFAULT 1'),
    db.prepare(hourly), ...triggers.map(sql => db.prepare(sql))
  ]);
}

test('legacy D1 migrates additively; measured packet loss is weighted, idempotent, and absent for TCP', async t => {
  const f = await fixture(t);
  await initializeLegacyMonitorSchema(f.db);
  // Pin a safe portion of an hour to cover both exact and aggregated windows
  // reproducibly, including when the test runner starts near midnight.
  const systemNow = Date.now;
  const at = Math.floor(systemNow()/86_400_000)*86_400_000+12*3_600_000;
  Date.now = () => at+540_000;
  t.after(() => {Date.now=systemNow;});
  const taskId='f2ccfa62-3bda-46f2-8429-c76b00acb9dd';
  const path='/api/monitor/latency?id='+ID_A;
  const get=async hours=>(await (await f.public(path+'&hours='+hours)).json()).series;
  const success=(time, latency, sent, lost)=>({id:taskId,revision:1,checked_at:time,ok:true,latency_ms:latency,code:'ok',packets_sent:sent,packets_lost:lost});
  const failure=(time, sent, lost)=>({id:taskId,revision:1,checked_at:time,ok:false,latency_ms:null,code:'icmp_no_reply',packets_sent:sent,packets_lost:lost});
  await f.db.prepare(`INSERT INTO monitor_tasks(id,revision,name,kind,target,interval_seconds,timeout_seconds,enabled,updated_at,write_id,node_mode)
    VALUES (?,1,'Legacy ICMP','icmp','example.org',60,5,1,?,?,'all')`).bind(taskId,at,taskId).run();
  await f.db.prepare('INSERT INTO monitor_results (task_id,node_id,revision,checked_at,ok,latency_ms,code) VALUES (?,?,1,?,1,20,?)')
    .bind(taskId,ID_A,at,'ok').run();
  assert.deepEqual((await get(24))[0].points,[{bucket_start:at,avg_latency_ms:20,packet_loss_pct:null,resolution_seconds:3600}]);
  const now = Date.now();
  const latest = now - 6000;
  const badTime = latest - 60_000;
  const firstTime = latest - 120_000;
  for (const bad of [failure(badTime,0,0), failure(badTime,2,1), success(firstTime,10,2,2), success(firstTime,10,1,undefined),
      success(firstTime,10,99999,0), {...failure(badTime,1,1),code:'dns'}]) {
    assert.equal((await f.send(ID_A,[bad])).status,400);
  }
  for (const frame of [success(firstTime,10,4,1), failure(badTime,1,1), success(latest,30,1,0)]) {
    assert.equal((await (await f.send(ID_A,[frame])).json()).accepted.length,1);
    assert.equal((await (await f.send(ID_A,[frame])).json()).accepted.length,0);
  }
  const exact=(await get(0.167))[0];
  assert.deepEqual(exact.points,[{bucket_start:latest,avg_latency_ms:30,packet_loss_pct:0}]);
  assert.deepEqual((await get(24))[0].points,[{bucket_start:at,avg_latency_ms:20,packet_loss_pct:33.33,resolution_seconds:3600}]);
  const summary=(await (await f.admin({action:'monitorHistory',id:taskId,node_id:ID_A,days:7})).json()).points;
  const measuredSummary=summary.filter(p=>p.packet_loss_pct!==null);
  assert.equal(measuredSummary.length,1);
  assert.equal(measuredSummary[0].packet_loss_pct,33.33); // 2/6, not the arithmetic mean of three loss percentages.
  const all=(await f.db.prepare('SELECT SUM(packets_sent) AS sent,SUM(packets_lost) AS lost,SUM(total_count) AS total FROM monitor_hourly WHERE task_id=?').bind(taskId).first());
  assert.deepEqual(all,{sent:6,lost:2,total:4});
  // Simulate an old Worker still writing the earlier set of columns, after
  // packet fields were populated. It must not reuse the previous packet count.
  await f.db.prepare("UPDATE monitor_results SET checked_at=?,ok=0,latency_ms=NULL,code='timeout' WHERE task_id=? AND node_id=?")
    .bind(latest+1,taskId,ID_A).run();
  assert.deepEqual((await get(0.167))[0].points,[{bucket_start:latest+1,avg_latency_ms:null,packet_loss_pct:null}]);
  assert.deepEqual(await f.db.prepare('SELECT SUM(packets_sent) AS sent,SUM(packets_lost) AS lost,SUM(total_count) AS total FROM monitor_hourly WHERE task_id=?').bind(taskId).first(),
    {sent:6,lost:2,total:5});
  // Older revisions can write the same millisecond upon a task revision change;
  // a same-time old Worker write must not inherit the previous measurement.
  const next = latest + 51_000;
  assert.equal((await (await f.send(ID_A,[success(next,18,1,0)])).json()).accepted.length,1);
  await f.db.batch([
    f.db.prepare('UPDATE monitor_tasks SET revision=2 WHERE id=?').bind(taskId),
    f.db.prepare("UPDATE monitor_results SET revision=2,ok=0,latency_ms=NULL,code='timeout' WHERE task_id=? AND node_id=?").bind(taskId,ID_A)
  ]);
  // Advance the test clock past the newest report, which was inside allowed skew.
  Date.now = () => next+1;
  assert.deepEqual((await get(0.167))[0].points,[{bucket_start:next,avg_latency_ms:null,packet_loss_pct:null}]);
  assert.deepEqual(await f.db.prepare('SELECT SUM(packets_sent) AS sent,SUM(packets_lost) AS lost,SUM(total_count) AS total FROM monitor_hourly WHERE task_id=?').bind(taskId).first(),
    {sent:7,lost:2,total:7});
  const tcp=(await (await f.admin({action:'monitorSave',task:validTask()})).json()).task;
  assert.equal((await (await f.send(ID_A,[{...success(latest,10,1,0),id:tcp.id}])).json()).accepted.length,1);
  assert.equal((await get(0.167)).find(x=>x.kind==='tcp').points[0].packet_loss_pct,null);
});

test('network uses Nezha time buckets without inventing points between 90-second reports', async t => {
  const f = await fixture(t);
  const realNow = Date.now;
  const hour = Math.floor(realNow() / 7_200_000) * 7_200_000;
  Date.now = () => hour + 900_000;
  t.after(() => { Date.now = realNow; });
  const {task} = await (await f.admin({action:'monitorSave',task:validTask({interval_seconds:90})})).json();
  const reports = [10, 20, 60];
  const times = reports.map((_, i) => hour + 601_000 + i * 90_000);
  for (const [i, checked_at] of times.entries()) {
    const report = {id:task.id,revision:1,checked_at,ok:true,latency_ms:reports[i],code:'ok'};
    const done = await f.send(ID_A, [report]);
    assert.equal((await done.json()).accepted.length, 1);
  }
  const get = async hours => {
    const res = await f.public('/api/monitor/latency?id='+ID_A+'&hours='+hours, f.auth);
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  };
  const day = await get(24);
  assert.equal(day.bucket_seconds, 30);
  assert.deepEqual(day.series[0].points.map(p => p.bucket_start), times.map(at => Math.floor(at/30_000)*30_000));
  assert.deepEqual(day.series[0].points.map(p => p.avg_latency_ms), reports);
  for (const [hours, size] of [[168,1800], [720,7200]]) {
    const history = await get(hours);
    assert.equal(history.bucket_seconds, size);
    assert.deepEqual(history.series[0].points, [{bucket_start:hour,avg_latency_ms:30,packet_loss_pct:null}]);
  }
  const {pruneMonitorHistory} = await import('../src/features/monitoring/store.js');
  await pruneMonitorHistory(f.db, hour + 26 * 3_600_000);
  assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM monitor_subhour WHERE grain_ms=30000').first()).n, 0);
  assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM monitor_subhour WHERE grain_ms=1800000').first()).n, 1);
  assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM monitor_hourly').first()).n, 1);
});

test('NextTrace plans are capability-gated and report destination latency without invented loss', async t => {
  const f = await fixture(t);
  const classic = await f.admin({ action: 'monitorSave', task: validTask() });
  assert.equal(classic.status, 200);
  const created = [];
  for (const [kind, input, expected] of [
    ['nexttrace_tcp', 'example.net', 'example.net:443'],
    ['nexttrace_udp', '[2606:4700::1111]:53', '[2606:4700::1111]:53'],
    ['nexttrace_icmp', 'example.org', 'example.org'],
  ]) {
    const response = await f.admin({ action: 'monitorSave', task: validTask({ kind, target: input, timeout_seconds: 20 }) });
    assert.equal(response.status, 200, await response.clone().text());
    const { task } = await response.json();
    assert.equal(task.target, expected);
    created.push(task);
  }
  assert.equal(normalizeMonitorTarget('nexttrace_udp', '127.0.0.1'), '');
  assert.deepEqual((await (await f.plan()).json()).tasks.map(t => t.kind), ['tcp']);
  assert.equal((await (await f.plan(ID_A, SECRET, true, true)).json()).tasks.length, 4);
  const [task, unreached] = created;
  const now = Date.now();
  const report = await (await f.send(ID_A, [
    { id: task.id, revision: 1, checked_at: now, ok: true, latency_ms: 26, code: 'ok' },
    { id: unreached.id, revision: 1, checked_at: now, ok: false, latency_ms: null, code: 'trace_no_destination' },
  ])).json();
  assert.equal(report.accepted.length, 2);
  const { tasks } = await (await f.admin({ action: 'monitorList' })).json();
  assert.deepEqual(tasks.find(t => t.id === task.id).results.map(r => [r.latency_ms, r.packet_loss_pct]), [[26, null]]);
  assert.deepEqual(tasks.find(t => t.id === unreached.id).results.map(r => [r.latency_ms, r.packet_loss_pct]), [[null, null]]);
  const publicResult = await f.public('/api/monitor/latency?id=' + ID_A + '&hours=24');
  assert.equal(publicResult.status, 200);
  const { series } = await publicResult.json();
  const successful = series.find(row => row.task_id === task.id);
  assert.equal(successful.kind, 'nexttrace_tcp');
  assert.ok(successful.points.some(p => p.avg_latency_ms === 26 && p.packet_loss_pct === null));
  assert.ok(series.find(row => row.task_id === unreached.id).points.every(p => p.avg_latency_ms === null));

});

test('NextTrace exposes only the fresh endpoint-loss sample, not historical or failed estimates', async t => {
  const f = await fixture(t);
  const original = Date.now;
  let now = original() - 300_000;
  Date.now = () => now;
  t.after(() => { Date.now = original; });
  const { task } = await (await f.admin({ action: 'monitorSave', task: validTask({kind:'nexttrace_tcp'}) })).json();
  const send = async (data = {}) => {
    const result = await f.send(ID_A, [{id:task.id,revision:1,checked_at:now,ok:true,latency_ms:22,code:'ok', ...data}]);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).accepted.length, 1);
  };
  const latest = async hours => {
    const res = await f.public('/api/monitor/latency?id='+ID_A+'&hours='+hours, f.auth);
    assert.equal(res.status, 200);
    const [{latest_packet_loss_pct,points}] = (await res.json()).series;
    assert.ok(points.every(p => p.packet_loss_pct === null));
    return latest_packet_loss_pct;
  };
  await send({packets_sent:2,packets_lost:0});
  assert.equal(await latest(24), 0);
  now += 60_000;
  await send({packets_sent:2,packets_lost:1});
  assert.equal(await latest(24), 50);
  assert.equal(await latest(168), 50);
  const {tasks} = await (await f.admin({action:'monitorList'})).json();
  assert.equal(tasks[0].results[0].packet_loss_pct, 50);
  now += 60_000;
  await send({ok:false,latency_ms:null,code:'trace_no_destination'});
  assert.equal(await latest(24), null);
  now += 60_000;
  await send(); // Older Agents still provide latency without packet counts.
  assert.equal(await latest(24), null);
  now += 60_000;
  await send({packets_sent:2,packets_lost:1});
  now += 181_000;
  assert.equal(await latest(24), null);
});
