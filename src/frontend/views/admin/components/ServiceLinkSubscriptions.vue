<template>
  <section class="link-subscriptions">
    <h3>订阅卡片</h3>
    <p v-if="!loaded" role="status" aria-label="正在读取订阅"><span class="plugin-spinner" aria-hidden="true"></span></p>
    <template v-else>
      <button class="btn" type="button" :disabled="busy" @click="startNew">＋ 添加订阅卡片</button>
      <form v-if="draft" @submit.prevent="save">
        <label>订阅链接
          <input v-model.trim="draft.url" type="password" :placeholder="draft.id ? '留空则保留现有链接' : 'https://…'"
            maxlength="2048" autocomplete="new-password" spellcheck="false" :disabled="busy" :required="!draft.id" />
        </label>
        <label>显示名称<input v-model.trim="draft.name" placeholder="可选，默认使用域名" maxlength="60" :disabled="busy" /></label>
        <label>User-Agent
          <input v-model="draft.userAgent" name="subscription-user-agent" :maxlength="SUBSCRIPTION_USER_AGENT_MAX_LENGTH"
            :placeholder="SUBSCRIPTION_USER_AGENT" autocomplete="off" spellcheck="false" :disabled="busy" />
        </label>
        <label class="proxy"><input v-model="draft.useProxy" type="checkbox" :disabled="busy" />通过 SOCKS5 查询</label>
        <label v-if="draft.useProxy">SOCKS5 地址
          <input v-model.trim="draft.proxy" type="password" :placeholder="draft.hadProxy ? '留空保留现有代理' : 'socks5://主机:端口'"
            maxlength="1024" autocomplete="new-password" spellcheck="false" :disabled="busy" :required="!draft.hadProxy" />
        </label>
        <label class="proxy"><input v-model="draft.auto" type="checkbox" :disabled="busy" />自动刷新</label>
        <label v-if="draft.auto">隔多少小时刷新
          <input v-model.number="draft.hours" type="number" min="1" max="720" step="1" :disabled="busy" required />
        </label>
        <fieldset class="subscription-card-controls" :disabled="busy">
          <legend>前台订阅卡片</legend>
          <label class="proxy"><input v-model="draft.card.published" type="checkbox" />在前台服务中显示</label>
          <label>卡片名称<input v-model.trim="draft.card.name" maxlength="60" :required="draft.card.published" placeholder="用于前台显示" /></label>
          <p>不关联服务也会显示订阅用量。关联后可估算用量，并显示所选服务的速率。</p>
          <label>关联服务
            <select :disabled="nodesLoading || draft.card.estimateNodes.length >= 8" @change="addService">
              <option value="">添加公开服务（最多 8 个）</option>
              <option v-for="node in nodes.filter(n=>!draft.card.estimateNodes.includes(n.id))" :key="node.id" :value="node.id">{{ node.name }}</option>
            </select>
          </label>
          <ul v-if="draft.card.estimateNodes.length" class="selected-services">
            <li v-for="id in draft.card.estimateNodes" :key="id">
              <span>{{ nodes.find(n=>n.id===id)?.name || '服务已不可用' }}</span>
              <button type="button" class="btn btn-sm" @click="draft.card.estimateNodes=draft.card.estimateNodes.filter(n=>n!==id)">移除</button>
            </li>
          </ul>
          <template v-if="draft.card.estimateNodes.length">
            <label class="proxy"><input v-model="draft.card.allowPartialOnline" type="checkbox" />允许部分服务在线时显示速率</label>
            <label class="proxy"><input v-model="draft.card.estimateEnabled" type="checkbox" />根据关联服务估算用量</label>
            <div v-if="draft.card.estimateEnabled" class="estimate-inputs">
              <label>方向<select v-model="draft.card.estimateDirection"><option value="both">上传＋下载</option><option value="up">仅上传</option><option value="down">仅下载</option></select></label>
              <label>倍率<input v-model.number="draft.card.estimateMultiplier" type="number" min="0" max="1000" step="any" required /></label>
            </div>
          </template>
          <label class="proxy"><input v-model="draft.card.showSubscriptionDetails" type="checkbox" />前台允许查看用量明细</label>
        </fieldset>
        <div class="subscription-actions">
          <button class="btn" :disabled="busy" type="submit">保存</button>
          <button class="btn" :disabled="busy" type="button" @click="draft=null">取消</button>
        </div>
      </form>
    </template>
    <article v-for="item in items" :key="item.id">
      <strong>{{item.name}}</strong>
      <span class="subscription-card-state"> · {{ item.card?.published ? '已显示' : '未显示' }}</span>
      <p v-if="item.stats">已用 {{size(item.stats.used)}} / 总额 {{size(item.stats.total)}}<br />上传 {{size(item.stats.upload)}} / 下载 {{size(item.stats.download)}}<br />到期：{{time(item.stats.expiresAt ? item.stats.expiresAt*1000 : null)}}</p>
      <p>{{ item.hasProxy ? 'SOCKS5 刷新' : '直连刷新' }} · {{ item.autoHours ? '每 '+item.autoHours+' 小时' : '仅手动' }} · {{ item.failed ? '上次刷新失败。' : '' }}{{ item.refreshedAt ? '最近更新：'+time(item.refreshedAt) : '尚未取得用量' }}</p>
      <p v-if="item.failed && item.failureCode" class="subscription-failure">{{ subscriptionFailureText(item.failureCode) }}</p>
      <div class="subscription-actions">
        <button type="button" class="btn" :disabled="busy||!enabled" @click="run('refresh_link_subscription',{id:item.id})">手动刷新</button>
        <button type="button" class="btn" :disabled="busy" @click="edit(item)">设置</button>
        <button type="button" class="btn" :disabled="busy" @click="remove(item)">移除订阅</button>
      </div>
    </article>
    <p v-if="error" role="alert">{{error}}</p>
  </section>
