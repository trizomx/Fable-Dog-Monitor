<template>
 <section>
  <h3>共享流量池</h3>
  <label class="pool-visibility">
   <input type="checkbox" role="switch" :checked="showPoolDetails" :disabled="busy"
    @change="setVisibility($event)"/> 前台显示流量池详情
  </label>
  <p>关闭后前台仍显示双环和剩余额度，但不能展开明细。</p>
  <p>直接选成员和需要显示额度的链路卡片，无需节点标签。关联前请先保存链路卡片。</p>
  <p>新节点从首次上报起计量。计费周期在「服务器 → 编辑」纠正；北京时间自然月在下方单独纠正。</p>
  <article v-for="pool in pools" :key="pool.id">
   <label>流量池名称 <input v-model.trim="pool.name" maxlength="60" :disabled="busy"/></label>
   <div class="grid">
    <fieldset :disabled="busy">
     <legend>成员节点（1–8 台）</legend>
     <label v-for="node in nodes" :key="node.id"><input type="checkbox" :value="node.id" v-model="pool.members"
       :disabled="elsewhere(pool,node.id,'members')||pool.members.length>=8&&!pool.members.includes(node.id)"/>{{node.name}}</label>
    </fieldset>
    <fieldset :disabled="busy">
     <legend>显示此池的链路卡片</legend>
     <label v-for="card in cards" :key="card.nodeId"><input type="checkbox" :value="card.nodeId" v-model="pool.cards"
       :disabled="elsewhere(pool,card.nodeId,'cards')"/>{{card.name||nodes.find(x=>x.id===card.nodeId)?.name||'链路卡片'}}</label>
    </fieldset>
   </div>
   <p v-if="results[pool.id]?.available">订购周期已用 {{gib(results[pool.id].billingUsed)}}，自然月已用 {{gib(results[pool.id].monthlyUsed)}}，剩余 {{gib(results[pool.id].remaining)}} / {{gib(results[pool.id].quota)}}<br/>
     <span v-if="results[pool.id].approximate">自然月基于留存样本估算。</span></p>
   <template v-else>
    <p v-if="results[pool.id]?.billingWindow">计费周期已用 {{gib(results[pool.id].billingWindow.used)}} / {{gib(results[pool.id].billingWindow.quota)}}</p>
    <p v-if="results[pool.id]?.monthlyWindow">北京时间自然月已用 {{gib(results[pool.id].monthlyWindow.used)}} / {{gib(results[pool.id].monthlyWindow.quota)}}</p>
    <p v-else-if="results[pool.id]?.lastKnownMonthlyWindow">上次确认的自然月用量 {{gib(results[pool.id].lastKnownMonthlyWindow.used)}}（截至 {{dateCN.format(results[pool.id].lastKnownMonthlyWindow.asOf)}}，不计入当前余额）</p>
    <p>{{results[pool.id]?.billingWindow && !results[pool.id]?.monthlyWindow && !results[pool.id]?.correctionIssue ? '暂未算出自然月用量，先显示计费周期。' : (results[pool.id]?.billingWindow && results[pool.id]?.monthlyWindow ? '已分开显示两种用量，订购周期重置时间尚未确认。' : resultMessage(pool))}}</p>
   </template>
   <p v-if="monthlyCorrections[pool.id]?.directional">
    {{results[pool.id]?.available||results[pool.id]?.monthlyWindow?'本月已按上、下行校正，之后按上报累加。':'本月上下行纠正记录已保存，暂未算出自然月用量。'}}
   </p>
   <p v-else-if="monthlyCorrections[pool.id]">旧版只校正了总量；请核对账单后按上、下行重新填写。</p>
   <p v-if="results[pool.id]?.monthlyDiagnostic">{{monthlyIssue(results[pool.id].monthlyDiagnostic)}}</p>
   <div v-if="results[pool.id]?.monthlyGaps?.length">
    <p>缺失时段未计入用量，恢复后继续累计。自然月用量可能偏低，请核实。</p>
    <ul><li v-for="gap in results[pool.id].monthlyGaps" :key="gap.from + ':' + gap.to">
     {{dateCN.format(gap.from)}} 至 {{dateCN.format(gap.to)}}（北京时间）
    </li></ul>
   </div>
   <div v-if="correctionDraft?.id===pool.id" class="monthly-correction">
     <fieldset v-for="member in correctionDraft.nodes" :key="member.id" :disabled="busy">
       <legend>{{nodes.find(n=>n.id===member.id)?.name || '节点不可用'}}</legend>
       <div class="grid">
         <label>本月上行已用（GiB）<input v-model="member.tx" type="number" min="0" step="any"/></label>
         <label>本月下行已用（GiB）<input v-model="member.rx" type="number" min="0" step="any"/></label>
       </div>
     </fieldset>
     <p>按每台节点的计费方向汇总，只改自然月，到下月自动恢复。</p>
     <footer>
       <button class="btn" type="button" :disabled="busy || correctionBytes===null" @click="saveCorrection(pool.id,correctionBytes)">保存纠正</button>
       <button class="btn" type="button" :disabled="busy" @click="correctionDraft=null">取消</button>
     </footer>
   </div>
   <footer v-else>
    <button class="btn" type="button" :disabled="busy||dirty" @click="run('refresh_link_traffic_pool',{id:pool.id})">刷新用量</button>
    <button class="btn" type="button" :disabled="busy||dirty" @click="editCorrection(pool.id)">纠正自然月用量</button>
    <button v-if="monthlyCorrections[pool.id]!=null" class="btn" type="button" :disabled="busy||dirty" @click="saveCorrection(pool.id,null)">取消纠正</button>
    <button class="btn" type="button" :disabled="busy" @click="pools=pools.filter(x=>x.id!==pool.id)">移除流量池</button>
   </footer>
  </article>
  <footer><button class="btn" type="button" :disabled="busy||pools.length>=8||nodes.length<1"
    @click="newPool">＋ 新建流量池</button>
   <button class="btn" type="button" :disabled="busy||!dirty||!valid" @click="run('set_link_traffic_pools',{pools})">保存流量池</button></footer>
  <p v-if="error" role="alert">{{error}}</p>
 </section>
