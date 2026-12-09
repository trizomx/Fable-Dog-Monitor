<template>
  <div
    v-if="toasts.length"
    ref="stack"
    class="nz-toast-stack"
    :class="{ 'is-expanded': expanded, 'nz-toast-stack-raised': raised }"
    :style="{ '--nz-toast-extent': layout.extent + 'px' }"
    @pointerenter="handlePointerEnter"
    @pointerleave="hovered = false"
    @pointerdown="handlePointerDown"
    @pointerup="handlePointerUp"
    @pointercancel="touchStart = null"
    @focusin="handleFocusIn"
    @focusout="handleFocusOut"
    @keydown.esc="collapse"
  >
    <div class="nz-toast-track">
      <div
        v-for="card in layout.cards"
        :key="card.toast.id"
        v-bind="cardAttrs(card)"
        class="nz-toast"
        :class="'nz-toast-' + card.toast.type"
      >
        <div class="nz-toast-content" :data-toast-id="card.toast.id">
          <svg class="nz-toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <template v-if="card.toast.type === 'success'">
              <circle cx="12" cy="12" r="9" /><path d="m8 12 2.5 2.5L16 9" />
            </template>
            <template v-else-if="card.toast.type === 'warning'">
              <path d="M10.3 4.9 3.2 18a1.5 1.5 0 0 0 1.3 2.2h15a1.5 1.5 0 0 0 1.3-2.2L13.7 4.9a1.9 1.9 0 0 0-3.4 0ZM12 9v4m0 3v.1" />
            </template>
            <template v-else>
              <circle cx="12" cy="12" r="9" />
              <path v-if="card.toast.type === 'error'" d="m9 9 6 6m0-6-6 6" />
              <path v-else d="M12 11v5m0-8v.1" />
            </template>
          </svg>
          <div class="nz-toast-body" :role="card.toast.type === 'error' || card.toast.type === 'warning' ? 'alert' : 'status'">
            <div class="nz-toast-title">{{ titles[card.toast.type] }}</div>
            <div class="nz-toast-description">{{ card.toast.message }}</div>
          </div>
          <button
            type="button"
            class="nz-toast-close"
            :aria-label="trans.close + ': ' + titles[card.toast.type]"
            :tabindex="expanded || card.depth === 0 ? 0 : -1"
            @click="dismiss(card.toast.id, $event)"
          >×</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, watchPostEffect } from 'vue'
import { getAdminToastLayout } from '../adminToastLayout.js'

const props = defineProps({
  toasts: { type: Array, required: true },
  trans: { type: Object, required: true },
  raised: { type: Boolean, default: false }
})
const emit = defineEmits(['dismiss', 'pause-change'])
const stack = ref(null)
const hovered = ref(false)
const focused = ref(false)
const touched = ref(false)
const expanded = computed(() => hovered.value || focused.value || touched.value)
const heights = shallowRef(new Map())
const layout = computed(() => getAdminToastLayout(props.toasts, heights.value, expanded.value))
const titles = computed(() => ({
  info: props.trans.toastInfo,
  success: props.trans.operationSuccess,
  warning: props.trans.toastWarning,
  error: props.trans.errorTitle
}))

const cardAttrs = ({ depth, offset, height, scale, hidden }) => ({
  'data-hidden': hidden ? 'true' : undefined,
  'aria-hidden': hidden ? 'true' : undefined,
  style: {
    '--nz-toast-shift': -offset + 'px',
    '--nz-toast-scale': scale,
    ...(height ? { '--nz-toast-height': height + 'px' } : {}),
    zIndex: -depth
  }
})

let touchStart = null
let observer
const observed = new Set()
function measure() {
  const next = new Map()
  for (const el of observed) {
    // The inner content stays at its natural height even when the outer card is
    // compressed. offsetHeight is unaffected by the animated scale/position.
    next.set(Number(el.dataset.toastId), el.offsetHeight + 2)
  }
  if (next.size !== heights.value.size || [...next].some(([id, height]) => heights.value.get(id) !== height)) {
    heights.value = next
  }
}
watchPostEffect(() => {
  const elements = new Set(stack.value?.querySelectorAll('.nz-toast-content'))
  // Run after any queue change so newly rendered children are available.
  if (elements.size !== props.toasts.length) return
  for (const el of observed) {
    if (!elements.has(el)) {
      observer?.unobserve(el)
      observed.delete(el)
    }
  }
  for (const el of elements) {
    if (!observed.has(el)) {
      observed.add(el)
      observer?.observe(el)
    }
  }
  measure()
})

const handlePointerEnter = (event) => {
  if (event.pointerType !== 'touch') hovered.value = true
}

const handlePointerDown = (event) => {
  if (event.pointerType !== 'touch' || event.target.closest('button')) return
  touchStart = { id: event.pointerId, x: event.clientX, y: event.clientY }
}

const handlePointerUp = (event) => {
  const start = touchStart
  touchStart = null
  if (start?.id !== event.pointerId || props.toasts.length < 2 ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10 ||
      event.target.closest('button')) return
  touched.value = !touched.value
}

const closeOutside = (event) => {
  if (!stack.value?.contains(event.target)) touched.value = false
}

const handleFocusIn = (event) => {
  if (event.target.matches(':focus-visible')) focused.value = true
}

const handleFocusOut = (event) => {
  if (!event.currentTarget.contains(event.relatedTarget)) focused.value = false
}

function collapse() {
  const buttons = stack.value?.querySelectorAll('.nz-toast-close')
  if (focused.value && buttons?.length && stack.value.contains(document.activeElement)) {
    buttons[0].focus({ preventScroll: true })
  }
  hovered.value = false
  focused.value = false
  touched.value = false
}

watch(expanded, (value) => emit('pause-change', value), { flush: 'sync' })
watch(() => props.toasts.length, (length) => {
  if (length) return
  hovered.value = false
  focused.value = false
  touched.value = false
})

onMounted(() => {
  if (typeof ResizeObserver === 'function') observer = new ResizeObserver(measure)
  for (const el of observed) observer?.observe(el)
  window.addEventListener('resize', measure)
  document.addEventListener('pointerdown', closeOutside, true)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  observed.clear()
  window.removeEventListener('resize', measure)
  document.removeEventListener('pointerdown', closeOutside, true)
})

const dismiss = async (id, event) => {
  const wasFocused = document.activeElement === event.currentTarget
  const keyboardFocus = focused.value && wasFocused && event.detail === 0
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
