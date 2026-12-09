<template>
  <div>
    <div v-if="channel.type === 'builtin'" class="form-row notification-credentials-row">
      <div class="form-group flex-1">
        <label class="form-label">{{ trans.telegramToken }}</label>
        <div class="password-input-wrapper">
          <input type="text" name="tg_bot_token" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model="channel.tg_bot_token" :class="['form-input', { 'secret-input-masked': !passwordVisible.tgBotToken }]" placeholder="Bot Token or Webhook URL">
          <PasswordToggleButton class="password-toggle" :visible="passwordVisible.tgBotToken" :label="trans.telegramToken" @toggle="toggleVisible('tgBotToken')" />
        </div>
      </div>

      <div class="form-group flex-1">
        <label class="form-label">{{ trans.chatId }}</label>
        <div class="password-input-wrapper">
          <input type="text" name="tg_chat_id" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model="channel.tg_chat_id" :class="['form-input', { 'secret-input-masked': !passwordVisible.tgChatId }]" placeholder="Optional Chat ID">
          <PasswordToggleButton class="password-toggle" :visible="passwordVisible.tgChatId" :label="trans.chatId" @toggle="toggleVisible('tgChatId')" />
        </div>
      </div>
    </div>

    <div v-else-if="channel.type === 'smtp'" class="resource-alert-rule">
      <div class="resource-alert-rule-title">
        <span>{{ trans.smtpNotification || 'SMTP Email' }}</span>
        <HelpTooltip :text="trans.smtpTip || 'Sends plain-text email via cloudflare:sockets (25 port is blocked by Cloudflare Workers). QQ / 163 require an SMTP authorization code, not the login password.'" />
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.smtpHost || 'SMTP Host' }}</label>
          <input type="text" name="smtp_host" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model.trim="smtpConfig.host" @blur="validateSmtpField('host')" class="form-input" placeholder="smtp.example.com">
          <p v-if="smtpErrors.host" class="text-danger text-sm">{{ smtpErrors.host }}</p>
        </div>

        <div class="form-group flex-1">
          <label class="form-label">
            {{ trans.smtpPort || 'Port' }}
            <HelpTooltip :text="trans.smtpPortTip || 'Cloudflare Workers blocks port 25. Use 465 (implicit TLS) or 587 (STARTTLS).'" />
          </label>
          <input type="number" name="smtp_port" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model.trim="smtpConfig.port" @blur="validateSmtpField('port')" class="form-input" list="smtp-port-presets" placeholder="465">
          <datalist id="smtp-port-presets">
            <option v-for="port in smtpPortPresets" :key="port" :value="port"></option>
          </datalist>
          <p v-if="smtpErrors.port" class="text-danger text-sm">{{ smtpErrors.port }}</p>
        </div>

        <div class="form-group flex-1">
          <label class="form-label">{{ trans.smtpSecure || 'Encryption' }}</label>
          <select v-model="smtpConfig.secure" @change="validateSmtpField('port')" class="form-select">
            <option value="auto">{{ trans.smtpSecureAuto || 'Auto (by port)' }}</option>
            <option value="tls">{{ trans.smtpSecureTls || 'Implicit TLS (465)' }}</option>
            <option value="starttls">STARTTLS (587)</option>
          </select>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.smtpUser || 'Username' }}</label>
          <input type="text" name="smtp_user" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model.trim="smtpConfig.username" @blur="validateSmtpField('username')" class="form-input" placeholder="you@example.com">
          <p v-if="smtpErrors.username" class="text-danger text-sm">{{ smtpErrors.username }}</p>
        </div>

        <div class="form-group flex-1">
          <label class="form-label">{{ trans.smtpPassword || 'Password' }}</label>
          <div class="password-input-wrapper">
            <input type="text" name="smtp_password" autocomplete="new-password" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model="smtpConfig.password" @blur="validateSmtpField('password')" :class="['form-input', { 'secret-input-masked': !passwordVisible.smtpPassword }]" placeholder="SMTP password / app password">
            <PasswordToggleButton class="password-toggle" :visible="passwordVisible.smtpPassword" :label="trans.smtpPassword || trans.password" @toggle="toggleVisible('smtpPassword')" />
          </div>
          <p v-if="smtpErrors.password" class="text-danger text-sm">{{ smtpErrors.password }}</p>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.smtpFrom || 'From' }}</label>
          <input type="text" name="smtp_from" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model.trim="smtpConfig.from" @blur="validateSmtpField('from')" class="form-input" placeholder="optional, defaults to username">
          <p v-if="smtpErrors.from" class="text-danger text-sm">{{ smtpErrors.from }}</p>
        </div>

        <div class="form-group flex-1">
          <label class="form-label">{{ trans.smtpTo || 'Recipients' }}</label>
          <input type="text" name="smtp_to" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" v-model.trim="smtpConfig.to" @blur="validateSmtpField('to')" class="form-input" placeholder="a@example.com,b@example.com">
          <p v-if="smtpErrors.to" class="text-danger text-sm">{{ smtpErrors.to }}</p>
        </div>
      </div>
    </div>

    <div v-else class="resource-alert-rule">
      <div class="resource-alert-rule-title">
        <span>{{ trans.customWebhook || 'Custom Webhook' }}</span>
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.webhookUrl || 'Webhook URL' }}</label>
          <div class="password-input-wrapper">
            <input
              type="text"
              name="notification_webhook_url"
              autocomplete="off"
              data-lpignore="true"
              data-1p-ignore="true"
              data-bwignore="true"
              data-form-type="other"
              v-model="channel.notification_webhook_url"
              :class="['form-input', { 'secret-input-masked': !passwordVisible.notificationWebhookUrl }]"
              placeholder="https://example.com/webhook"
            >
            <PasswordToggleButton class="password-toggle" :visible="passwordVisible.notificationWebhookUrl" :label="trans.webhookUrl" @toggle="toggleVisible('notificationWebhookUrl')" />
          </div>
        </div>

        <div class="form-group flex-1">
          <label class="form-label">{{ trans.webhookMethod || 'Method' }}</label>
          <select v-model="channel.notification_webhook_method" class="form-select">
            <option value="POST">POST</option>
            <option value="GET">GET</option>
          </select>
        </div>

        <div v-if="channel.notification_webhook_method !== 'GET'" class="form-group flex-1">
          <label class="form-label">{{ trans.webhookFormat || 'Body Format' }}</label>
          <select v-model="channel.notification_webhook_format" class="form-select">
            <option value="json">JSON</option>
            <option value="form">x-www-form-urlencoded</option>
            <option value="text">Text</option>
          </select>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group flex-1">
          <label class="form-label">{{ trans.webhookHeaders || 'Headers' }}</label>
          <textarea
            v-model="channel.notification_webhook_headers"
            class="form-textarea"
            rows="4"
            placeholder='{"Authorization":"Bearer your-token"}'
          ></textarea>
        </div>

        <div class="form-group flex-1">
          <label class="form-label">
            {{ channel.notification_webhook_method === 'GET' ? (trans.webhookParams || 'Query Params') : (trans.webhookBody || 'Body') }}
          </label>
          <textarea
            v-model="channel.notification_webhook_body"
            class="form-textarea"
            rows="6"
            placeholder='{"title":"{{emoji}} {{event}}","content":"{{notification}}"}'
          ></textarea>
        </div>
      </div>
    </div>

  </div>
