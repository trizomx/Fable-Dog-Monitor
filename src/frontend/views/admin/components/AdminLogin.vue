<template>
  <div class="nz-login-page">
    <header class="nz-login-header">
      <a class="nz-login-brand" href="/" aria-label="Fable Dog Monitor">
        <span class="nz-login-logo">
          <img :src="brandIcon" alt="" @error="$emit('brand-icon-error', $event)" width="22" height="22" />
        </span>
        <span class="nz-login-brand-name">Fable Dog Monitor</span>
        <span class="nz-login-brand-divider" aria-hidden="true"></span>
        <span class="nz-login-brand-sub">{{ trans.adminPanel }}</span>
      </a>
      <a class="nz-login-home" href="/">
        <span>{{ trans.backToHome }}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M7 17 17 7" />
          <path d="M7 7h10v10" />
        </svg>
      </a>
    </header>

    <main class="nz-login-main">
      <section class="nz-login-card" aria-labelledby="nz-login-title">
        <div class="nz-login-heading">
          <span class="nz-login-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
              <rect width="18" height="11" x="3" y="11" rx="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </span>
          <h1 id="nz-login-title">{{ totpStep ? trans.totpVerification : trans.login }}</h1>
        </div>

        <form class="nz-login-form" novalidate @submit.prevent="handleSubmit">
          <div v-if="isMultipleMode" class="nz-field">
            <label class="nz-label" for="nz-api-endpoint">{{ trans.apiEndpoint }}</label>
            <div class="nz-select-wrap">
              <select
                id="nz-api-endpoint"
                class="nz-input nz-select"
                :value="selectedApiIndex"
                :disabled="loginLoading"
                @change="$emit('api-index-change', Number($event.target.value))"
              >
                <option v-for="(base, index) in apiBases" :key="index" :value="index">
                  [{{ index }}] {{ base }}
                </option>
              </select>
              <svg class="nz-select-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </div>
          </div>

          <div v-if="!totpStep" class="nz-field">
            <label class="nz-label" for="nz-username">{{ trans.username }}</label>
            <input
              id="nz-username"
              v-model="loginForm.username"
              class="nz-input"
              type="text"
              name="username"
              autocomplete="username"
              placeholder="admin"
              required
              :aria-invalid="submitted && !loginForm.username.trim()"
            />
          </div>

          <div v-if="!totpStep" class="nz-field">
            <label class="nz-label" for="nz-password">{{ trans.password }}</label>
            <div class="nz-password-wrap">
              <input
                id="nz-password"
                v-model="loginForm.password"
                class="nz-input nz-input-password"
                :type="passwordVisible.login ? 'text' : 'password'"
                name="password"
                autocomplete="current-password"
                placeholder="••••••••"
                required
                :aria-invalid="submitted && !loginForm.password"
              />
              <PasswordToggleButton
                class="nz-password-toggle"
                :visible="passwordVisible.login"
                :label="trans.password"
                @toggle="$emit('toggle-password', 'login')"
              />
            </div>
          </div>

          <div v-if="totpStep" class="nz-field">
            <label class="nz-label" for="nz-totp-code">{{ trans.totpCode }}</label>
            <input id="nz-totp-code" v-model.trim="loginForm.code" class="nz-input" type="text" name="code" maxlength="24" autocomplete="one-time-code" required>
          </div>
          <div
            v-if="!totpStep && turnstileSiteKey && (turnstileLoginEnabled || (turnstileEnabled && !turnstileVerified))"
            class="nz-field"
          >
            <div id="admin-turnstile-container" class="nz-turnstile"></div>
          </div>

          <div v-if="loginError" id="login-error" class="nz-alert" role="alert">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 8v5" />
              <path d="M12 16h.01" />
            </svg>
            <span>{{ loginError }}</span>
          </div>

          <div class="nz-login-actions">
            <button type="submit" class="nz-button nz-button-primary" :disabled="loginLoading">
              <span v-if="loginLoading" class="nz-spinner" aria-hidden="true"></span>
              <span>{{ trans.login }}</span>
            </button>

            <button v-if="totpStep" type="button" class="nz-button nz-button-outline" :disabled="loginLoading" @click="$emit('cancel-totp')">{{ trans.totpUsePassword }}</button>
            <button
              v-else
              type="button"
              class="nz-button nz-button-outline"
              :aria-busy="!!passkeyStatus"
              :disabled="loginLoading || !passkeyAvailable"
              @click="$emit('passkey-login')"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="7.5" cy="15.5" r="3.5" />
                <path d="m21 2-9.6 9.6" />
                <path d="m15.5 7.5 3 3" />
                <path d="m18.5 4.5 3 3" />
              </svg>
              <span>
                {{ passkeyStatus === 'preparing' ? trans.passkeyPreparing : passkeyStatus ? trans.passkeyVerifying : trans.passkeyLogin }}
              </span>
            </button>
          </div>

          <p v-if="passkeyStatus === 'browser'" class="nz-login-hint" role="status" aria-live="polite">
            {{ trans.passkeyBrowserPrompt }}
          </p>
        </form>

      </section>
    </main>

    <Footer class="nz-login-footer" />
  </div>
