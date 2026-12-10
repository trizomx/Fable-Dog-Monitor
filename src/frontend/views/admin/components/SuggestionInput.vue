<template>
  <div class="suggestion-picker" @focusout="onFocusOut">
    <input
      :id="id"
      ref="field"
      v-bind="$attrs"
      :type="type"
      class="form-input"
      role="combobox"
      autocomplete="off"
      spellcheck="false"
      aria-autocomplete="list"
      :aria-expanded="visible"
      :aria-controls="visible ? listId : undefined"
      :aria-activedescendant="visible && activeIndex >= 0 ? optionId(activeIndex) : undefined"
      :value="modelValue"
      @compositionstart="composing = true"
      @compositionend="onCompositionEnd"
      @focus="openAll"
      @click="openAll"
      @input="onInput"
      @keydown="onKeyDown"
    >
    <button
      type="button"
      class="suggestion-toggle"
      tabindex="-1"
      :aria-label="label"
      :aria-expanded="visible"
      @mousedown.prevent
      @click="toggle"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15" fill="none">
        <path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>

    <ul v-if="visible" :id="listId" ref="menu" class="suggestion-menu" role="listbox" :aria-label="label">
      <li
        v-for="(timezone, index) in options"
        :id="optionId(index)"
        :key="timezone"
        role="option"
        :aria-selected="timezone === String(modelValue ?? '')"
        :class="{ 'suggestion-highlight': index === activeIndex }"
        @mousedown.prevent
        @click="select(timezone)"
      >
        <span>{{ timezone }}</span>
        <svg v-if="timezone === String(modelValue ?? '')" aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none">
          <path d="m3.2 8.1 3.2 3.1 6.3-6.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </li>
    </ul>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, useId } from 'vue'

defineOptions({ inheritAttrs: false })

const props = defineProps({
  id: { type: String, default: undefined },
  label: { type: String, required: true },
  modelValue: { type: [String, Number], default: '' },
  presets: { type: Array, required: true },
  type: { type: String, default: 'text' }
})
const emit = defineEmits(['update:modelValue'])
const generatedId = useId()
let composing = false
const field = ref(null)
const menu = ref(null)
const expanded = ref(false)
const query = ref('')
const activeIndex = ref(-1)
const options = computed(() => props.presets.map(String).filter(value => value.toLowerCase().includes(query.value)))
const visible = computed(() => expanded.value && options.value.length > 0)
const listId = computed(() => `${props.id || generatedId}-suggestions`)
const optionId = index => `${listId.value}-${index}`

function openAll() {
  if (expanded.value) return
  query.value = ''
  expanded.value = true
  activeIndex.value = -1
}
function close() {
  expanded.value = false
  activeIndex.value = -1
}
function toggle() {
  if (visible.value) close()
  else {
    close()
    openAll()
    field.value?.focus({ preventScroll: true })
  }
}
function onCompositionEnd(event) {
  composing = false
  onInput(event)
}
function onInput(event) {
  if (composing || event.isComposing) return
  const value = event.target.value
  emit('update:modelValue', value)
  query.value = value.trim().toLowerCase()
  expanded.value = true
  activeIndex.value = -1
}
function onFocusOut(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) close()
}
function select(timezone) {
  emit('update:modelValue', timezone)
  close()
}
function onKeyDown(event) {
  if (composing || event.isComposing) return
  if (event.key === 'Escape' && expanded.value) {
    event.preventDefault()
    event.stopPropagation()
    close()
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (!visible.value) {
      close()
      openAll()
    }
    const count = options.value.length
    if (!count) return
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    activeIndex.value = activeIndex.value < 0
      ? (step > 0 ? 0 : count - 1)
      : (activeIndex.value + step + count) % count
    nextTick(() => menu.value?.children[activeIndex.value]?.scrollIntoView({ block: 'nearest' }))
  } else if (event.key === 'Enter' && visible.value && activeIndex.value >= 0) {
    event.preventDefault()
    select(options.value[activeIndex.value])
  }
}
</script>

<style scoped>
.suggestion-picker {
  position: relative;
  min-width: 0;
}
.suggestion-picker > .form-input {
  padding-right: 2.3rem;
}
.suggestion-picker > input[type="number"] {
  appearance: textfield;
  -moz-appearance: textfield;
}
.suggestion-picker > input[type="number"]::-webkit-inner-spin-button,
.suggestion-picker > input[type="number"]::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.suggestion-toggle {
  position: absolute;
  inset: 0 .3rem 0 auto;
  display: grid;
  place-items: center;
  width: 1.8rem;
  border: 0;
  background: transparent;
  color: var(--nz-muted-fg);
  cursor: pointer;
}
.suggestion-menu {
  position: absolute;
  z-index: 8;
  top: calc(100% + .3rem);
  inset-inline: 0;
  margin: 0;
  padding: .25rem;
  max-height: 15rem;
  overflow: auto;
  overscroll-behavior: contain;
  list-style: none;
  border: 1px solid var(--nz-border);
  border-radius: .5rem;
  background: var(--nz-card);
  color: var(--nz-fg);
  box-shadow: 0 .25rem .85rem rgba(0, 0, 0, .12);
}
.suggestion-menu > li {
  min-height: 1.56rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  padding: .16rem .55rem;
  font-size: .84rem;
  overflow-wrap: anywhere;
  line-height: 1.26;
  font-weight: 400;
  color: var(--nz-muted-fg);
  border-radius: .25rem;
  cursor: pointer;
}
.suggestion-menu > li.suggestion-highlight {
  background: var(--nz-muted);
  color: var(--nz-fg);
}
@media (hover: hover) {
  .suggestion-menu > li:hover {
    background: var(--nz-muted);
    color: var(--nz-fg);
  }
}
.suggestion-menu > li[aria-selected="true"] {
  color: var(--nz-fg);
  font-weight: 700;
}
</style>