</template>

<script setup>
import { reactive, watch } from 'vue'
import HelpTooltip from '../../../components/HelpTooltip.vue'
import PasswordToggleButton from './PasswordToggleButton.vue'

const props = defineProps({
  trans: { type: Object, required: true },
  channel: { type: Object, required: true }
})
const SMTP_PORT_PRESETS = ['465', '587']
const smtpPortPresets = SMTP_PORT_PRESETS
const defaultSmtpConfig = () => ({
  host: '',
  port: '465',
  username: '',
  password: '',
  from: '',
  to: '',
  secure: 'auto'
})
const smtpConfig = reactive(defaultSmtpConfig())
const smtpErrors = reactive({ host: '', username: '', password: '', port: '', from: '', to: '' })
const SMTP_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const isSmtpToken = token => String(token || '').trim().toLowerCase().indexOf('smtp:') === 0

const safeDecode = value => {
  try {
    return decodeURIComponent(value)
  } catch (_) {
    return value
  }
}

const buildSmtpToken = cfg => {
  const host = String(cfg.host || '').trim()
  if (!host) return ''
  const userinfo = `${encodeURIComponent(cfg.username || '')}:${encodeURIComponent(cfg.password || '')}`
  const params = new URLSearchParams()
  if (String(cfg.from || '').trim()) params.set('from', String(cfg.from).trim())
  if (String(cfg.to || '').trim()) params.set('to', String(cfg.to).trim())
  if (cfg.secure && cfg.secure !== 'auto') params.set('secure', cfg.secure)
  const query = params.toString()
  const port = String(cfg.port || '').trim()
  return `smtp://${userinfo}@${host}${port ? `:${port}` : ''}${query ? `?${query}` : ''}`
}

