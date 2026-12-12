<template>
  <section class="link-subscriptions">
    <h3>订阅用量</h3>
    <p v-if="!loaded" role="status" aria-label="正在读取订阅"><span class="plugin-spinner" aria-hidden="true"></span></p>
    <template v-else>
      <button class="btn" type="button" :disabled="busy" @click="startNew">＋ 添加订阅</button>
      <form v-if="draft" @submit.prevent="save">
        <label>订阅链接
          <input v-model.trim="draft.url" type="password" :placeholder="draft.id ? '留空则保留现有链接' : 'https://…'"
            maxlength="2048" autocomplete="new-password" spellcheck="false" :disabled="busy" :required="!draft.id" />
        </label>
        <label>显示名称<input v-model.trim="draft.name" placeholder="可选，默认使用域名" maxlength="60" :disabled="busy" /></label>
        <label class="proxy"><input v-model="draft.useProxy" type="checkbox" :disabled="busy" />通过 SOCKS5 查询</label>
        <label v-if="draft.useProxy">SOCKS5 地址
          <input v-model.trim="draft.proxy" type="password" :placeholder="draft.hadProxy ? '留空保留现有代理' : 'socks5://主机:端口'"
            maxlength="1024" autocomplete="new-password" spellcheck="false" :disabled="busy" :required="!draft.hadProxy" />
        </label>
        <label class="proxy"><input v-model="draft.auto" type="checkbox" :disabled="busy" />自动刷新</label>
        <label v-if="draft.auto">隔多少小时刷新
          <input v-model.number="draft.hours" type="number" min="1" max="720" step="1" :disabled="busy" required />
        </label>
        <div class="subscription-actions">
          <button class="btn" :disabled="busy" type="submit">保存</button>
          <button class="btn" :disabled="busy" type="button" @click="draft=null">取消</button>
        </div>
      </form>
    </template>
    <article v-for="item in items" :key="item.id">
      <strong>{{item.name}}</strong>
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
import {safeSubscriptionCode,subscriptionFailureText} from '../../../../shared/subscription-feedback.js'
const emit=defineEmits(['notify'])
const props=defineProps({selectedApiIndex:Number,enabled:Boolean,syncOptions:Function})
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
      return report(r.status===429?'请稍后再刷新。':r.status===400?'请核对 HTTPS 订阅链接、SOCKS5 地址或刷新间隔。':
        r.status===409?'插件或订阅配置已变化，请刷新页面重试。':'操作未完成。')
    }
    items.value=r.data.items
    props.syncOptions?.(items.value)
    return true
  }catch{return report('操作未完成。')}finally{busy.value=false;loaded.value=true}
}
function startNew(){
  draft.value={id:null,name:'',url:'',proxy:'',useProxy:false,hadProxy:false,auto:false,hours:24}
}
function edit(item){
  draft.value={id:item.id,name:item.name,url:'',proxy:'',useProxy:item.hasProxy,hadProxy:item.hasProxy,auto:item.autoHours>0,hours:item.autoHours||24}
}
async function save(){
  const f=draft.value
  if(!f)return
  const opts={name:f.name,autoHours:f.auto?f.hours:0}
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
.subscription-actions{display:flex;flex-wrap:wrap;gap:.4rem}
form .subscription-actions{grid-column:1/-1}
article{padding:.6rem;margin:.55rem 0;border:1px solid var(--nz-border);border-radius:.55rem}
</style>
