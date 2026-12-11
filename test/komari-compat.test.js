import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { initDatabase } from '../src/database/schema.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';
import { parseAllowlist } from '../src/plugins/komariCompat/allowlist.js';
import { KOMARI_BASE_PATH, KOMARI_COMPAT_PACKAGE, KOMARI_NODES_PATH } from '../src/plugins/komariCompat/package.js';
import { SERVICE_LINKS_PACKAGE } from '../src/plugins/serviceLinks/package.js';
import { projectKomariNode } from '../src/plugins/komariCompat/nodes.js';

const issued = '2026-10-07T00:00:00.000Z';
const expiry = '2027-03-01T00:00:00.000Z';
const visible = '00000000-0000-4000-8000-000000000001';
const blank = '00000000-0000-4000-8000-000000000002';
const hidden = '00000000-0000-4000-8000-000000000003';
const activeConfig = { is_public: 'true', show_price: 'true', show_expire: 'true', show_tf: 'true',
  turnstile_enabled: 'false', jwt_secret: 't'.repeat(32), app_password: 'fixture-local-app' };
const projected = {
  uuid: visible, name: 'Test node', cpu_name: 'Compute x64', virtualization: null,
  arch: 'amd64', cpu_cores: 2, cpu_physical_cores: null, os: 'Debian 12', kernel_version: '6.1',
  gpu_name: 'A100', region: '🇩🇪', public_remark: null, mem_total: 1610612736, swap_total: 0, disk_total: 10737418240,
  weight: 0, price: 0, billing_cycle: 90, auto_renewal: false, currency: '€', expired_at: expiry,
  group: 'Work', tags: 'EU;Test', hidden: false, traffic_limit: 1610612736, traffic_limit_type: 'up',
  created_at: issued, updated_at: null
};

test('CIDR validates range, dedupes equivalent networks, rejects catch-all and ambiguous addresses', () => {
  assert.deepEqual(parseAllowlist(['192.0.2.0/24', '192.0.2.5/24', '2001:DB8::/32']).map(x=>x.entry),
    ['192.0.2.0/24', '2001:db8::/32']);
  for (const input of [['192.0.2.1/33'], ['01.2.3.4'], ['::/0'], ['0.0.0.0/0'], ['::/129'], ['1.2.3.4/32/1'], ['fe80::1%eth0'], ['1.2.3.4,5.6.7.8'], [''], [null], '192.0.2.1', new Array(65).fill('192.0.2.1')]) {
    assert.equal(parseAllowlist(input), null, JSON.stringify(input));
  }
});

test('missing payload fields become null, not default zeros; invalid data stays unknown', () => {
  const row = projectKomariNode({ id: visible, expire_date: '2026-02-30', ts: 'bad', price: '', traffic_limit: '', sort_order: 0 },
    { cpu_cores: 0, ram_total: '', disk_total: 'bad', swap_total: 0, gpu_info: 'not json' }, activeConfig);
  for (const field of ['mem_total','disk_total','gpu_name','price','expired_at','billing_cycle','created_at','traffic_limit','cpu_cores']) {
    assert.equal(row[field], null, field);
  }
  assert.equal(row.swap_total, 0);
  assert.equal(row.weight, 0);
});