const parseSmtpToken = token => {
  try {
    const url = new URL(String(token).trim())
    return {
      host: url.hostname || '',
      port: url.port || (url.searchParams.get('secure') === 'tls' ? '465' : '587'),
      username: safeDecode(url.username || ''),
      password: safeDecode(url.password || ''),
      from: url.searchParams.get('from') || '',
      to: url.searchParams.get('to') || '',
      secure: url.searchParams.get('secure') || 'auto'
    }
  } catch (_) {
    return defaultSmtpConfig()
  }
}

const smtpRequiredMessage = () => props.trans.smtpFieldRequired || 'This field is required'

const validateSmtpField = (field) => {
  if (field === 'host' || field === 'username' || field === 'password') {
    const valid = Boolean(String(smtpConfig[field] || '').trim())
    smtpErrors[field] = valid ? '' : smtpRequiredMessage()
    return valid
  }
  if (field === 'port') {
    const port = Number(String(smtpConfig.port || '').trim())
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || port === 25) {
      smtpErrors.port = props.trans.smtpPortInvalid || 'Invalid port (1-65535, port 25 is blocked by Cloudflare Workers)'
      return false
    }
    // auto 模式下仅 465/587 可保证加密连接，其他端口必须显式选择加密方式，避免凭据明文传输
    if (smtpConfig.secure === 'auto' && port !== 465 && port !== 587) {
      smtpErrors.port = props.trans.smtpSecureRequired || 'Ports other than 465/587 require an explicit encryption method'
      return false
    }
    smtpErrors.port = ''
    return true
  }
  if (field === 'from') {
    const value = String(smtpConfig.from || '').trim()
    // 发件人可留空（默认使用用户名），填写时必须是合法邮箱地址
    if (!value) {
      smtpErrors.from = ''
      return true
    }
    if (!SMTP_EMAIL_PATTERN.test(value)) {
      smtpErrors.from = props.trans.smtpInvalidEmail || 'Enter a valid email address, e.g. user@example.com'
      return false
    }
    smtpErrors.from = ''
    return true
  }
  if (field === 'to') {
    const list = String(smtpConfig.to || '')
      .split(',')
      .map(address => address.trim())
      .filter(Boolean)
    if (list.length === 0) {
      smtpErrors.to = props.trans.smtpToRequired || 'At least one recipient email is required'
      return false
    }
    if (list.some(address => !SMTP_EMAIL_PATTERN.test(address))) {
      smtpErrors.to = props.trans.smtpInvalidEmail || 'Enter a valid email address, e.g. user@example.com'
      return false
    }
    smtpErrors.to = ''
    return true
  }
  return true
}


const passwordVisible = reactive({})
const toggleVisible = key => { passwordVisible[key] = !passwordVisible[key] }
if (props.channel.type === 'smtp' && props.channel.tg_bot_token) {
  Object.assign(smtpConfig, parseSmtpToken(props.channel.tg_bot_token))
}
watch(smtpConfig, () => {
  if (props.channel.type === 'smtp') props.channel.tg_bot_token = buildSmtpToken(smtpConfig)
}, { deep: true, flush: 'sync' })
const validate = () => props.channel.type !== 'smtp' ||
  ['host', 'username', 'password', 'port', 'from', 'to'].map(validateSmtpField).every(Boolean)
defineExpose({ validate })
</script>

<style scoped>
/* Keep the two controls aligned even when one label wraps. */
.notification-credentials-row > .form-group > .password-input-wrapper {
  margin-top: auto;
}
</style>
