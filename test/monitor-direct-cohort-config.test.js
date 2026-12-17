import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const script=fileURLToPath(new URL('../scripts/append-monitor-direct-cohort.mjs',import.meta.url));
const a='00000000-0000-4000-8000-00000000000a', b='00000000-0000-4000-8000-00000000000b';
const generated='name = "local-fixture"\n[vars]\nMONITOR_PACKED_FROM = "1797134400000"\n';
function testConfig(fn) {
  const dir=mkdtempSync(join(tmpdir(),'fable-wrangler-config-'));
  const file=join(dir,'wrangler.toml');
  try {
    writeFileSync(file,generated);
    const run=raw=>execFileSync(process.execPath,[script,file],
      {env:{...process.env,MONITOR_DIRECT_D1_NODES:raw},stdio:'pipe'});
    fn(run,()=>readFileSync(file,'utf8'),body=>writeFileSync(file,body));
  } finally {rmSync(dir,{recursive:true,force:true});}
}

test('unset or empty repository cohort leaves generated vars unchanged',()=>testConfig((run,read)=>{
  run('');run('  ');
  assert.equal(read(),generated);
}));

test('valid UUID cohort appends one correctly quoted variable in generated [vars]',()=>testConfig((run,read)=>{
  run(' '+a.toUpperCase()+','+b+' ');
  const emitted=read();
  const quoted=emitted.split('\n').find(s=>s.startsWith('MONITOR_DIRECT_D1_NODES = ')).split(' = ')[1];
  assert.equal(JSON.parse(quoted),a+','+b);
  assert.ok(emitted.startsWith(generated));
  assert.throws(()=>run(a),/fresh \[vars\]/);
  assert.equal(read(),emitted);
}));

test('unsafe, duplicate, oversized, or misplaced cohorts fail without editing config',()=>testConfig((run,read,write)=>{
  for(const value of [a+','+a.toUpperCase(),a+',','"'+a+'"',a+'\n[other]\nunrelated="true"',
    Array.from({length:18},(_,i)=>a.slice(0,-2)+String(i).padStart(2,'0')).join(',')]){
    assert.throws(()=>run(value),/use at most 17 unique/);
    assert.equal(read(),generated);
  }
  const wrong=generated+'[assets]\ndirectory = "./dist"';
  write(wrong);
  assert.throws(()=>run(a),/fresh \[vars\]/);
  assert.equal(read(),wrong);
}));
