<script setup>
defineProps({preview:Object});
</script>
<template>
  <Teleport to="body">
    <div v-if="preview" class="audio-ghost" :style="preview.style" aria-hidden="true">{{preview.text}}</div>
  </Teleport>
</template>
<style scoped>
.audio-ghost{position:fixed;z-index:3900;pointer-events:none;max-width:198px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;background:var(--surface);color:var(--ink);border-radius:var(--r-sm);font-size:var(--fs-sm);padding:var(--sp-2) var(--sp-3);box-shadow:0 8px 22px color-mix(in srgb,var(--ink) 14%,transparent);border:1px solid var(--accent)}
</style>
