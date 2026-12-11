<template>
 <section class="link-subscriptions">
  <h3>订阅用量</h3>
  <p v-if="!loaded">正在读取订阅…</p>
  <p v-else-if="!sources.length">尚未配置可信订阅源。请先在 Worker 中配置。</p>
  <form v-else-if="candidates.length" @submit.prevent="add">
   <label>订阅来源 <select v-model="id" :disabled="busy"><option disabled value="">选择来源</option><option v-for="s of candidates" :key="s">{{ s }}</option></select></label>
   <label>显示名称 <input v-model.trim="name" maxlength="60" :disabled="busy" /></label>
   <button class="btn" :disabled="busy||!id">添加订阅</button>
  </form>
  <article v-for="item of items" :key="item.id">
   <strong>{{item.name}}</strong>
   <p v-if="item.stats">已用 {{size(item.stats.used)}} / 总额 {{size(item.stats.total)}}<br/>上传 {{size(item.stats.upload)}} / 下载 {{size(item.stats.download)}}<br/>到期：{{time(item.stats.expiresAt ? item.stats.expiresAt*1000 : null)}}</p>
   <p>{{ item.failed ? '上次刷新失败。' : '' }}{{ item.refreshedAt ? '最近更新：'+time(item.refreshedAt) : '尚未取得用量' }}</p>
   <button type="button" class="btn" :disabled="busy||!enabled||!item.configured" @click="run('refresh_link_subscription',{id:item.id})">手动刷新</button>
   <button type="button" class="btn" :disabled="busy" @click="run('remove_link_subscription',{id:item.id})">移除订阅</button>
  </article>
  <p v-if="error" role="alert">{{error}}</p>
 </section>
</template>
<script setup>
import {computed,onMounted,ref} from 'vue'
import {adminApi} from '../../../utils/api'
const props=defineProps({selectedApiIndex:Number,enabled:Boolean})
const id=ref(''),name=ref(''),items=ref([]),sources=ref([]),busy=ref(false),loaded=ref(false),error=ref('')
const candidates=computed(()=>sources.value.filter(x=>!items.value.some(y=>x===y.id)))
const size=b=>{if(b==null)return '未提供';const units=['B','KiB','MiB','GiB','TiB','PiB'];let i=0;while(b>=1024&&i<units.length-1){b/=1024;i++}return b.toLocaleString('zh-CN',{maximumFractionDigits:2})+' '+units[i]}
const time=t=>t?new Date(t).toLocaleString('zh-CN'):'未提供'
async function run(action,opts={}){
 if(busy.value)return false
 busy.value=true;error.value=''
 try{
  const r=await adminApi({action,...opts},props.selectedApiIndex)
  if(r.error||!Array.isArray(r.data?.items)){error.value=r.status===502?'未取得用量，保留上次成功结果。':r.status===429?'请稍后再刷新。':'操作未完成。';return false}
  items.value=r.data.items;sources.value=r.data.sources;return true
 }catch{error.value='操作未完成。';return false}finally{busy.value=false;loaded.value=true}
}
async function add(){if(await run('set_link_subscription',{id:id.value,name:name.value||id.value}))id.value=name.value=''}
onMounted(()=>run('list_link_subscriptions'))
</script>
<style scoped>
.link-subscriptions{margin-block:1rem .5rem;padding-top:.85rem;border-top:1px solid #8885}
h3{font-size:1rem;margin:0 0 .65rem}p,form{font-size:.83rem}
form{display:flex;align-items:baseline;gap:.5rem;flex-wrap:wrap}
article{padding:.6rem;margin:.55rem 0;border:1px solid #8885;border-radius:.55rem}
article button{margin-inline-end:.4rem}
</style>