</template>

<script setup>
import { ref } from 'vue'
import Footer from '../../../components/Footer.vue'
import PasswordToggleButton from './PasswordToggleButton.vue'

const props = defineProps({
  trans: { type: Object, required: true },
  brandIcon: { type: String, required: true },
  isMultipleMode: { type: Boolean, default: false },
  apiBases: { type: Array, default: () => [] },
  selectedApiIndex: { type: Number, default: 0 },
  loginForm: { type: Object, required: true },
  passwordVisible: { type: Object, required: true },
  loginError: { type: String, default: '' },
  loginLoading: { type: Boolean, default: false },
  totpStep: { type: Boolean, default: false },
  passkeyAvailable: { type: Boolean, default: false },
  passkeyStatus: { type: String, default: '' },
  turnstileSiteKey: { type: String, default: '' },
  turnstileLoginEnabled: { type: Boolean, default: false },
  turnstileEnabled: { type: Boolean, default: false },
  turnstileVerified: { type: Boolean, default: false }
})

const emit = defineEmits(['cancel-totp', 'login', 'passkey-login', 'toggle-password', 'api-index-change', 'brand-icon-error'])
const submitted = ref(false)
const handleSubmit = (event) => {
  submitted.value = true
  if (props.totpStep) {
    if (!props.loginForm.code) event.currentTarget.elements.namedItem('code')?.focus()
    else emit('login')
    return
  }
  const { username, password } = props.loginForm
  if (!username.trim() || !password) {
    event.currentTarget.elements.namedItem(!username.trim() ? 'username' : 'password')?.focus()
    return
  }
  submitted.value = false
  emit('login')
}
</script>

