import assert from 'node:assert/strict';
import test from 'node:test';
import {Miniflare} from 'miniflare';
import {initDatabase} from '../src/database/schema.js';
import {listNoticeEvents, readVisibleNoticeEvent, updateNoticeEvent} from '../src/features/publicNotices/events.js';
import {publicNoticeFeature} from '../src/features/publicNotices/feed.js';
import {publishTrafficPoolGapNotice} from '../src/features/publicNotices/trafficPoolGap.js';

const poolId='00000000-0000-4000-8000-000000000001';
const nodeId='00000000-0000-4000-8000-000000000002';
const cardId='00000000-0000-4000-8000-000000000003';
const outsider='00000000-0000-4000-8000-000000000004';
const minute=60_000,hour=60*minute;
const now=Date.UTC(2026,11,13,12),monthStart=Date.UTC(2026,10,30,16);
const payload={poolId,monthStart,from:now-80*minute,to:now-60*minute,poolName:'10.0.0.1 private label'};
const site={public_notice_enabled:'true',show_tf:'true',public_notice_guest_enabled:'true',public_notice_guest_shared:'false'};
test('monthly pool gap notices are atomic, private, bounded, current, and rendered in the existing ledger',async t=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:['DB']});
  t.after(()=>mf.dispose());
  const DB=await mf.getD1Database('DB'),env={DB};
  await initDatabase(DB);
  await DB.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)').bind('site_options',JSON.stringify(site)).run();
  for(const [id,name] of [[nodeId,'secret node 10.0.0.2'],[cardId,'public card']]){
    await DB.prepare("INSERT INTO servers(id,name,is_hidden,history_partition_id,timestamp) VALUES (?,?, '0',?,?)")
      .bind(id,name,id===nodeId?1:2,monthStart).run();
  }
  const policy={enabled:true,cards:[{nodeId:cardId}],trafficPools:{pools:[
    {id:poolId,name:payload.poolName,members:[nodeId],cards:[cardId]},
    {id:outsider,name:'private draft',members:[nodeId],cards:[]}
  ]}};
  await DB.prepare("INSERT INTO settings(key,value) VALUES ('plugin:service-links:policy',?)").bind(JSON.stringify(policy)).run();
  assert.equal(await publishTrafficPoolGapNotice(env,{...payload,to:now-3*hour},now),false);
  assert.equal(await publishTrafficPoolGapNotice(env,{...payload,from:now-4*hour,to:now-3*hour},now),false);
  assert.equal(await publishTrafficPoolGapNotice(env,{...payload,monthStart:monthStart-1},now),false);
  assert.equal(await publishTrafficPoolGapNotice(env,{...payload,poolId:outsider},now),false);
  await DB.prepare("UPDATE settings SET value=json_set(value,'$.public_notice_enabled','false') WHERE key='site_options'").run();
  assert.equal(await publishTrafficPoolGapNotice(env,payload,now),false);
  await DB.prepare("UPDATE settings SET value=json_set(value,'$.public_notice_enabled','true') WHERE key='site_options'").run();
  await DB.prepare("UPDATE settings SET value=json_set(value,'$.show_tf','false') WHERE key='site_options'").run();
  assert.equal(await publishTrafficPoolGapNotice(env,payload,now),false);
  await DB.prepare("UPDATE settings SET value=json_remove(value,'$.show_tf') WHERE key='site_options'").run();
  assert.deepEqual((await Promise.all([publishTrafficPoolGapNotice(env,payload,now),publishTrafficPoolGapNotice(env,payload,now)])).sort(),[false,true]);
  const {results:plan}=await DB.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM fable_notice_events
    WHERE kind='traffic_pool_gap' AND server_id=? AND occurred_at>=?
      AND json_extract(detail,'$.gap_from')<? AND json_extract(detail,'$.gap_to')>?`)
    .bind(poolId,monthStart,payload.to,payload.from).all();
  assert.ok(plan.some(node=>node.detail.includes('USING INDEX idx_fable_notice_pool_gap')),JSON.stringify(plan));
  let ledger=await listNoticeEvents(DB,'public');
  assert.equal(ledger.unread,1);
  const item=ledger.events[0];
  assert.deepEqual(item,{id:item.id,name:'Traffic pool',kind:'traffic_pool_gap',phase:'notice',started_at:now,
    read:false,pinned:false,gap_from:payload.from,gap_to:payload.to});
  assert.ok(!JSON.stringify(item).includes(poolId));
  assert.ok(!JSON.stringify(item).includes('10.0.0.'));
  let feed=await publicNoticeFeature(DB,site,true,false,now);
  assert.equal(feed.fable_notice_events.mode,'guest-dot');
  assert.equal(feed.fable_notice_events.events[0].read,undefined);
  assert.equal(feed.fable_notice_events.events[0].gap_to,payload.to);
  assert.equal(await readVisibleNoticeEvent(DB,item.id,true,now),0);
  assert.equal(await updateNoticeEvent(DB,item.id,{deleted:true},now),true);
  const second=await mf.getD1Database('DB');
  assert.equal(await publishTrafficPoolGapNotice({DB:second},payload,now+1),false);
  assert.equal(await publishTrafficPoolGapNotice(env,{...payload,from:payload.from+1},now+2),false);
  assert.equal(await publishTrafficPoolGapNotice(env,{...payload,from:now-55*minute,to:now-38*minute},now+3),true);
  assert.equal(await publishTrafficPoolGapNotice(env,{...payload,from:now-33*minute,to:now-16*minute},now+4),true);
  assert.equal(await publishTrafficPoolGapNotice(env,{...payload,from:now-15*minute,to:now-minute},now+5),false);
  await DB.prepare("UPDATE servers SET is_hidden='1' WHERE id=?").bind(nodeId).run();
  ledger=await listNoticeEvents(DB,'public');
  assert.deepEqual(ledger.events,[]);
  assert.equal(ledger.unread,0);
  await DB.prepare("UPDATE servers SET is_hidden='0' WHERE id=?").bind(nodeId).run();
  await DB.prepare("UPDATE settings SET value=json_set(value,'$.public_notice_guest_enabled','false') WHERE key='site_options'").run();
  feed=await publicNoticeFeature(DB,site,true,false,now);
  assert.deepEqual(feed,{});
});
