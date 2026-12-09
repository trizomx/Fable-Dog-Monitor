<template>
  <div class="migration-entry"><button class="btn" type="button" aria-haspopup="dialog" @click="open">{{ l.title }}</button></div>
  <dialog ref="dialog" class="modal-dialog migration-dialog" aria-labelledby="migration-title" @close="closed">
    <header class="modal-header">
      <h2 id="migration-title" class="modal-title">{{ l.title }}</h2>
      <button type="button" class="modal-close" :aria-label="trans.close" @click="dialog.close()">×</button>
    </header>
    <div class="migration-body">
      <p>{{ l.intro }}</p>
      <label class="form-group"><span class="form-label">{{ l.target }}</span>
        <input v-model.trim="target" class="form-input" type="url" placeholder="https://monitor.example.com/update" :disabled="busy" autocomplete="off" spellcheck="false">
      </label>
      <fieldset :disabled="busy" class="migration-scope"><legend>{{ l.scope }}</legend>
        <label><input type="radio" name="migration-scope" value="selected" v-model="scope" :disabled="!selectedIds.length">{{ l.selected }} ({{ selectedIds.length }})</label>
        <label><input type="radio" name="migration-scope" value="all" v-model="scope">{{ l.all }}</label>
      </fieldset>
      <p class="migration-muted">{{ l.available }}：{{ eligible.length }}<template v-if="capped"> · {{ l.capped }}</template></p>
      <p v-if="message" aria-live="polite">{{ message }}</p>
      <p v-else-if="target && normalized !== origin" class="migration-muted">{{ l.input }}</p>
      <div v-if="loading && !nodes.length" class="migration-loading" role="status"><span class="loading-spinner"></span></div>
      <ul v-if="nodes.length" class="migration-nodes">
        <li v-for="n in nodes" :key="n.id">
          <div class="migration-node"><strong>{{ n.name || n.id }}</strong>
            <span>{{ n.endpoint || '—' }}<template v-if="n.target && n.target !== n.endpoint"> → {{ n.target }}</template></span>
          </div>
          <div class="migration-node-status"><span :data-state="n.state">{{ status(n) }}</span>
            <button v-if="n.job && ['queued','checking'].includes(n.state)" class="btn btn-sm" type="button" :disabled="busy" @click="cancel(n.job)">{{ l.cancel }}</button>
          </div>
        </li>
      </ul>
      <div class="modal-footer migration-actions">
        <button type="button" class="btn" :disabled="busy || loading" @click="load()">{{ trans.refresh }}</button>
        <button type="button" class="btn" :disabled="!canQueue" @click="queue(true)">{{ l.test }}</button>
        <button type="button" class="btn btn-primary" :disabled="!canQueue" @click="queue(false)">{{ l.apply }}</button>
      </div>
    </div>
  </dialog>
</template>
<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { currentLang } from '../../../utils/i18n'
import { http, DEFAULT_REQUEST_TIMEOUT_MS } from '../../../utils/http.js'

const zh={
 title:'迁移上报地址',intro:'请从新域名登录同一个面板。建议先选一台试迁，再迁移其余节点；确认全部切换前，保留旧入口。',
 target:'新 HTTPS 上报地址',scope:'范围',selected:'已选节点',all:'全部节点',available:'可下发',capped:'仅显示前 1000 个节点',
 test:'试迁（不切换）',apply:'确认迁移',confirm:'正式迁移会在试报通过后切换，确定继续？',sent:'已下发',nodes:'个节点',
 cancel:'取消同批待迁',cancelConfirm:'取消此批待迁任务？已收到试报回执的节点可能仍会切换。',cancelledCount:'已取消',
 queued:'等待 Agent 接收',checking:'正在验证新地址',verified:'试报成功，等待确认',tested:'试迁通过（未切换）',applied:'已确认切换',
 failed:'失败，仍用旧地址',declined:'本地禁止迁移',cancelled:'已取消',expired:'过期，未确认切换',
 input:'地址必须与当前登录面板的新 HTTPS 域名一致。',none:'没有可下发的节点。',unavailable:'暂时无法读取迁移状态。',
 old:'未检测到支持迁移的 Agent',stale:'Agent 最近未上线',ready:'可下发',already:'已在目标地址',
 proof_failed:'域名证明失败',report_failed:'新入口试报失败',wss_unavailable:'新入口 WebSocket 不可用',persist_failed:'配置写入失败',
 local_changed:'本地配置已变更',invalid_target:'目标地址无效'
}
const en={
 title:'Migrate report address',intro:'Sign in on this dashboard’s new domain. Test one node first, and keep the old endpoint until the switch is confirmed.',
 target:'New HTTPS report address',scope:'Scope',selected:'Selected nodes',all:'All nodes',available:'Eligible',capped:'Showing first 1000 nodes',
 test:'Test without switching',apply:'Migrate',confirm:'Switch eligible nodes after a successful trial report?',sent:'Queued',nodes:'nodes',
 cancel:'Cancel pending batch',cancelConfirm:'Cancel pending nodes in this batch? Nodes already confirmed may still switch.',cancelledCount:'Cancelled',
 queued:'Queued',checking:'Verifying',verified:'Trial accepted; awaiting switch',tested:'Test passed (unchanged)',applied:'Confirmed switched',
 failed:'Failed; kept old endpoint',declined:'Declined locally',cancelled:'Cancelled',expired:'Expired; unconfirmed',
 input:'Use this dashboard’s new HTTPS domain before queuing.',none:'No eligible nodes found.',unavailable:'Migration status unavailable.',
 old:'Compatible Agent not observed',stale:'Agent not observed recently',ready:'Ready',already:'Already at target',
 proof_failed:'Domain proof failed',report_failed:'Trial report failed',wss_unavailable:'WebSocket unavailable',
 persist_failed:'Configuration write failed',local_changed:'Local configuration changed',invalid_target:'Invalid target'
}
const props=defineProps({selectedIds:{type:Array,default:()=>[]},apiIndex:{type:Number,default:0},trans:{type:Object,required:true}})
const l=computed(()=>String(currentLang.value).startsWith('zh')?zh:en)
const dialog=ref(null),target=ref(''),origin=ref(''),scope=ref('selected'),nodes=ref([]),message=ref(''),busy=ref(false),loading=ref(false),capped=ref(false)
let tick,context=0
const normalized=computed(()=>{
  const raw=target.value
  try {
    const url=new URL(raw),report=url.origin+'/update'
    return url.protocol==='https:'&&[report,url.origin,url.origin+'/'].includes(raw)?report:''
  } catch { return '' }
})
const active=new Set(['queued','checking','verified'])
const eligible=computed(()=>nodes.value.filter(n=>n.allowed===1&&n.fresh&&n.endpoint!==origin.value&&!active.has(n.state)&&
  (scope.value==='all'||props.selectedIds.includes(n.id))))