test('Worker and D1: Komari catalog installation, policy and exact public contract', async t => {
  const mf = new Miniflare({ modules:true, script:'export default {fetch(){return new Response()}}', d1Databases:['DB'] });
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database('DB');
  const env = { DB, API_SECRET:'fixture-secret-never-external' };
  const ctx = { waitUntil() {} };
  const addr = '192.0.2.5';
  const get = (ip = addr, options={}) => {
    const req = new Request('https://local.invalid'+(options.path ?? KOMARI_NODES_PATH), {
      method:options.method ?? 'GET',
      headers:{ ...(ip ? {'CF-Connecting-IP':ip} : {}), ...options.headers }
    });
    if (options.edge !== false) Object.defineProperty(req, 'cf', { value:{ colo:'TEST' } });
    return worker.fetch(req,env,ctx);
  };
  await initDatabase(DB);
  const saveSite = cfg => DB.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('site_options',?)")
    .bind(JSON.stringify({ ...activeConfig, ...cfg })).run();
  await saveSite();
  const auth = { Authorization:'Bearer '+await generateToken(env,activeConfig) };
  const app = { 'X-App-Password':activeConfig.app_password };
  const action = (action, data={}, headers=auth) => worker.fetch(new Request('https://local.invalid/admin/api', {
    method:'POST', headers:{'Content-Type':'application/json',...headers}, body:JSON.stringify({action,...data})
  }),env,ctx);
  const setup = (data, headers) => action('set_komari_compat',data,headers);
  const install = (manifest = KOMARI_COMPAT_PACKAGE, headers) => action('install_plugin', { manifest:JSON.stringify(manifest) }, headers);
  const installed = async () => (await (await action('get_plugins')).json()).plugins.find(p=>p.id === KOMARI_COMPAT_PACKAGE.id);
  const noStore = r => assert.match(r.headers.get('Cache-Control'), /no-store/);
  const calledAt = Date.parse(issued);
  await DB.prepare(`INSERT INTO servers (id,name,server_group,tags,is_hidden,price,billing_cycle,currency,expire_date,
    traffic_limit,traffic_calc_type,note,sort_order,history_partition_id,timestamp) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(visible,'Test node','Work','EU, Test','0','0.00','quarter','€','2027-03-01','1.5','ul','private note',0,1,calledAt).run();
  for (const [id, isHidden, sort] of [[blank,'0',1],[hidden,'1',2],['invalid-id','0',3]]) {
    await DB.prepare('INSERT INTO servers (id,name,is_hidden,sort_order) VALUES (?,?,?,?)').bind(id,'empty info',isHidden,sort).run();
  }
  await DB.prepare(`INSERT INTO metrics_history(id,server_id,timestamp,arch,os,kernel_version,cpu_cores,cpu_info,gpu_info,
      region,ram_total,swap_total,disk_total,ip_v4,agent_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(buildHistoryId(1,calledAt+3000),visible,calledAt+3000,'amd64','Debian 12','6.1',2,'Compute x64',
      '[{"name":"A100"},{"name":"A100"}]','de',1536,0,10240,'192.0.2.250','private-version').run();
  const off = await get();
  assert.equal(off.status,404); noStore(off);
  assert.deepEqual(await off.json(),{status:'error',message:'Not found'});
  assert.equal((await install(KOMARI_COMPAT_PACKAGE,app)).status,401);
  assert.equal((await setup({enabled:true},{})).status,401);
  assert.equal((await install({...KOMARI_COMPAT_PACKAGE,config:{allowed:['*']}})).status,400);
  assert.equal((await install()).status,200);
  assert.equal((await install()).status,409);
  assert.deepEqual((await installed()).allowlist,[]);
  assert.equal((await installed()).enabled,false);
  assert.equal((await installed()).allowAnyIp,false);
  const before = await (await get(addr,{path:'/api/servers'})).json();
  assert.equal((await setup({enabled:true})).status,200);
  assert.equal((await get()).status,403, 'empty list does not permit any access');
  assert.equal((await setup({allowlist:['::/0']})).status,400);
  assert.equal((await setup({allowlist:['192.0.2.0/25','2001:db8:1234::/48']})).status,200);
  assert.equal((await installed()).enabled,true, 'saving IPs preserves enable state');
  assert.equal((await get(addr,{method:'POST'})).status,405);
  assert.equal((await get(addr,{method:'OPTIONS'})).status,405);
  assert.equal((await get(addr,{edge:false})).status,403);
  assert.equal((await get('')).status,403);
  assert.equal((await get('192.0.2.128')).status,403);
  assert.equal((await get('2001:db8:1235::5')).status,403);
  assert.equal((await get('2001:db8:1234::5')).status,200);
  assert.equal((await get(addr,{headers:{'CF-Worker':'other.invalid'}})).status,403);

  assert.equal(KOMARI_BASE_PATH, '/compat/komari');
  assert.equal(KOMARI_NODES_PATH, '/compat/komari/api/nodes');
  for (const path of ['/compat/komari/nodes', '/api/nodes']) {
    const other = await get(addr, {path});
    const body = await other.json().catch(() => null);
    assert.notEqual(body?.status, 'success', path);
  }
  const api = await get(addr, {path:'/compat/komari/api/nodes'});
  assert.equal(api.status,200); noStore(api);
  assert.equal(api.headers.get('Access-Control-Allow-Origin'),null);
  const response = await api.json();
  assert.deepEqual(response,{status:'success',message:'',data:[projected,{
    ...Object.fromEntries(Object.keys(projected).map(k=>[k,null])),
    uuid:blank, name:'empty info', hidden:false, weight:1, group:'Default'
  }]});
  for (const data of response.data) {
    for (const privateField of ['token','ipv4','ipv6','remark','version','online','last_updated']) assert.ok(!(privateField in data));
  }
  assert.deepEqual((await (await get(addr,{path:'/api/servers'})).json()).servers.map(s=>s.id), before.servers.map(s=>s.id));
  const linkPath = KOMARI_NODES_PATH + '?view=service-links';
  const linkConfig = async (ip = addr, headers = {}) =>
    (await (await get(ip, { path: '/api/config', headers })).json()).plugins?.service_links;
  const linkRows = async (ip = addr, headers = {}) => get(ip, { path: linkPath, headers });
  const linkSetup = (data, headers) => action('set_service_links', data, headers);
  assert.equal((await linkRows()).status, 404, 'absent link plugin');
  assert.equal(await linkConfig(), undefined);
  assert.equal((await install(SERVICE_LINKS_PACKAGE)).status, 200);
  assert.equal((await install(SERVICE_LINKS_PACKAGE)).status, 409);
  assert.equal((await linkRows()).status, 404, 'installed but disabled');
  assert.equal((await linkSetup({ enabled:true }, app)).status, 401, 'read-only credentials cannot manage links');
  assert.equal((await linkSetup({ enabled:true })).status, 200);
  assert.equal(await linkConfig(), undefined, 'no cards configured');
  assert.deepEqual((await (await linkRows()).json()).data, []);
  assert.equal((await linkSetup({cards:[{nodeId:visible},{nodeId:visible}]})).status, 400);
  assert.equal((await linkSetup({cards:[{nodeId:visible,name:'Tokyo relay'},{nodeId:hidden,name:'Must not leak'}]})).status, 200);
  assert.deepEqual(await linkConfig(), { enabled:true });
  assert.equal(await linkConfig('192.0.2.128'), undefined);
  assert.equal((await linkRows('192.0.2.128')).status, 403, 'inherits the Komari IP allowlist');
  const linkData = await linkRows();
  noStore(linkData);
  assert.deepEqual((await linkData.json()).data, [{
    name:'Tokyo relay', node: { uuid:visible, name:'Test node', traffic_limit:1610612736, traffic_limit_type:'up' }
  }]);
  assert.deepEqual((await (await action('get_service_link_nodes')).json()).nodes.map(row => row.id), [visible,blank]);
  assert.deepEqual(await (await get()).json(), response);
  await saveSite({show_tf:'false'});
  assert.equal((await (await linkRows()).json()).data[0].node.traffic_limit,null);
  await saveSite({is_public:'false'});
  assert.equal((await linkRows()).status,401);
  assert.equal(await linkConfig(),undefined);
  await saveSite({turnstile_enabled:'true'});
  assert.equal((await linkRows(addr,auth)).status,403);
  await saveSite({});
  await DB.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").bind(visible).run();
  assert.deepEqual((await (await linkRows()).json()).data,[], 'fresh visibility check rejects a newly private node');
  await DB.prepare("UPDATE servers SET is_hidden='0' WHERE id=?").bind(visible).run();
  assert.equal((await setup({enabled:false})).status,200);
  assert.equal((await linkRows()).status,404);
  assert.equal(await linkConfig(),undefined,'disabled dependency');
  assert.equal((await setup({enabled:true})).status,200);
  assert.equal((await action('remove_plugin',{id:SERVICE_LINKS_PACKAGE.id})).status,200);
  assert.equal((await linkRows()).status,404);
  assert.equal((await linkSetup({enabled:true})).status,404,'update cannot recreate removed plugin');
  assert.equal((await install(SERVICE_LINKS_PACKAGE)).status,200,'can reinstall without previous configuration');

  await saveSite({show_price:'false',show_expire:'false',show_tf:'false'});
  const masked = (await (await get()).json()).data[0];
  for (const k of ['price','currency','billing_cycle','expired_at','auto_renewal','traffic_limit','traffic_limit_type']) assert.equal(masked[k],null);
  await saveSite({is_public:'false'});
  assert.equal((await get()).status,401);
  assert.equal((await get(addr,{headers:app})).status,200);
  assert.ok(!(await (await get(addr,{headers:auth})).json()).data.some(x=>x.uuid===hidden));
  await saveSite({turnstile_enabled:'true'});
  assert.equal((await get(addr,{headers:auth})).status,403);
  assert.equal((await get(addr,{headers:app})).status,200);
  await saveSite({});
  await DB.prepare("UPDATE settings SET value = json_remove(value, '$.allowAnyIp') WHERE key = 'plugin:komari-compat:policy'").run();
  assert.equal((await installed()).allowAnyIp,false, 'old installations remain restricted');
  assert.equal((await get('203.0.113.5')).status,403);
  assert.equal((await setup({allowAnyIp:true},{})).status,401);
  assert.equal((await setup({allowAnyIp:'true'})).status,400);
  assert.equal((await setup({allowAnyIp:true})).status,200);
  assert.equal((await installed()).allowAnyIp,true);
  assert.equal((await get('203.0.113.5')).status,200);
  assert.equal((await get('2001:db8:ffff::5')).status,200);
  assert.ok(!(await (await get('203.0.113.5')).json()).data.some(x=>x.uuid===hidden));
  await saveSite({is_public:'false'});
  assert.equal((await get('203.0.113.5')).status,401);
  await saveSite({turnstile_enabled:'true'});
  assert.equal((await get('203.0.113.5',{headers:auth})).status,403);
  await saveSite({});
  assert.equal((await setup({allowAnyIp:false})).status,200);
  assert.equal((await get('203.0.113.5')).status,403);
  assert.equal((await get()).status,200, 'switching back keeps the saved allowlist');
  await DB.prepare("UPDATE servers SET is_hidden='1' WHERE id IN (?,?)").bind(visible,blank).run();
  assert.deepEqual((await (await get()).json()).data,[]);
  assert.equal((await setup({allowlist:['192.0.2.6']})).status,200);
  assert.equal((await get()).status,403);
  assert.equal((await get('192.0.2.6')).status,200);
  assert.equal((await setup({enabled:false})).status,200);
  assert.equal((await get('192.0.2.6')).status,404);
  assert.equal((await action('remove_plugin',{id:KOMARI_COMPAT_PACKAGE.id})).status,200);
  assert.equal((await setup({enabled:true})).status,404);
  assert.equal((await install()).status,200);
  assert.deepEqual((await installed()).allowlist,[]);
});
