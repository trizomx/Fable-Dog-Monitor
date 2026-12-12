import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import worker from '../src/index.js';
import { generateToken } from '../src/middleware/auth.js';
import { saveSiteOptions, loadSiteSettings } from '../src/utils/settings.js';
import { ensureEventLog, listNoticeEvents } from '../src/features/publicNotices/events.js';

test('bulk writes require admin and update only selected, existing rows in the requested shelf', async t=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
 t.after(()=>mf.dispose());
 const DB=await mf.getD1Database('DB'),env={DB,API_SECRET:'batch-fixture-only'},ctx={waitUntil(){}};
 const fetch=globalThis.fetch;
 t.mock.method(globalThis,'fetch',(input,...args)=>{
  const u=new URL(typeof input==='string'?input:input.url||input);
  return ['github.com','api.github.com','raw.githubusercontent.com'].includes(u.hostname)?Promise.resolve(new Response('{}',{status:503})):fetch(input,...args);
 });
 const base='https://fixture.example.net';
 await worker.fetch(new Request(base+'/api/config'),env,ctx);
 await saveSiteOptions(DB,{public_notice_enabled:'true',jwt_secret:'v'.repeat(36),password:'fixture-hash'});
 const jwt=await generateToken(env,await loadSiteSettings(DB));
 const call=(payload,auth=true)=>worker.fetch(new Request(base+'/admin/api',{method:'POST',headers:{
  'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+jwt}:{})},body:JSON.stringify(payload)}),env,ctx);
 const change=(operation,ids,archive=false,auth=true)=>call({action:'batch_public_notice_state',operation,ids,archive,alert_page:0},auth);
 await ensureEventLog(DB);
 const now=Date.now();
 for(const [id,pin,oldArchive] of [['alpha',1,0],['beta',0,0],['gamma',0,1],['delta',0,0]]){
  await DB.prepare(`INSERT INTO fable_notice_events(id,server_id,kind,phase,occurred_at,is_pinned,is_archived)
    VALUES(?,'fixture','offline','recovery',?,?,?)`).bind(id,now,pin,oldArchive).run();
 }
 assert.equal((await change('read',['alpha'],false,false)).status,401);
 for(const [operation,ids,archive] of [['read',['alpha','alpha']],['read',Array.from({length:101},(_,i)=>'row'+i)],
  ['bogus',['alpha']],['restore',['alpha']],['archive',['alpha'],true],['read',[]],['read',['alpha'],'true']])
  assert.equal((await change(operation,ids,archive)).status,400);
 let r=await change('read',['alpha','beta','gamma','missing']);
 assert.equal(r.status,200);
 assert.equal((await r.json()).processed,2);
 const row=id=>DB.prepare('SELECT is_read,read_at,is_pinned,is_archived,is_deleted FROM fable_notice_events WHERE id=?').bind(id).first();
 const first=(await row('alpha')).read_at;
 assert.ok(first>=now);
 assert.equal((await row('gamma')).is_read,0);
 assert.equal((await row('delta')).is_read,0);
 await change('read',['alpha']);
 assert.equal((await row('alpha')).read_at,first);
 await change('archive',['alpha','beta']);
 let projected=(await listNoticeEvents(DB,'archive')).events.map(e=>e.id);
 assert.deepEqual(new Set(projected),new Set(['alpha','beta','gamma']));
 await change('restore',['alpha','beta'],true);
 assert.equal((await row('alpha')).is_pinned,1);
 assert.equal((await row('alpha')).is_read,1);
 await change('unread',['alpha','beta']);
 assert.equal((await row('beta')).read_at,null);
 assert.equal((await row('alpha')).is_read,0);
 assert.equal((await (await change('delete',['beta','gamma','missing'])).json()).processed,1);
 assert.equal((await row('beta')).is_deleted,1);
 assert.equal((await row('gamma')).is_deleted,0);
 assert.equal((await (await change('delete',['gamma'],true)).json()).processed,1);
 assert.equal((await row('delta')).is_deleted,0);
});

test('select-all is scoped to the visible page and a rejected delete is never sent',async()=>{
 const source=await readFile(new URL('../src/frontend/views/admin/components/PublicNoticeList.vue',import.meta.url),'utf8');
 const script=source.split('<script setup>')[1].split('</script>')[0].replace(/^import .*\n/gm,'');
 const sent=[],responses=[
  {items:[{id:'one'},{id:'two'}],alert_page:0,more_alerts:true},
  {items:[{id:'three'}],alert_page:1,more_alerts:false},
  {items:[{id:'three'}],alert_page:1,more_alerts:false,processed:1},
 ];
 let confirm=0;
 const api=new Function('ref','computed','onMounted','watch','adminApi','defineProps','window',
  script+'\nreturn {goToPage,applyBatch,selectPage,selectItem,allSelected,someSelected,batchStatus};')(
  value=>({value}),fn=>({get value(){return fn()}}),()=>{},()=>{},async body=>{sent.push(body);return {data:responses.shift()}},
  ()=>({apiIndex:0,trans:{publicNoticeBatchDeleteConfirm:'Delete {count}?',publicNoticeBatchProcessed:'Processed {count}'}}),
  {confirm:()=>{confirm++;return false}});
 await api.goToPage(0);
 api.selectItem('one',true);
 assert.equal(api.someSelected.value,true);
 api.selectPage(true);
 assert.equal(api.allSelected.value,true);
 await api.goToPage(1,true);
 assert.equal(api.allSelected.value,false);
 api.selectPage(true);
 await api.applyBatch('delete');
 assert.equal(confirm,1);
 assert.equal(sent.length,2);
 await api.applyBatch('restore');
 assert.deepEqual(sent[2],{action:'batch_public_notice_state',ids:['three'],operation:'restore',archive:true,alert_page:1});
 assert.equal(api.batchStatus.value,'Processed 1');
 assert.equal(api.allSelected.value,false);
});
