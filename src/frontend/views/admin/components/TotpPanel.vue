<template>
  <section class="settings-section totp-panel" aria-labelledby="totp-title">
    <div class="totp-head"><h2 id="totp-title" class="section-title">TOTP</h2>
      <span v-if="known" class="totp-badge">{{ enabled ? trans.enabled : trans.disabled }}</span>
    </div>
    <p v-if="mode !== 'totp_delete'" class="totp-hint">{{ trans.totpIntro }}</p>
    <p v-if="message" role="alert" class="totp-error">{{ message }}</p>
    <div v-if="!known"><span v-if="busy" class="totp-spinner" aria-label="Loading" role="status"></span>
      <button v-else type="button" class="btn" @click="load">↻</button>
    </div>
    <template v-else-if="codes.length">
      <p role="status">{{ trans.totpSavedCodes }}</p>
      <ul class="totp-codes"><li v-for="code in codes" :key="code"><code>{{ code }}</code></li></ul>
      <div class="totp-buttons totp-code-actions">
        <button class="btn btn-sm" type="button" @click="copyCodes">{{ codesCopied ? trans.copied : trans.copy }}</button>
        <button class="btn btn-sm" type="button" @click="downloadCodes">{{ trans.save }}</button>
        <button class="btn btn-primary btn-sm totp-code-done" type="button" @click="dismiss">{{ trans.totpDone }}</button>
      </div>
    </template>
    <form v-else-if="pending" class="totp-form" @submit.prevent="submit('totp_confirm')">
      <p class="totp-hint">{{ trans.totpScan }}</p>
      <svg v-if="qr" :viewBox="'0 0 '+qr.size+' '+qr.size" class="totp-qr" role="img" aria-label="TOTP QR" shape-rendering="crispEdges">
        <rect width="100%" height="100%" fill="white"/><path :d="qr.path" fill="black"/>
      </svg>
      <code class="totp-seed">{{ pending.secret }}</code>
      <label for="totp-new">{{ trans.totpNewCode }}</label>
      <input id="totp-new" v-model.trim="factor" class="form-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>
      <div class="totp-buttons"><button class="btn btn-primary" :disabled="busy" type="submit">{{ trans.totpConfirm }}</button>
        <button class="btn" :disabled="busy" type="button" @click="dismiss">{{ trans.cancel }}</button></div>
    </form>
    <form v-else-if="mode" class="totp-form" @submit.prevent="submit(mode)">
      <p v-if="mode==='totp_reset'" class="totp-hint">{{ trans.totpResetHint }}</p>
      <label for="totp-password">{{ trans.passkeyPassword }}</label>
      <input id="totp-password" v-model="password" type="password" class="form-input" autocomplete="current-password" required>
      <template v-if="enabled"><label for="totp-current">{{ trans.totpCode }}</label>
        <input id="totp-current" v-model.trim="factor" class="form-input" autocomplete="one-time-code" maxlength="24" required></template>
      <div class="totp-buttons"><button class="btn btn-primary" :disabled="busy" type="submit">{{ mode==='totp_delete' ? trans.totpDelete : trans.totpConfirm }}</button>
        <button class="btn" :disabled="busy" type="button" @click="dismiss">{{ trans.cancel }}</button></div>
    </form>
    <template v-else>
      <p v-if="enabled" class="totp-hint">{{ trans.totpRemaining }} {{ remaining }}</p>
      <div class="totp-buttons"><button type="button" class="btn btn-primary" @click="mode=enabled?'totp_reset':'totp_setup'">{{ enabled?trans.totpReset:trans.totpSetup }}</button>
        <button v-if="enabled" class="btn" type="button" @click="mode='totp_delete'">{{ trans.totpDelete }}</button></div>
    </template>
  </section>
</template>
<script setup>
import { computed, onScopeDispose, ref, watch } from 'vue'
import qrcode from 'qrcode-generator'
import { http, DEFAULT_REQUEST_TIMEOUT_MS } from '../../../utils/http.js'
const props=defineProps({trans:{type:Object,required:true},apiIndex:{type:Number,default:0}})
const enabled=ref(false), known=ref(false), busy=ref(false), remaining=ref(0), mode=ref(''), password=ref(''), factor=ref(''), pending=ref(null), codes=ref([]), message=ref('')
const codesCopied = ref(false)
const codesText = () => codes.value.length ? codes.value.join('\n') + '\n' : ''

