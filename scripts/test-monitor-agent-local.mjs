// Usage after Wrangler dry-run bundle:
// node scripts/test-monitor-agent-local.mjs /absolute/path/to/worker/index.js
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname,resolve } from 'node:path';
import { Miniflare } from 'miniflare';
import { initDatabase } from '../src/database/schema.js';
import { readMonitorFleet } from '../src/features/monitoring/snapshot.js';
import { readNodeLatency, saveMonitorTask } from '../src/features/monitoring/store.js';

const entry=resolve(process.argv[2]);
const inline=process.argv[3]==='inline';
const now=Date.now()-5000, from=Math.floor(now/3600000)*3600000-3*3600000;
const node='00000000-0000-0000-0000-000000000009', secret='local-test-only-secret';
const mf=new Miniflare({scriptPath:entry,modulesRoot:dirname(entry),modules:true,
  compatibilityDate:'2024-12-01',compatibilityFlags:['nodejs_compat'],
  d1Databases:['DB'],durableObjects:{MONITOR_BUFFER:{className:'MonitorBuffer',useSQLite:true},MONITOR_SNAPSHOT:{className:'MonitorSnapshot',useSQLite:true},METRICS_BROADCASTER:{className:'MetricsBroadcaster',useSQLite:true}},
  bindings:{API_SECRET:secret,MONITOR_PACKED_FROM:String(from)}});
try {
  const db=await mf.getD1Database('DB');
  await initDatabase(db);
  await db.prepare("INSERT INTO servers (id,name,is_hidden,history_partition_id) VALUES (?,?,'0',1)").bind(node,'local synthetic').run();
  const tasks=[];
  for(const kind of ['tcp','icmp','nexttrace_tcp'])
    tasks.push(await saveMonitorTask(db,{id:null,revision:null,sort_order:null,name:'Local '+kind,kind,target:kind==='icmp'?'example.com':'example.com:443',interval_seconds:60,timeout_seconds:2,enabled:true,node_mode:'selected',node_ids:[node]},now));
  const endpoint=(await mf.ready).origin;
  await new Promise((yes,no)=>{
    const child=spawn('go',['test','./internal/cfprobe','-run',inline?'^TestMonitorInlineReplayWorkerd$':'^TestServiceMonitorReplayWorkerd$','-count=1','-v'],{
      cwd:new URL('../agent/',import.meta.url),stdio:'inherit',
      env:{...process.env,FABLE_TEST_MONITOR_ENDPOINT:endpoint,FABLE_TEST_MONITOR_NODE:node,FABLE_TEST_MONITOR_SECRET:secret,FABLE_TEST_MONITOR_NOW:String(now)}
    });
    child.once('error',no);
    child.once('exit',code=>code===0?yes():no(new Error('Go integration fixture failed: '+code)));
  });
  const MONITOR_BUFFER=await mf.getDurableObjectNamespace('MONITOR_BUFFER');
  const MONITOR_SNAPSHOT=await mf.getDurableObjectNamespace('MONITOR_SNAPSHOT');
  const shared=await readMonitorFleet({env:{MONITOR_SNAPSHOT}},[node]);
  for(const task of tasks) assert.equal(shared.get(node)[task.id].latency_ms,25);
  const raw=await MONITOR_BUFFER.get(MONITOR_BUFFER.idFromName(node)).fetch('https://monitor.internal/latest?since='+from);
  const hot=await raw.json(), points=Object.values(hot.blocks).flat();
  assert.equal(points.length,inline?12:9);
  for(const task of tasks) {
    assert.equal(hot.latest[task.id].latency_ms,25);
    const expected=task.kind==='tcp'?null:1;
    for(const point of points.filter(row=>row[0]===task.id)) assert.equal(point[7],expected);
  }
  // Query at the newest point, while the old block is still queued. The
  // client sees the current data, and only sealed older blocks will be drawn.
  const preview=await readNodeLatency(db,node,24,false,now,{from,env:{MONITOR_BUFFER,MONITOR_SNAPSHOT}});
  for(const series of preview.series) assert.equal(series.points.at(-1).avg_latency_ms,25);
  console.log('Local Go -> workerd: '+(inline?'combined WSS/HTTP transport, lost ACK retry and isolated history':'legacy standalone replay')+'; packet data and 25 ms live preserved.');
} finally {await mf.dispose();}
