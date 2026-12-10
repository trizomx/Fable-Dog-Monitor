<template>
  <div class="komari-details">
    <p>{{ copy.endpoint }}：<code>GET {{ KOMARI_NODES_PATH }}</code></p>
    <p>{{ copy.baseUrl }}：<code>{{ baseUrl }}</code></p>
    <div v-if="configurable" class="komari-config">
      <label for="komari-ip-allowlist"><strong>{{ copy.allowlist }}</strong></label>
      <p id="komari-allowlist-hint">{{ copy.hint }}</p>
      <textarea id="komari-ip-allowlist" :value="modelValue" :disabled="disabled"
        aria-describedby="komari-allowlist-hint" rows="4" maxlength="3300" spellcheck="false"
        placeholder="192.0.2.15&#10;2001:db8:100::/48"
        @input="$emit('update:modelValue', $event.target.value)"></textarea>
      <p v-if="error" class="komari-error" role="alert">{{ error }}</p>
      <button type="button" class="btn btn-primary" :disabled="disabled" @click="$emit('save')">{{ saveLabel }}</button>
    </div>
    <dl>
      <dt>{{ copy.mapped }}</dt>
      <dd><code>uuid, name, cpu_name, arch, cpu_cores, os, kernel_version, gpu_name, region, mem_total, swap_total, disk_total, weight, group, tags, hidden, created_at</code></dd>
      <dt>{{ copy.conditional }}</dt>
      <dd><code>price, billing_cycle, auto_renewal, currency, expired_at, traffic_limit, traffic_limit_type</code></dd>
      <dt>{{ copy.missing }}</dt>
      <dd><code>virtualization, cpu_physical_cores, public_remark, updated_at</code></dd>
    </dl>
    <p>{{ copy.units }}</p>
    <p>{{ copy.scope }}</p>
    <a :href="KOMARI_MODEL_URL" target="_blank" rel="noopener noreferrer">{{ copy.official }}</a>
  </div>
</template>

<script setup>
import { KOMARI_BASE_PATH, KOMARI_MODEL_URL, KOMARI_NODES_PATH } from '../../../../plugins/komariCompat/package.js'

const baseUrl = window.location.origin + KOMARI_BASE_PATH

defineProps({
  copy: { type: Object, required: true },
  configurable: Boolean,
  disabled: Boolean,
  modelValue: String,
  error: String,
  saveLabel: String
})
defineEmits(['update:modelValue', 'save'])
</script>

<style scoped>
.komari-details { font-size: 13px; }
.komari-details code { overflow-wrap: anywhere; }
.komari-details p { margin-block: 8px; }
.komari-config { display: grid; padding: 12px; background: var(--nz-muted); border: 1px solid var(--nz-border); border-radius: 8px; }
.komari-config textarea { box-sizing: border-box; width: 100%; padding: 8px; background: var(--nz-card); color: var(--nz-fg); border: 1px solid var(--nz-border); border-radius: 6px; resize: vertical; }
.komari-config button { justify-self: end; margin-top: 8px; }
.komari-error { color: var(--nz-danger); }
.komari-details dt { margin-top: 10px; font-weight: 600; }
.komari-details dd { margin: 3px 0 8px; color: var(--nz-muted-fg); }
</style>
