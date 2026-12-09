<template>
  <span class="monitor-spinner" role="status" :aria-label="label">
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" opacity=".24" />
      <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    </svg>
  </span>
</template>

<script setup>
defineProps({ label: { type: String, required: true } })
</script>

<style scoped>
.monitor-spinner { display: inline-grid; place-items: center; color: var(--nz-primary, currentColor); }
.monitor-spinner svg { width: 22px; height: 22px; animation: monitor-spin .8s linear infinite; }
@keyframes monitor-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .monitor-spinner svg { animation: none; } }
</style>
