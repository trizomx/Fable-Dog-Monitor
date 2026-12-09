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
