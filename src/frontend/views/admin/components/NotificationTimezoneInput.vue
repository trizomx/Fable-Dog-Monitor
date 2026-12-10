<template>
  <SuggestionInput v-bind="$attrs" v-model="value" :presets="props.zones ?? common" :placeholder="$attrs.placeholder || 'Asia/Shanghai'" maxlength="64" />
</template>

<script setup>
import SuggestionInput from './SuggestionInput.vue'

defineOptions({ inheritAttrs: false })
const value = defineModel({ type: String, default: '' })
const common = [
  'UTC', 'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Tokyo', 'Asia/Singapore',
  'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles'
]
const props = defineProps({ zones: Array })
</script>
