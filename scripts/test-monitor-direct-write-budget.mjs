import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import {ensureDirect} from '../src/features/monitoring/direct.js';
const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local")}}',d1Databases:['DB'],port:0});
try{
 const db=await mf.getD1Database('DB');
 await ensureDirect(db);
 const node='00000000-0000-0000-0000-000000000001',at=1800000000000;
 const m=async(sql,...args)=>(await db.prepare(sql).bind(...args).run()).meta.rows_written;
 const raw=await m('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)',node,at,at,'{}');
 const next=await m('INSERT INTO monitor_direct_blocks(node_id,at,epoch,events) VALUES (?,?,?,?)',node,at+300000,at,'{}');
 const late=await m("UPDATE monitor_direct_blocks SET events='{}' WHERE node_id=? AND at=?",node,at);
 const summary=await m("INSERT INTO monitor_direct_hours VALUES (?,?,'[]')",node,at);
 const dirty=await m('DELETE FROM monitor_direct_dirty WHERE node_id=? AND at=?',node,at);
 const rawPrune=await m('DELETE FROM monitor_direct_blocks WHERE node_id=? AND at=?',node,at);
 const sumPrune=await m('DELETE FROM monitor_direct_hours WHERE node_id=? AND at=?',node,at);
 const regularPerNode=(next+rawPrune)*288+(summary+dirty+sumPrune)*24;
 assert.equal(regularPerNode,1248);
 assert.equal(late,2);
 console.log(JSON.stringify({raw,next,late,summary,dirty,rawPrune,sumPrune,regularPerNode,
   regular17:regularPerNode*17,modelOnly:true},null,2));
}finally{await mf.dispose();}
