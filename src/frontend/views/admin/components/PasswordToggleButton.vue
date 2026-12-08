<template>
  <button type="button" :aria-label="label" :aria-pressed="visible" @click="$emit('toggle')">
    <svg v-if="visible" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M10.7 5.1A10.9 10.9 0 0 1 12 5c7 0 10 7 10 7a17.8 17.8 0 0 1-2.1 3.2" />
      <path d="M6.6 6.6C3.4 8.3 2 12 2 12s3 7 10 7a10.8 10.8 0 0 0 5.4-1.4" />
      <path d="m2 2 20 20" />
    </svg>
    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  </button>
</template>

<script setup>
defineProps({
  visible: Boolean,
  label: { type: String, required: true }
})
defineEmits(['toggle'])
</script>
