<template>
  <div
    v-if="toasts.length"
    ref="stack"
    class="nz-toast-stack"
    :class="{ 'is-expanded': expanded, 'nz-toast-stack-raised': raised }"
    @pointerenter="handlePointerEnter"
    @pointerleave="hovered = false"
    @focusin="focused = true"
    @focusout="handleFocusOut"
  >
    <div
      v-for="(toast, index) in visibleToasts"
      :key="toast.id"
      class="nz-toast"
      :class="'nz-toast-' + toast.type"
      :style="{ '--toast-depth': index, zIndex: toasts.length - index }"
    >
      <svg class="nz-toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <template v-if="toast.type === 'success'">
          <circle cx="12" cy="12" r="9" /><path d="m8 12 2.5 2.5L16 9" />
        </template>
        <template v-else-if="toast.type === 'warning'">
          <path d="M10.3 4.9 3.2 18a1.5 1.5 0 0 0 1.3 2.2h15a1.5 1.5 0 0 0 1.3-2.2L13.7 4.9a1.9 1.9 0 0 0-3.4 0ZM12 9v4m0 3v.1" />
        </template>
        <template v-else>
          <circle cx="12" cy="12" r="9" />
          <path v-if="toast.type === 'error'" d="m9 9 6 6m0-6-6 6" />
          <path v-else d="M12 11v5m0-8v.1" />
        </template>
      </svg>
      <div class="nz-toast-body" :role="toast.type === 'error' || toast.type === 'warning' ? 'alert' : 'status'">
        <div class="nz-toast-title">{{ titles[toast.type] }}</div>
        <div class="nz-toast-description">{{ toast.message }}</div>
      </div>
      <button
        type="button"
        class="nz-toast-close"
        :aria-label="trans.close + ': ' + titles[toast.type]"
        :tabindex="expanded || index === 0 ? 0 : -1"
        @click="dismiss(toast.id, $event)"
      >×</button>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { ADMIN_TOAST_VISIBLE_COUNT } from '../adminToastQueue.js'

const props = defineProps({
  toasts: { type: Array, required: true },
  trans: { type: Object, required: true },
  raised: { type: Boolean, default: false }
})
const emit = defineEmits(['dismiss', 'pause-change'])
const stack = ref(null)
const hovered = ref(false)
const focused = ref(false)
const expanded = computed(() => hovered.value || focused.value)
const visibleToasts = computed(() => {
  const displayed = expanded.value ? props.toasts : props.toasts.slice(-ADMIN_TOAST_VISIBLE_COUNT)
  return [...displayed].reverse()
})
const titles = computed(() => ({
  info: props.trans.toastInfo,
  success: props.trans.operationSuccess,
  warning: props.trans.toastWarning,
  error: props.trans.errorTitle
}))

watch(expanded, (value) => emit('pause-change', value), { flush: 'sync' })
watch(() => props.toasts.length, (length) => {
  if (length) return
  hovered.value = false
  focused.value = false
})

const handlePointerEnter = (event) => {
  if (event.pointerType !== 'touch') hovered.value = true
}

const handleFocusOut = (event) => {
  if (!event.currentTarget.contains(event.relatedTarget)) focused.value = false
}

const dismiss = async (id, event) => {
  const wasFocused = focused.value && document.activeElement === event.currentTarget
  const keyboardFocus = wasFocused && event.detail === 0
  emit('dismiss', id)
  if (!wasFocused) return
  await nextTick()
  if (keyboardFocus) {
    const nextButton = stack.value?.querySelector('.nz-toast-close')
    if (nextButton) {
      nextButton.focus({ preventScroll: true })
      return
    }
  }
  focused.value = stack.value?.contains(document.activeElement) || false
}
</script>
