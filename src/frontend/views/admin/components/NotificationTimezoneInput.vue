<template>
  <div class="tz-picker" @focusout="onFocusOut">
    <input
      :id="id"
      ref="field"
      type="text"
      class="form-input"
      role="combobox"
      autocomplete="off"
      spellcheck="false"
      aria-autocomplete="list"
      :aria-expanded="visible"
      :aria-controls="visible ? listId : undefined"
      :aria-activedescendant="visible && activeIndex >= 0 ? optionId(activeIndex) : undefined"
      :value="modelValue"
      placeholder="Asia/Shanghai"
      maxlength="64"
      @focus="openAll"
      @click="openAll"
      @input="onInput"
      @keydown="onKeyDown"
    >
    <button
      type="button"
      class="tz-toggle"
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

    <ul v-if="visible" :id="listId" ref="menu" class="tz-menu" role="listbox" :aria-label="label">
      <li
        v-for="(timezone, index) in options"
        :id="optionId(index)"
        :key="timezone"
        role="option"
        :aria-selected="timezone === modelValue"
        :class="{ 'tz-highlight': index === activeIndex }"
        @mouseenter="activeIndex = index"
        @mousedown.prevent
        @click="select(timezone)"
      >
        <span>{{ timezone }}</span>
        <svg v-if="timezone === modelValue" aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none">
          <path d="m3.2 8.1 3.2 3.1 6.3-6.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </li>
    </ul>
  </div>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'

const props = defineProps({
  id: { type: String, required: true },
  label: { type: String, required: true },
  modelValue: { type: String, default: '' }
})
const emit = defineEmits(['update:modelValue'])
const common = [
  'UTC', 'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Tokyo', 'Asia/Singapore',
  'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles'
]
const field = ref(null)
const menu = ref(null)
const expanded = ref(false)
const query = ref('')
const activeIndex = ref(-1)
const options = computed(() => common.filter(zone => zone.toLowerCase().includes(query.value)))
const visible = computed(() => expanded.value && options.value.length > 0)
const listId = computed(() => `${props.id}-zones`)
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
function onInput(event) {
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
.tz-picker {
  position: relative;
  min-width: 0;
}
.tz-picker > .form-input {
  padding-right: 2.3rem;
}
.tz-toggle {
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
.tz-menu {
  position: absolute;
  z-index: 8;
  top: calc(100% + .3rem);
  inset-inline: 0;
  margin: 0;
  padding: .25rem;
  max-height: 15rem;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--nz-border) transparent;
  list-style: none;
  border: 1px solid var(--nz-border);
  border-radius: .5rem;
  background: var(--nz-card);
  color: var(--nz-fg);
  box-shadow: 0 .25rem .85rem rgba(0, 0, 0, .12);
}
.tz-menu > li {
  min-height: 1.56rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: .5rem;
  padding: .16rem .55rem;
  font-size: .84rem;
  line-height: 1.26;
  font-weight: 400;
  border-radius: .25rem;
  cursor: pointer;
}
.tz-menu > li.tz-highlight {
  background: var(--nz-muted);
}
.tz-menu > li[aria-selected="true"] {
  font-weight: 550;
}
</style>
