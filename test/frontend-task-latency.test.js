import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeTaskLatency, supportsTaskLatency } from '../src/frontend/utils/taskLatency.js';

test('latency overlay requires an advertised backend and the same node and period', () => {
  assert.equal(supportsTaskLatency({}, 24), false);
  assert.equal(supportsTaskLatency({features:{service_monitoring:true}}, 24), false);
  assert.equal(supportsTaskLatency({features:{monitor_latency:true}}, 0.167), true);
  const point = {bucket_start:Date.now(), avg_latency_ms:0};
  const response={id:'original',hours:24,bucket_seconds:3600,series:[{task_id:'k1',name:'Test latency',points:[point]}]};
  assert.deepEqual(normalizeTaskLatency(response, 'other', 24), []);
  assert.deepEqual(normalizeTaskLatency(response, 'original', 168), []);
  assert.equal(normalizeTaskLatency(response, 'original', 24)[0].points[0].value, 0);
});

test('empty or unavailable samples never become zero; explicit gaps remain while valid data is present', () => {
  const now = Date.now();
  const series = [
    { task_id:'a', name:'Expired', points:[{bucket_start:now-3*86400000,avg_latency_ms:12}] },
    { task_id:'b', name:'Unavailable', points:[{bucket_start:now-1000,avg_latency_ms:null}] },
    { task_id:'c', name:'Valid', points:[{bucket_start:now-1000,avg_latency_ms:null},{bucket_start:now-100,avg_latency_ms:51}] }
  ];
  const actual = normalizeTaskLatency({id:'node',hours:24,bucket_seconds:0,series}, 'node',24, now);
  assert.deepEqual(actual.map(s=>s.name), ['Valid']);
  assert.deepEqual(actual[0].points.map(p=>p.value), [null,51]);
});

test('measured ICMP zero and failure survive; known TCP follows the fixed Nezha estimate and legacy unknown rows do not', async () => {
  const { calculatePacketLoss } = await import('../src/shared/monitorPacketLoss.js')
  const now = Date.now()
  const fixture = [
    ['icmp', [11, null, 9], [0, 100, null]],
    ['tcp', [50, null, 50], [null, null, null]],
    [undefined, [83, null, 71], [7, 7, 7]]
  ]
  const data = { id:'test', hours:1, bucket_seconds:0, series:fixture.map(([kind, values, losses],idx)=>({
    name:'fixture'+idx, task_id:String(idx), kind,
    points:values.map((value,i)=>({ bucket_start:now-120000+1000*i, avg_latency_ms:value, packet_loss_pct:losses[i] }))
  })) }
  const result = normalizeTaskLatency(data,'test',1,now)
  assert.deepEqual(result.map(r=>r.points.map(p=>p.loss)), [[0,100,null],[0,30,21],[null,null,null]])
  for (const [input, output] of [
    [[10,10,10], [0,0,0]],
    [[0,10,null,3000,5000,10000,35000], [100,70,79,55.3,41.71,47.2,58.54]],
    [[50,100,600,70], [0,4.47,7.39,5.17]],
    [[null,50,50,50], [100,70,49,34.3]]
  ]) assert.deepEqual(calculatePacketLoss(input),output)
})

test('a full 30-second day is not truncated by the old 800-point cap', () => {
  const now = Date.now(), t = Math.floor(now / 30000) * 30000;
  const points = Array.from({length:2880}, (_, i) => ({bucket_start:t - (2879-i)*30000, avg_latency_ms:12}));
  points[0].resolution_seconds = 3600;
  const result = normalizeTaskLatency({id:'node',hours:24,bucket_seconds:30,series:[{task_id:'a',name:'Sample',points}]}, 'node', 24, now);
  assert.equal(result[0].points.length, 2880);
  assert.equal(result[0].points[0].resolution, 3600);
});

test('NextTrace latest loss is separate from its historical chart and preserves zero vs unknown', () => {
  const now = Date.now();
  const series = [0,50,null].map((loss,i)=>({
    task_id:String(i), name:'Trace '+i, kind:'nexttrace_tcp', latest_packet_loss_pct:loss,
    points:[{bucket_start:now-1000,avg_latency_ms:loss === null ? null : 22,packet_loss_pct:null}]
  }));
  const result = normalizeTaskLatency({id:'node',hours:24,bucket_seconds:30,series},'node',24,now);
  assert.deepEqual(result.map(r=>r.latestLoss),[0,50,null]);
  assert.deepEqual(result.map(r=>r.points[0].loss),[null,null,null]);
});