</template>
<script setup>
import {onMounted,ref} from 'vue'
import {adminApi} from '../../../utils/api'
import {normalizeSubscriptionUserAgent,safeSubscriptionCode,subscriptionFailureText,SUBSCRIPTION_USER_AGENT,SUBSCRIPTION_USER_AGENT_MAX_LENGTH} from '../../../../shared/subscription-feedback.js'
const emit=defineEmits(['notify'])
const props=defineProps({selectedApiIndex:Number,enabled:Boolean,nodes:{type:Array,default:()=>[]},nodesLoading:Boolean})
const draft=ref(null),items=ref([])
const busy=ref(false),loaded=ref(false),error=ref('')
const size=b=>{if(b==null)return '未提供';const units=['B','KiB','MiB','GiB','TiB','PiB'];let i=0;while(b>=1024&&i<units.length-1){b/=1024;i++}return b.toLocaleString('zh-CN',{maximumFractionDigits:2})+' '+units[i]}
const time=t=>t?new Date(t).toLocaleString('zh-CN'):'未提供'
async function run(action,opts={}){
  if(busy.value)return false
  busy.value=true;error.value=''
  const report=message=>{
    error.value=message
    if(action!=='list_link_subscriptions')emit('notify',{type:'error',message})
    return false
  }
  try{
    const r=await adminApi({action,...opts},props.selectedApiIndex)
    if(r.error||!Array.isArray(r.data?.items)){
      if(r.status===502 && action==='refresh_link_subscription'){
        const failureCode=safeSubscriptionCode(r.code)
        const item=items.value.find(item=>item.id===opts.id)
        if(item){item.failed=true;item.failureCode=failureCode}
        return report(subscriptionFailureText(failureCode)+(item?.refreshedAt?'已保留上次成功结果。':''))
      }
      return report(r.status===429?'请稍后再刷新。':r.status===400?'请核对 HTTPS 订阅链接、SOCKS5 地址、User-Agent 或刷新间隔。':
        r.status===409?'插件或订阅配置已变化，请刷新页面重试。':'操作未完成。')
    }
    items.value=r.data.items
    return true
  }catch{return report('操作未完成。')}finally{busy.value=false;loaded.value=true}
}
const initialCard=(published=false)=>({published,name:'',estimateNodes:[],estimateEnabled:false,estimateDirection:'both',
  estimateMultiplier:1,allowPartialOnline:false,showSubscriptionDetails:false})