<style scoped>
.nz-login-page {
  --nz-bg: #0a0a0a;
  --nz-fg: #fafafa;
  --nz-muted: #a3a3a3;
  --nz-border: #262626;
  --nz-input: #0a0a0a;
  --nz-hover: #171717;
  --nz-primary: #fafafa;
  --nz-primary-fg: #171717;
  --nz-ring: rgba(250, 250, 250, 0.14);
  --nz-card-shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 16px 40px -24px rgba(0, 0, 0, 0.8);
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  overflow: auto;
  background: var(--nz-bg);
  color: var(--nz-fg);
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

/* 这个后台默认是暗色（body 无 class），只有浅色模式才加 body.light。 */
:global(body.light .nz-login-page) {
  --nz-bg: #ffffff;
  --nz-fg: #0a0a0a;
  --nz-muted: #737373;
  --nz-border: #e5e5e5;
  --nz-input: #ffffff;
  --nz-hover: #f5f5f5;
  --nz-primary: #171717;
  --nz-primary-fg: #fafafa;
  --nz-ring: rgba(10, 10, 10, 0.1);
  --nz-card-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 16px 40px -24px rgba(0, 0, 0, 0.18);
  background:
    radial-gradient(ellipse 90% 55% at 50% -10%, rgba(10, 10, 10, 0.045), transparent 65%),
    var(--nz-bg);
}

.nz-login-header {
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: 20px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.nz-login-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  color: inherit;
  text-decoration: none;
}

.nz-login-logo {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border: 1px solid var(--nz-border);
  border-radius: 9px;
  background: var(--nz-input);
}

.nz-login-logo img {
  display: block;
  width: 22px;
  height: 22px;
  object-fit: contain;
}

.nz-login-brand-name {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.nz-login-brand-divider {
  width: 1px;
  height: 16px;
  background: var(--nz-border);
}

.nz-login-brand-sub {
  font-size: 12px;
  color: var(--nz-muted);
  white-space: nowrap;
}

.nz-login-home {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  color: var(--nz-muted);
  font-size: 13px;
  text-decoration: none;
  transition: color 0.15s ease;
}

.nz-login-home:hover {
  color: var(--nz-fg);
}

.nz-login-home svg {
  width: 14px;
  height: 14px;
}

.nz-login-main {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: 24px 16px 40px;
}

.nz-login-card {
  width: 100%;
  max-width: 400px;
  padding: 32px;
  border: 1px solid var(--nz-border);
  border-radius: 14px;
  background: var(--nz-bg);
  box-shadow: var(--nz-card-shadow);
}

.nz-login-heading {
  margin-bottom: 26px;
}

.nz-login-mark {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  margin-bottom: 16px;
  border: 1px solid var(--nz-border);
  border-radius: 11px;
  background: var(--nz-hover);
  color: var(--nz-fg);
}

.nz-login-mark svg {
  width: 19px;
  height: 19px;
}

.nz-login-heading h1 {
  margin: 0;
  font-size: 22px;
  line-height: 1.25;
  font-weight: 600;
  letter-spacing: -0.025em;
}

.nz-login-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.nz-field {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.nz-label {
  font-size: 13px;
  line-height: 1;
  font-weight: 500;
  color: var(--nz-fg);
}

.nz-input {
  width: 100%;
  height: 40px;
  padding: 0 12px;
  border: 1px solid var(--nz-border);
  border-radius: 8px;
  background: var(--nz-input);
  color: var(--nz-fg);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.4;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.nz-input::placeholder {
  color: var(--nz-muted);
  opacity: 0.8;
}

.nz-input:hover {
  border-color: color-mix(in srgb, var(--nz-fg) 22%, var(--nz-border));
}

.nz-input:focus {
  border-color: var(--nz-fg);
  box-shadow: 0 0 0 3px var(--nz-ring);
}

.nz-input[aria-invalid="true"] {
  border-color: #dc2626;
  box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.14);
}

.nz-input:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.nz-input-password {
  padding-right: 44px;
}

.nz-password-wrap {
  position: relative;
}

.nz-password-toggle {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--nz-muted);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.nz-password-toggle:hover {
  background: var(--nz-hover);
  color: var(--nz-fg);
}

.nz-password-toggle :deep(svg) {
  width: 17px;
  height: 17px;
}

.nz-select-wrap {
  position: relative;
}

.nz-select {
  appearance: none;
  padding-right: 34px;
  cursor: pointer;
}

.nz-select-icon {
  position: absolute;
  top: 50%;
  right: 11px;
  width: 16px;
  height: 16px;
  transform: translateY(-50%);
  color: var(--nz-muted);
  pointer-events: none;
}

.nz-turnstile {
  min-height: 65px;
}

.nz-alert {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid rgba(248, 113, 113, 0.3);
  border-radius: 8px;
  background: rgba(127, 29, 29, 0.22);
  color: #fca5a5;
  font-size: 12.5px;
  line-height: 1.45;
}

:global(body.light .nz-alert) {
  border-color: #fecaca;
  background: #fef2f2;
  color: #b91c1c;
}

.nz-alert svg {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  margin-top: 1px;
}

.nz-login-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 2px;
}

.nz-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 40px;
  padding: 0 16px;
  border: 1px solid transparent;
  border-radius: 8px;
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;
}

.nz-button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.nz-button-primary {
  border-color: var(--nz-primary);
  background: var(--nz-primary);
  color: var(--nz-primary-fg);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16);
}

.nz-button-primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--nz-primary) 88%, var(--nz-bg));
  border-color: color-mix(in srgb, var(--nz-primary) 88%, var(--nz-bg));
}

.nz-button-outline {
  border-color: var(--nz-border);
  background: transparent;
  color: var(--nz-fg);
}

.nz-button-outline:hover:not(:disabled) {
  background: var(--nz-hover);
}

.nz-button svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.nz-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: nz-spin 0.7s linear infinite;
}

.nz-login-hint {
  margin: -4px 0 0;
  color: var(--nz-muted);
  font-size: 12px;
  line-height: 1.45;
  text-align: center;
}


.nz-login-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  margin: 0;
  border: 0;
  background: transparent;
  padding: 18px 24px 24px;
  color: var(--nz-muted);
  font-size: 11.5px;
  line-height: 1.4;
}

.nz-login-footer :deep(a) {
  color: inherit;
}

@keyframes nz-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 640px) {
  .nz-login-header {
    padding: 16px;
  }

  .nz-login-brand-divider,
  .nz-login-brand-sub {
    display: none;
  }

  .nz-login-main {
    padding: 12px 16px 28px;
  }

  .nz-login-card {
    padding: 24px;
    border-radius: 12px;
  }

  .nz-login-heading h1 {
    font-size: 20px;
  }

  .nz-login-footer {
    padding: 14px 16px 20px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nz-spinner {
    animation-duration: 1.4s;
  }

  .nz-input,
  .nz-password-toggle,
  .nz-button,
  .nz-login-home {
    transition: none;
  }
}
</style>
