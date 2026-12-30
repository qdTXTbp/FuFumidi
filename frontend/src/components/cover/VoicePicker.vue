<script setup>
import { computed, nextTick, onDeactivated, ref, watch } from 'vue';
import { t } from '../../core/i18n.js';
import { searchVoices } from '../../core/cover_references.js';
import Icon from '../Icon.vue';

const props = defineProps({singers:{type:Array,required:true}});
const selected = defineModel({type:String,required:true});
const emit = defineEmits(['picked']);
const open = ref(false);
const field = ref(null);
const button = ref(null);
const pinned = ref([]);
const query = ref('');
const pinKey = 'fufumidi_cover_pins_v1';
try {
  const stored = JSON.parse(localStorage.getItem(pinKey) || '[]');
  if (Array.isArray(stored)) pinned.value = stored.filter(id => typeof id === 'string');
} catch { /* private mode */ }
const pitched = ref(false);
const supportsFilter = computed(() => props.singers.some(s => s.ready && s.f0 === true) &&
  props.singers.some(s => s.f0 !== true));
const rows = computed(() => searchVoices(pitched.value && supportsFilter.value
  ? props.singers.filter(s => s.f0 === true) : props.singers,query.value,pinned.value));
const active = computed(() => props.singers.find(row => row.id===selected.value));
function dismiss() {
  open.value=false;
  query.value='';
}
watch(() => props.singers,dismiss);
onDeactivated(dismiss);
async function toggle() {
  const opening = !open.value;
  open.value = opening;
  query.value = '';
  await nextTick();
  if (opening === open.value) (opening ? field.value : button.value)?.focus();
}
function searchKey(event) {
  if (!open.value || event.isComposing || event.defaultPrevented) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    toggle();
  } else if (event.key === 'Enter' && event.target === field.value) {
    event.preventDefault();
    pick(rows.value.find(s => s.ready));
  }
}
function pin(id) {
  pinned.value = pinned.value.includes(id) ? pinned.value.filter(row => row!==id) : [...pinned.value,id];
  try {localStorage.setItem(pinKey,JSON.stringify(pinned.value));} catch { /* transient */ }
}
function pick(row) {
  if (!row?.ready) return;
  selected.value=row.id;
  emit('picked');
  toggle();
}
</script>
<template>
  <div class="voices" @keydown="searchKey">
    <div class="voice-bar">
      <select class="text-input" data-guide="cover-singer" v-model="selected" :aria-label="t('角色音色')" @change="emit('picked');open=false">
        <option v-if="!selected" value="" disabled>{{t('请选择可用音色')}}</option>
        <option v-if="selected && !active" disabled :value="selected">{{t('不可用')}} · {{selected}}</option>
        <option v-for="s in singers" :key="s.id" :value="s.id" :disabled="!s.ready">{{[s.name,s.f0===true?'F0':'',s.arch,s.note].filter(Boolean).join(' · ')}}</option>
      </select>
      <button ref="button" data-role-search class="btn sm" :aria-expanded="open" :title="t('搜索音色')" :aria-label="t('搜索音色')"
        :disabled="!singers.length" @click="toggle"><Icon :name="open?'close':'search'" :size="14"/></button>
    </div>
    <div v-if="open" class="voice-panel">
      <label class="voice-filter" v-if="supportsFilter">
        <input type="checkbox" v-model="pitched"/> {{t('仅看可移调音色')}}
      </label>
      <input class="text-input" ref="field" v-model="query" type="search" :aria-label="t('搜索音色')"
        :placeholder="t('名称、架构、标签')"/>
      <div class="voice-list">
        <div class="voice-row" v-for="s in rows" :key="s.id">
          <button class="voice-name" :disabled="!s.ready" :aria-pressed="selected===s.id" @click="pick(s)"
            :title="[s.name,s.arch,s.note].filter(Boolean).join(' · ')">
            <span>{{s.name}}</span><small v-if="s.arch || s.f0 || !s.ready">{{s.ready?[s.f0?'F0':'',s.arch].filter(Boolean).join(' · '):t('不可用')}}</small>
          </button>
          <button class="btn sm ghost" :title="t('置顶音色')" :aria-label="t('置顶音色')+' '+s.name"
            :aria-pressed="pinned.includes(s.id)" @click="pin(s.id)"><Icon name="pin" :size="13"/></button>
        </div>
        <span v-if="!rows.length" class="muted">{{t('没有匹配的音色')}}</span>
      </div>
    </div>
  </div>
</template>
<style scoped>
.voices,.voice-panel,.voice-list { display:grid; grid-template-columns:minmax(0,1fr); gap:var(--sp-1); }
.voice-bar,.voice-row,.voice-name { display:flex; align-items:center; gap:var(--sp-1); min-width:0; }
.voice-list { max-height:142px; overflow:auto; scrollbar-width:thin; gap:var(--sp-1); }
.voice-filter { display:flex; align-items:center; gap:var(--sp-1); font-size:var(--fs-sm); }
.voice-name { background:transparent; color:var(--ink); cursor:pointer; text-align:left; padding:6px; border-radius:var(--r-md); font-size:var(--fs-sm); flex:1; }
.voice-name:hover { background:var(--surface-soft); }
.voice-name:disabled { opacity:.65; cursor:default; }
.voice-name span,.voice-name small { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.voice-name small { color:var(--text2); margin-left:auto; max-width:45%; }
.text-input { width:100%; min-width:0; font-size:var(--fs-sm); padding:5px; min-height:30px; }
.voice-bar select { flex:1; }
.voices .btn { padding:6px; }
.voices [aria-pressed=true],.voices [aria-expanded=true] { background:var(--accent-dim); color:var(--accent); }
</style>