</template>
<script setup>
import {computed,onMounted,ref} from 'vue'
import {adminApi} from '../../../utils/api'
const props=defineProps({selectedApiIndex:Number,nodes:Array,cards:Array})
const pools=ref([]),baseline=ref('[]'),results=ref({}),showPoolDetails=ref(false),error=ref(''),busy=ref(false)
const monthlyIssues={
 noUsableSamples:'没有可用的流量样本',
 noBaseline:'找不到自然月的起始样本',
 boundaryGap:'跨月样本间隔过长',
 sampleGap:'用于计算的相邻样本间隔超过 20 分钟',
 counterRollback:'网卡累计计数回退，无法确认连续性',
 invalidCounter:'样本的累计数据不合法',
 noInitialReport:'找不到节点首报',
 latestSampleMismatch:'最新样本不在本次计算结果里',
 queryFailed:'读取流量样本失败',
 directionRequired:'旧纠正未分开记录上下行',
}
const dateCN=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'})
function monthlyIssue(issue) {
 const times=[issue.from,issue.to].filter(v=>Number.isFinite(v)).map(v=>dateCN.format(v)).join(' 至 ')
 const anchor=Number.isFinite(issue.anchorAt)?`；纠正基准：${dateCN.format(issue.anchorAt)}`:''
 const changed=issue.correction==='invalidated'?'纠正记录与当前节点设置不匹配；':''
 return `自然月未算出：${changed}${monthlyIssues[issue.code]??'计算未完成'}${times?`（${times}）`:''}${anchor}。`
}
const monthlyCorrections=ref({}),correctionDraft=ref(null)
const bytesFromGiB=raw=>{
 if(raw===''||raw==null)return null
 const n=Math.round(Number(raw)*1024**3)
 return Number.isSafeInteger(n)&&n>=0?n:null
}
const correctionBytes=computed(()=>{
 if(!correctionDraft.value)return null
 const rows=correctionDraft.value.nodes.map(x=>({id:x.id,rx:bytesFromGiB(x.rx),tx:bytesFromGiB(x.tx)}))
 return rows.every(x=>x.rx!==null&&x.tx!==null)?rows:null
})
function editCorrection(id){
 const pool=pools.value.find(p=>p.id===id)
 const readings=new Map((results.value[id]?.monthlyByNode||[]).map(x=>[x.id,x]))
 const input=n=>n==null?'':n/1024**3
 correctionDraft.value={id,nodes:pool.members.map(member=>({id:member,rx:input(readings.get(member)?.rx),tx:input(readings.get(member)?.tx)}))}
}
async function saveCorrection(id,usageByNode){
 if(await run('set_link_traffic_pool_monthly_usage',{id,usageByNode}))correctionDraft.value=null
}
const newPool=()=>pools.value.push({id:globalThis.crypto.randomUUID(),name:'',members:[],cards:[]})
const dirty=computed(()=>JSON.stringify(pools.value)!==baseline.value)
const valid=computed(()=>pools.value.every(x=>x.name.trim()&&x.members.length>=1&&x.members.length<=8)&&pools.value.flatMap(x=>x.members).length<=24)
const elsewhere=(pool,id,type)=>pools.value.some(x=>x.id!==pool.id&&x[type].includes(id))
const gib=n=>(n/1024**3).toLocaleString('zh-CN',{maximumFractionDigits:2})+' GiB'
const reasons={history:'历史不足或断档，不能用订购周期用量代替自然月。',quota:'请为各节点设置流量额度和计费方向。',members:'部分成员已不可用或转为私有。',freshness:'部分成员没有近期上报。'}
function resultMessage(pool){
 const result=results.value[pool.id]
 if(result?.correctionIssue==='directionRequired')return '旧版总量无法用于取上下行较大值，请按上、下行重新纠正。'
 if(result?.reason==='schedule'){
  if(result.scheduleIssue==='notConfigured')return pool.members.length===1?'请先在服务器设置中配置该节点的精确流量重置周期。':'请先为各成员配置精确流量重置周期。'
  if(result.scheduleIssue==='mismatch')return '各成员当前的流量计费周期不一致。'
  return pool.members.length===1?'该节点尚未上报当前计费周期。请核对流量重置设置，等 Agent 上报后再刷新。':'部分成员尚未确认当前计费周期。请核对设置，等 Agent 上报后再刷新。'
 }
 return reasons[result?.reason]||'尚未计算，请保存后刷新。'
}
async function setVisibility(event){
 const el=event.target
 const changed=await run('set_link_traffic_pool_visibility',{showPoolDetails:el.checked})
 if(!changed)el.checked=showPoolDetails.value
}
async function run(action,body={}){
 if(busy.value)return false
 busy.value=true;error.value=''
 try{
  const r=await adminApi({action,...body},props.selectedApiIndex)
  if(r.error||!Array.isArray(r.data?.pools)){error.value=r.status===409?(action==='set_link_traffic_pool_monthly_usage'?'无法保存纠正，请确认成员近期已上报，然后刷新重试。':'流量池设置已变化，请重新打开后刷新。'):'操作未完成，请检查成员节点和链路卡片。';return false}
  showPoolDetails.value=r.data.showPoolDetails===true
  monthlyCorrections.value=r.data.monthlyCorrections??{}
  if(action!=='set_link_traffic_pool_visibility'){
   pools.value=r.data.pools;baseline.value=JSON.stringify(pools.value);results.value=r.data.results
  }
  return true
 }catch{error.value='操作未完成。';return false}finally{busy.value=false}
}
onMounted(()=>run('list_link_traffic_pools'))
</script>
<style scoped>
section{margin-block:1rem .5rem;padding-top:.85rem;border-top:1px solid #8885}
h3{font-size:1rem;margin:0 0 .65rem}p,legend,label{font-size:.83rem}
article{padding:.65rem;margin:.65rem 0;border:1px solid #8885;border-radius:.55rem}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:.55rem}
fieldset{border:0;padding:0;margin:.55rem 0;min-width:0}
fieldset label{display:flex;align-items:baseline;gap:.4rem;margin:.2rem 0}
.monthly-correction{margin:.5rem 0}.monthly-correction fieldset{padding:.4rem .55rem;border:1px solid #8885;border-radius:.45rem}.monthly-correction label{display:grid;gap:.25rem}.monthly-correction input{min-width:0;width:100%}
.pool-visibility{display:flex;align-items:center;gap:.4rem}
footer{display:flex;flex-wrap:wrap;gap:.4rem}
</style>