async function copyCodes() {
  const text = codesText()
  if (!text) return
  const v = version
  let copied = false
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      copied = true
    } catch (_) {}
  }
  if (v !== version || !codes.value.length) return
  if (!copied) {
    const previousFocus = document.activeElement
    const input = document.createElement('textarea')
    input.value = text
    input.readOnly = true
    input.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
    try {
      document.body.append(input)
      input.select()
      copied = document.execCommand('copy')
    } catch (_) {
      copied = false
    } finally {
      input.remove()
      previousFocus?.focus?.({ preventScroll: true })
    }
  }
  codesCopied.value = copied
  message.value = copied ? '' : props.trans.operationFailed
}

function downloadCodes() {
  const text = codesText()
  if (!text) return
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'Fable-Dog-Monitor-TOTP-Recovery-Codes.txt'
  try {
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

let version=0
const qr=computed(()=>{
  if (!pending.value) return null
  const q=qrcode(0,'M'); q.addData(pending.value.uri); q.make()
  let path=''
  for(let y=0;y<q.getModuleCount();y++) for(let x=0;x<q.getModuleCount();x++) if(q.isDark(y,x)) path+='M'+(x+4)+' '+(y+4)+'h1v1h-1z'
  return {path,size:q.getModuleCount()+8}
})
function dismiss(){mode.value=''; password.value=''; factor.value=''; pending.value=null; codes.value=[]; codesCopied.value=false; message.value=''}
function invalidate(){version++; dismiss(); known.value=false; enabled.value=false; busy.value=false}
onScopeDispose(invalidate)
function describe(err) {
  if(err?.status===429) return props.trans.passkeyRateLimited
  const key=err?.error
  return ['totpExpired','totpInvalid','totpUnavailable','totpReauthFailed','totpStateChanged','totpSetAdminPassword'].includes(key) ? props.trans[key] : props.trans.totpUnavailable
}
async function call(action,data={}) {
  return http.postByIndex('/admin/api',{action,...data},props.apiIndex,{autoRedirect:false,timeoutMs:DEFAULT_REQUEST_TIMEOUT_MS})
}
async function load(){
  const v=++version; busy.value=true; message.value=''
  try {const r=await call('totp_status'); if(v!==version)return
    if (r.error || typeof r.data?.enabled!=='boolean') throw r
    known.value=true; enabled.value=r.data.enabled; remaining.value=r.data.recoveryRemaining
  }catch(e){if(v===version)message.value=describe(e)}
  finally {if(v===version)busy.value=false}
}
watch(()=>props.apiIndex,()=>{invalidate();load()},{immediate:true,flush:'sync'})
async function submit(action){
  if(busy.value)return
  const v=version; busy.value=true; message.value=''
  try {const r=await call(action,{password:password.value,code:factor.value}); if(v!==version)return
    if(r.error || !r.data) throw r
    dismiss()
    if(action==='totp_confirm'){enabled.value=true;codes.value=r.data.recoveryCodes;remaining.value=codes.value.length}
    else if(action==='totp_delete'){enabled.value=false;remaining.value=0}
    else {pending.value=r.data}
  }catch(e){if(v===version){factor.value=''; if(e?.status===410||e?.status===409)dismiss(); message.value=describe(e)}}
  finally{if(v===version)busy.value=false}
}
</script>
<style scoped>
.totp-panel{align-self:start;min-width:0}
.totp-head,.totp-buttons{display:flex;align-items:center;gap:.65rem;flex-wrap:wrap}
.totp-badge{font-size:.75rem;border:1px solid var(--border-color,#8886);border-radius:1rem;padding:.18rem .6rem}
.totp-hint,.totp-error,.totp-form p{line-height:1.6;font-size:.875rem}.totp-hint{opacity:.76}
.totp-error{color:var(--danger-color,#d34c4c)}.totp-form{display:grid;gap:.6rem;max-width:29rem}
.totp-form .form-input{width:100%}.totp-buttons{margin-top:.6rem}
.totp-qr{width:min(210px,100%);height:auto;border-radius:6px}.totp-seed{overflow-wrap:anywhere;user-select:all}
.totp-codes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 11.5rem), 1fr));
  gap: .6rem .8rem;
  list-style: none;
  margin: .7rem 0 0;
  padding: .8rem 1rem;
  border: 1px solid var(--nz-border);
  border-radius: .6rem;
  background: var(--nz-muted);
  user-select: text;
}
.totp-codes code { overflow-wrap: anywhere; }
.totp-code-actions { margin-top: .8rem; }
.totp-code-done { margin-inline-start: auto; }
.totp-spinner{display:inline-block;width:1.1rem;height:1.1rem;border:2px solid #8885;border-top-color:currentColor;border-radius:50%;animation:totp-spin .8s linear infinite}
@keyframes totp-spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.totp-spinner{animation:none}}
</style>