function addService(event){
  const id=event.target.value,f=draft.value?.card
  if(f&&f.estimateNodes.length<8&&props.nodes.some(n=>n.id===id)&&!f.estimateNodes.includes(id))f.estimateNodes.push(id)
  event.target.value=''
}
function startNew(){
  draft.value={id:null,name:'',url:'',userAgent:SUBSCRIPTION_USER_AGENT,proxy:'',useProxy:false,hadProxy:false,auto:false,hours:24,card:initialCard(true)}
}
function edit(item){
  draft.value={id:item.id,name:item.name,url:'',userAgent:item.userAgent??SUBSCRIPTION_USER_AGENT,proxy:'',useProxy:item.hasProxy,hadProxy:item.hasProxy,auto:item.autoHours>0,hours:item.autoHours||24,card:{...initialCard(),...item.card,estimateNodes:[...(item.card?.estimateNodes||[])]}}
}
async function save(){
  const f=draft.value
  if(!f)return
  if(!Number.isFinite(f.card.estimateMultiplier)||f.card.estimateMultiplier<=0||f.card.estimateMultiplier>1000){
    error.value='估算倍率须大于 0 且不超过 1000。'
    emit('notify',{type:'error',message:error.value})
    return
  }
  if(normalizeSubscriptionUserAgent(f.userAgent)===null){
    error.value='User-Agent 须为不超过 256 个可打印 ASCII 字符。'
    emit('notify',{type:'error',message:error.value})
    return
  }
  const opts={name:f.name,userAgent:f.userAgent,autoHours:f.auto?f.hours:0,card:f.card}
  if(f.id)opts.id=f.id
  if(f.url)opts.url=f.url
  if(!f.useProxy&&f.hadProxy)opts.proxy=null
  else if(f.useProxy&&f.proxy)opts.proxy=f.proxy
  if(await run('set_link_subscription',opts))draft.value=null
}
async function remove(item){
  if(await run('remove_link_subscription',{id:item.id}) && draft.value?.id===item.id)draft.value=null
}
onMounted(()=>run('list_link_subscriptions'))
</script>
<style scoped>
.link-subscriptions{margin-block:1rem .5rem;padding-top:.85rem;border-top:1px solid var(--nz-border)}
h3{font-size:1rem;margin:0 0 .65rem}p,form{font-size:.83rem}
form{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));gap:.65rem;margin-block:.65rem}
form label{display:grid;gap:.25rem;min-width:0}
form input:not([type=checkbox]),form select{min-width:0;min-height:34px;width:100%;padding:.35rem .65rem;border:1px solid var(--nz-border);border-radius:6px;background:var(--nz-card);color:var(--nz-fg)}
form .proxy{display:flex;align-items:center;gap:.4rem;grid-column:1/-1}
.subscription-card-controls{grid-column:1/-1;min-width:0;border:1px solid var(--nz-border);border-radius:8px;padding:.65rem;display:grid;gap:.55rem}
.subscription-card-controls p{margin:.15rem 0}
.selected-services{list-style:none;padding:0;margin:0;display:grid;gap:.35rem}
.selected-services li{display:flex;align-items:center;justify-content:space-between}
.estimate-inputs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.55rem}
.subscription-card-state{font-size:.8rem;color:var(--nz-muted-fg)}
.subscription-actions{display:flex;flex-wrap:wrap;gap:.4rem}
form .subscription-actions{grid-column:1/-1}
article{padding:.6rem;margin:.55rem 0;border:1px solid var(--nz-border);border-radius:.55rem}
</style>
