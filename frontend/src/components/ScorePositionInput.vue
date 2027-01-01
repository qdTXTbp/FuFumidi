<script setup>
import { ref, watch, onDeactivated } from 'vue';

const props = defineProps({ position: Number, max: Number, source: Object });
const emit = defineEmits(['jump']);
// The playback cursor can advance through several pages between two keystrokes.
// Only the text field is held while editing. Playback and autoscroll continue.
const draft = ref(null);
let edited = false;
function reset() {
  draft.value = null;
  edited = false;
}
function onInput(event) {
  draft.value = event.target.value;
  edited = true;
}
function commit(event) {
  if (!edited) return;
  edited = false;
  const value = event.target.valueAsNumber;
  if (Number.isFinite(value) && props.max > 0) {
    const target = Math.min(props.max, Math.max(1, Math.round(value)));
    draft.value = String(target);
    emit('jump', target);
  } else draft.value = null;
}
function finish(event) {
  commit(event);
  reset();
}
function onKey(event) {
  if (event.isComposing || !['Enter','Escape'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') reset();
  else commit(event);
  event.target.blur();
}
watch(() => props.source, reset);
onDeactivated(reset);
</script>

<template>
  <input type="number" min="1" :max="max" :value="draft ?? position"
    @focus="draft = $event.target.value" @input="onInput"
    @change="commit" @blur="finish" @keydown="onKey" />
</template>
