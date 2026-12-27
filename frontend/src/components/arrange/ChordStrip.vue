<script setup>
import { computed, ref, watch } from 'vue';
import { NO_CHORD, changeChord, chordIndex, chordPair, validChord } from '../../core/chord_track.js';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';
const props=defineProps({ track:{type:Array,required:true},tick:{type:Number,required:true},editable:Boolean,range:Object });
const emit=defineEmits(['seek','change','analyse','local']);
const pair=computed(()=>chordPair(props.track,props.tick));
const sequence=computed(()=>{
  const i=Math.max(0,chordIndex(props.track,props.tick));
  return props.track.slice(Math.max(0,i-1),i+9);
});
const selected=ref(null),editing=ref(false),name=ref('');
const chosen=computed(()=>props.track.find(m=>m.tick===selected.value));
const after=computed(()=>chosen.value?chordPair(props.track,chosen.value.tick).next:null);
watch(chosen,row=>{if(row)name.value=row.name;else editing.value=false;});
function pick(m){
  selected.value=m.tick;name.value=m.name;
  emit('seek',m.tick);
}
function begin(m){
  if(!m)return;
  selected.value=m.tick;name.value=m.name;editing.value=true;
}
function change(action,value=null){
  if(!chosen.value)return;
  const next=changeChord(props.track,selected.value,action,value);
  if(next!==props.track)emit('change',next);
}
const split=computed(()=>{
  if(!chosen.value)return 0;
  const {tick,end}=chosen.value;
  const pos=Math.round(props.tick);
  return pos>tick&&pos<end?pos:Math.floor((tick+end)/2);
});
</script>
<template>
  <section class="ch-strip" :aria-label="t('和弦轨')" data-chord-track>
    <div class="ch-line">
      <b class="ch-now">{{pair.now?.name||'—'}}</b>
      <span class="ch-next" :title="t('下一和弦')">→ {{pair.next?.name||'—'}}</span>
      <div class="ch-list" role="group" :aria-label="t('和弦进行')">
        <button v-for="m in sequence" :key="m.tick" :aria-current="pair.now===m?'true':undefined" :class="{chosen:editing&&chosen===m,rest:m.name===NO_CHORD}"
                :title="m.name+' · '+m.tick+' – '+m.end" @click="pick(m)" @dblclick="editable&&begin(m)">
          <Icon v-if="m.locked" name="lock" :size="11"/>{{m.name}}
        </button>
      </div>
      <template v-if="editable">
        <button :aria-pressed="editing" :disabled="!track.length" :title="t('编辑和弦')" :aria-label="t('编辑和弦')"
          @click="editing?editing=false:begin(pair.now||pair.next||track.at(-1))"><Icon name="edit" :size="14"/></button>
        <button v-if="range" data-guide="arrange-local-chords" :title="t('重算选区和弦')+' · '+range.start+' – '+range.end"
          @click="emit('local')">{{t('局部重算')}}</button>
        <button :title="t('重新分析和弦')" :aria-label="t('重新分析和弦')" @click="emit('analyse')"><Icon name="refresh" :size="14"/></button>
      </template>
    </div>
    <div v-if="editing&&editable&&chosen" class="ch-line ch-edit">
      <input v-model="name" maxlength="20" :aria-label="t('和弦名')" :disabled="chosen.locked" :aria-invalid="!validChord(name.trim())"
         @keydown.enter.prevent.stop="change('rename',name)" @keydown.esc.stop="editing=false">
      <button :disabled="!validChord(name.trim())||chosen.locked" @click="change('rename',name)">{{t('应用')}}</button>
      <button :disabled="chosen.locked" @click="change('rename',NO_CHORD)">{{t('无和弦')}}</button>
      <button :disabled="chosen.locked||chosen.end<=chosen.tick+1" :title="split+' tick'" @click="change('split',split)">{{t('拆分')}}</button>
      <button :disabled="chosen.locked||!after||after.locked||chosen.end!==after.tick" @click="change('join')">{{t('合并后项')}}</button>
      <button :aria-pressed="chosen.locked" @click="change('lock')">{{chosen.locked?t('解锁'):t('锁定')}}</button>
      <button v-if="chosen.source==='user'" :disabled="chosen.locked" @click="change('auto')">{{t('允许重算')}}</button>
    </div>
  </section>
</template>
<style scoped>
.ch-strip{display:grid;gap:var(--sp-1);flex:none;min-width:0;padding:var(--sp-1) var(--sp-2);border:1px solid var(--hairline);border-radius:var(--r-md);background:var(--surface);font-size:var(--fs-sm);color:var(--ink)}
.ch-line,.ch-list{display:flex;align-items:center;gap:var(--sp-1);min-width:0;white-space:nowrap}
.ch-now{min-width:5ch;color:var(--accent);font-size:var(--fs-md)}
.ch-next{min-width:7ch;color:var(--text2);margin-right:var(--sp-2)}
.ch-list{flex:1;overflow:hidden;mask-image:linear-gradient(to left,transparent,currentColor 22px)}
.ch-strip .ch-line button,.ch-strip input{display:inline-flex;align-items:center;justify-content:center;gap:3px;border:1px solid transparent;background:transparent;color:inherit;border-radius:var(--r-sm);font:inherit;min-height:26px;cursor:pointer;padding:3px 8px}
.ch-strip .ch-list button{flex:1 0 auto;max-width:94px;background:var(--canvas);font-weight:600}
.ch-strip .ch-list .rest{color:var(--text2)}
.ch-strip .ch-line button:is([aria-pressed=true],[aria-current=true]){background:var(--accent);color:var(--on-accent,white)}
.ch-strip .ch-line button:is(:hover,.chosen){border-color:var(--accent)}
.ch-strip .ch-line button:disabled{cursor:default;opacity:.45}
.ch-strip .ch-edit{flex-wrap:wrap}
.ch-strip input{border-color:var(--hairline);background:var(--canvas);width:10ch;cursor:text}
.ch-strip input[aria-invalid=true]{border-color:var(--danger)}
</style>
