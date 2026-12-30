<script setup>
import { computed, nextTick, onDeactivated, onBeforeUnmount, ref, useId } from 'vue'
import { fitMenu, focusMenuButton } from '../core/menu.js'
import { t } from '../core/i18n.js'

const props = defineProps({
  cardId: { type: String, required: true },
  cardName: { type: String, required: true },
  getVisible: { type: Function, required: true },
  order: { type: Object, required: true },
})
const popoverId = useId()
const trigger = ref(null)
const menu = ref(null)
const open = ref(false)
const position = computed(() => open.value ? props.order.bounds(props.cardId, props.getVisible()) : {})
const actions = computed(() => [
  ['ArrowUp', t('上移'), position.value.up],
  ['ArrowDown', t('下移'), position.value.down],
  ['Home', t('移到组首'), position.value.up],
  ['End', t('移到组尾'), position.value.down],
])
function release() {
  if (!open.value) return
  open.value = false
  window.removeEventListener('blur', dismiss)
  window.removeEventListener('resize', dismiss)
  window.removeEventListener('scroll', scrollOutside, true)
}
function dismiss() {
  if (menu.value?.matches(':popover-open')) menu.value.hidePopover()
  release()
}
function scrollOutside(event) {
  if (!menu.value?.contains(event.target)) dismiss()
}
function close() {
  dismiss()
  trigger.value?.focus({preventScroll:true})
}
async function beforeToggle(event) {
  if (event.newState==='closed') return release()
  open.value = true
  await nextTick()
  if (!open.value || !trigger.value?.isConnected) return release()
  const el = menu.value
  if (!el?.matches(':popover-open')) return release()
  const r = trigger.value.getBoundingClientRect()
  const p = fitMenu(el, r.right - el.offsetWidth, r.bottom + 4)
  if (p) Object.assign(el.style, {left:p.left+'px', top:p.top+'px'})
  window.addEventListener('blur', dismiss)
  window.addEventListener('resize', dismiss)
  window.addEventListener('scroll', scrollOutside, true)
  const first = el.querySelector('button:enabled') || el
  first.focus({preventScroll:true})
}
function choose(key) {
  close()
  props.order.move(props.cardId, props.getVisible(), key, trigger.value)
}
onBeforeUnmount(dismiss)
onDeactivated(dismiss)
</script>

<template>
  <button ref="trigger" type="button" class="catalog-reorder" :title="t('组内排序')"
    :aria-label="t('组内排序') + ' · ' + cardName" :aria-expanded="open" aria-haspopup="menu"
    :popovertarget="popoverId" @click.stop @dragstart.prevent.stop>
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none"
         stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
      <path d="M5.5 16V3m-3 3 3-3 3 3M14.5 4v13m-3-3 3 3 3-3"/>
    </svg>
  </button>
  <div :id="popoverId" ref="menu" popover="auto" class="catalog-position" role="menu" tabindex="-1"
       :aria-label="t('组内排序') + ' · ' + cardName"
       @beforetoggle="beforeToggle"
       @keydown.esc.prevent.stop="close" @keydown="focusMenuButton($event)"
       @focusout="$event.relatedTarget !== trigger && !$event.currentTarget.contains($event.relatedTarget) && dismiss()"
       @dragstart.prevent.stop>
    <template v-if="open">
      <button v-for="[key, label, enabled] of actions" :key="key" type="button" role="menuitem"
        :disabled="!enabled" @click.stop="choose(key)">{{ label }}</button>
      <small v-if="!position.up && !position.down">{{ t('当前组没有其他同类项') }}</small>
    </template>
  </div>
</template>

<style scoped>
.catalog-reorder { display:inline-grid;place-items:center;width:26px;height:26px;flex:none;padding:0;border:0;
  color:var(--muted);background:transparent;border-radius:calc(var(--r-sm)*.7);cursor:pointer; }
.catalog-reorder:is(:hover,:focus-visible,[aria-expanded="true"]),.catalog-position button:enabled:is(:hover,:focus-visible) {
  color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent); }
.catalog-position { position:fixed;inset:auto;margin:0;min-width:144px;padding:5px;
  max-height:calc(100vh - 16px);max-width:calc(100vw - 16px);overflow:auto;overscroll-behavior:contain;
  background:var(--ui-popover,var(--canvas));border:1px solid var(--ui-edge,var(--hairline));
  color:var(--ink);border-radius:var(--r-sm);box-shadow:var(--sh-2);cursor:default; }
.catalog-position:popover-open {display:grid;gap:2px}
.catalog-position button {text-align:left;padding:6px 12px;border:none;background:transparent;color:inherit;
  font-size:var(--fs-sm);border-radius:calc(var(--r-sm)*.6);min-height:32px;cursor:pointer}
.catalog-position button:disabled {opacity:.44;cursor:default}
.catalog-position small {padding:6px;color:var(--muted)}
@media (pointer:coarse) {.catalog-reorder{width:38px;height:38px}.catalog-position button{min-height:42px}}
</style>