const canQueue=computed(()=>!busy.value&&origin.value&&normalized.value===origin.value&&
  (scope.value==='all'||props.selectedIds.length>0)&&(eligible.value.length||capped.value))
function status(n){
  const m=l.value
  if(n.state&&m[n.state])return m[n.state]+(m[n.detail]?' · '+m[n.detail]:'')
  return n.endpoint&&n.endpoint===origin.value?m.already:n.allowed===0?m.declined:n.allowed===1?(n.fresh?m.ready:m.stale):m.old
}
const post=data=>http.postByIndex('/admin/api',data,props.apiIndex,{autoRedirect:false,timeoutMs:DEFAULT_REQUEST_TIMEOUT_MS})
function closed(){clearInterval(tick);context++; busy.value=false;loading.value=false;message.value=''}
function open(){context++;scope.value=props.selectedIds.length?'selected':'all';target.value='';origin.value='';nodes.value=[];capped.value=false
  dialog.value.showModal();void load();tick=setInterval(()=>{if(!busy.value)void load(true)},10000)}
async function load(quiet=false){
  if(loading.value)return
  const v=context;loading.value=true
  try{
    const r=await post({action:'migrationStatus'})
    if(v!==context)return
    if(r.error||!Array.isArray(r.data?.nodes))throw r
    origin.value=r.data.target;target.value ||= origin.value
    nodes.value=r.data.nodes.slice(0,1000);capped.value=Boolean(r.data.capped)
  }catch{if(v===context&&!quiet)message.value=l.value.unavailable}
  finally{if(v===context)loading.value=false}
}
async function change(data){
  const v=context;busy.value=true
  try{
    const r=await post(data)
    if(v!==context)return
    if(r.error)message.value=r.error==='migrationOpenTarget'?l.value.input:r.error==='migrationNoEligibleNodes'?l.value.none:l.value.unavailable
    else message.value=[(data.action==='migrationQueue'?l.value.sent:l.value.cancelledCount),r.data?.queued??r.data?.cancelled??0,l.value.nodes].join(' ')
    await load(true)
  }catch{if(v===context)message.value=l.value.unavailable}
  finally{if(v===context)busy.value=false}
}
function queue(dry){
  if(!canQueue.value||(!dry&&!window.confirm(l.value.confirm)))return
  void change({action:'migrationQueue',target:normalized.value,dry,...(scope.value==='all'?{all:true}:{ids:[...props.selectedIds]})})
}
function cancel(id){if(!busy.value&&window.confirm(l.value.cancelConfirm))void change({action:'migrationCancel',id})}
watch(()=>props.apiIndex,()=>dialog.value?.close())
onBeforeUnmount(closed)
</script>
<style scoped>
.migration-entry{display:flex;justify-content:flex-end;margin:14px 0 8px}
.migration-dialog{position:fixed;inset:0;margin:auto;width:min(700px,calc(100vw - 24px));max-height:calc(100dvh - 28px)}
.migration-body{display:grid;gap:.75rem}.migration-body p{margin:0;line-height:1.55}
.migration-scope{display:flex;flex-wrap:wrap;gap:1rem;border:1px solid var(--nz-border);border-radius:.55rem;padding:.55rem .9rem .75rem}
.migration-scope legend{padding:0 .25rem}.migration-scope label{display:flex;align-items:center;gap:.35rem}
.migration-muted,.migration-node>span{font-size:.825rem;color:var(--nz-muted-fg)}.migration-loading{display:grid;place-items:center;min-height:3rem}
.migration-nodes{list-style:none;margin:0;padding:0;max-height:18rem;overflow:auto;scrollbar-width:none;border:1px solid var(--nz-border);border-radius:.55rem}
.migration-nodes li{display:flex;gap:.65rem;align-items:center;justify-content:space-between;padding:.65rem .85rem}
.migration-nodes li+li{border-top:1px solid var(--nz-border)}.migration-node{display:grid;min-width:0;gap:.25rem;overflow-wrap:anywhere}
.migration-node-status{display:grid;justify-items:end;text-align:right;font-size:.825rem;gap:.3rem}
.migration-node-status [data-state=applied],.migration-node-status [data-state=tested]{color:var(--nz-success)}
.migration-node-status [data-state=failed]{color:var(--nz-danger)}
.migration-actions{justify-content:flex-end;display:flex;flex-wrap:wrap;gap:.5rem}
</style>
