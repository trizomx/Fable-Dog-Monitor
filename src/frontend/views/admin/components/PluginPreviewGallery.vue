<template>
  <section v-if="ready.length" class="preview-gallery" :aria-label="trans.pluginPreviewImages">
    <div ref="viewport" class="preview-track" :tabindex="ready.length > 1 ? 0 : undefined"
      :aria-label="ready.length > 1 ? trans.pluginPreviewImages : undefined"
      @scroll.passive="syncIndex" @keydown.left.prevent="go(index - 1)" @keydown.right.prevent="go(index + 1)">
      <img v-for="image in ready" :key="image.src" :src="image.src" :alt="image.alt"
        :aria-hidden="image !== ready[index]" draggable="false" @error="removeImage(image.src)" />
    </div>
    <nav v-if="ready.length > 1" class="preview-controls" :aria-label="trans.pluginPreviewImages">
      <button type="button" class="preview-direction" :aria-label="trans.pluginPreviewPrevious"
        :disabled="index === 0" @click="go(index - 1)">‹</button>
      <button v-for="(image, position) in ready" :key="image.src" type="button" class="preview-dot"
        :aria-label="image.alt" :aria-current="index === position ? 'true' : undefined" @click="go(position)" />
      <button type="button" class="preview-direction" :aria-label="trans.pluginPreviewNext"
        :disabled="index === ready.length - 1" @click="go(index + 1)">›</button>
      <span class="preview-count" aria-live="polite">{{ index + 1 }} / {{ ready.length }}</span>
    </nav>
  </section>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue'

const props = defineProps({ images: { type: Array, required: true }, trans: { type: Object, required: true } })
const viewport = ref(null)
const ready = ref([])
const index = ref(0)

watch(() => props.images, (images, _, onCleanup) => {
  ready.value = []
  index.value = 0
  let canceled = false
  const abort = []
  onCleanup(() => {
    canceled = true
    abort.forEach(stop => stop())
  })
  // No empty frame or broken icons: only mount slides whose same-origin asset decoded successfully.
  void Promise.all(images.map(item => new Promise(resolve => {
    const image = new Image()
    const timer = setTimeout(() => finish(false), 4000)
    function finish(ok) {
      clearTimeout(timer)
      image.onload = image.onerror = null
      resolve(ok ? item : null)
    }
    image.onload = () => finish(image.naturalWidth > 0)
    image.onerror = () => finish(false)
    abort.push(() => finish(false))
    image.src = item.src
  }))).then(results => {
    if (!canceled) ready.value = results.filter(Boolean)
  })
}, { immediate: true })

function go(value) {
  const target = Math.min(Math.max(value, 0), ready.value.length - 1)
  if (target < 0 || !viewport.value) return
  index.value = target
  viewport.value.scrollLeft = target * viewport.value.clientWidth
}

function syncIndex() {
  const el = viewport.value
  if (el?.clientWidth) index.value = Math.min(ready.value.length - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth)))
}

async function removeImage(src) {
  const keep = ready.value[index]?.src
  ready.value = ready.value.filter(image => image.src !== src)
  await nextTick()
  if (!ready.value.length) index.value = 0
  else go(ready.value.findIndex(image => image.src === keep))
}
</script>

<style scoped>
.preview-gallery { margin: 0 0 12px; min-width: 0; }
.preview-track {
  display: flex;
  min-width: 0;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  border: 1px solid var(--nz-border);
  border-radius: 8px;
  background: var(--nz-muted);
}
.preview-track::-webkit-scrollbar { display: none; }
.preview-track img {
  display: block;
  flex: 0 0 100%;
  width: 100%;
  min-width: 0;
  aspect-ratio: 2.05;
  object-fit: contain;
  scroll-snap-align: start;
  scroll-snap-stop: always;
  user-select: none;
}
.preview-controls {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 3px;
  margin-top: 5px;
}
.preview-controls button {
  display: inline-grid;
  place-items: center;
  width: 31px;
  height: 31px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--nz-fg);
  background: none;
  cursor: pointer;
}
.preview-controls button:hover:not(:disabled) { background: var(--nz-muted); }
.preview-controls button:disabled { opacity: .45; cursor: default; }
.preview-direction { font-size: 24px; line-height: 1; }
.preview-dot::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--nz-muted-fg);
}
.preview-dot[aria-current]::before { background: var(--nz-fg); }
.preview-count { font-size: 12px; color: var(--nz-muted-fg); font-variant-numeric: tabular-nums; padding-inline: 3px; }
.preview-controls button:focus-visible, .preview-track:focus-visible { outline: 2px solid var(--nz-info); outline-offset: 2px; }
</style>
