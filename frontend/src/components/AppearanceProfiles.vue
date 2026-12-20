<script setup>
import { computed, ref, watch } from 'vue';
import { t } from '../core/i18n.js';
import { refreshTrackColors } from '../core/palette.js';
import { useAppStore } from '../stores/app';
import { THEMES, paletteFor, resolveMode } from '../core/theme.js';
import { PRESETS, PALETTES, FONTS, parseAppearance, applyAppearance, snapshotAppearance, loadPreviousAppearance } from '../core/appearance_profiles.js';
const emit = defineEmits(['apply']);
const app = useAppStore();
const draft = ref(snapshotAppearance());
const previous = ref(loadPreviousAppearance());
const file = ref(null);
let importId = 0;
// A late file read must not replace a newer file or a manual edit.
watch(draft, () => { importId++; }, {deep:true, flush:'sync'});
const pal = computed(()=>paletteFor(draft.value.theme,draft.value.accent,resolveMode(draft.value.mode),draft.value.hue));
const choices = computed(()=>({studio:t('调教工作室'),reading:t('阅读排练'),accessible:t('高对比'),standard:t('恢复默认')}));
const fonts = computed(()=>({default:t('默认'),system:t('系统字体'),reading:t('衬线字体'),studio:t('等宽字体')}));
const palettes = computed(()=>({auto:t('自动'),vivid:t('鲜明'),muted:t('柔和'),distinct:t('色觉辅助')}));
function choose(key) {
  draft.value = parseAppearance({...PRESETS.standard,...PRESETS[key]});
}
function apply() {
  try {
    ++importId;
    const result = applyAppearance(draft.value);
    refreshTrackColors(app.currentSong, app.tracks);
    previous.value = loadPreviousAppearance();
    emit('apply',result);
    app.toast(t('外观已应用'),'ok');
  } catch { app.toast(t('请检查外观预设或本地存储空间'),'warn'); }
}
async function load(e) {
  const source = e.target.files[0];
  e.target.value='';
  if (!source) return;
  const requested = ++importId;
  try {
    if (source.size > 16384) throw new Error('size');
    const raw = await source.text();
    if (requested === importId) draft.value = parseAppearance(raw);
  } catch {
    if (requested === importId) app.toast(t('外观文件无效，已保留当前设置'),'warn');
  }
}
function save() {
  try {
    const preset = parseAppearance(draft.value);
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(preset,null,2)],{type:'application/json'}));
    a.download='FuFumidi-'+preset.theme+'.json';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  } catch { app.toast(t('请检查外观预设或本地存储空间'),'warn'); }
}
</script>
<template>
  <section class="profiles">
    <div><button v-for="(label,key) in choices" :key="key" class="btn sm" @click="choose(key)">{{ label }}</button></div>
    <article :style="{background:pal.bg0,color:pal.text,fontFamily:FONTS[draft.font] || 'system-ui',borderRadius:draft.radius+'px',
      fontSize:({standard:14,large:15,xlarge:17})[draft.size]*draft.scale+'px',borderColor:pal.border2}">
      <b>{{ t('预览') }} · {{ t('乐句助手') }}</b>
      <div v-for="(color,i) in (draft.colors.length ? draft.colors : [pal.accent,pal.accent2,pal.accent]) .slice(0,3)" :key="i"
           :style="{background:pal.card,padding:({compact:4,comfortable:8,relaxed:12})[draft.density]+'px'}">
        <span>{{ ['C4','G4','E5'][i] }}</span>
        <i v-for="j in 4" :key="j" :style="{background:color,width:8+((j*3+i)%4)*5+'%'}"></i>
      </div>
    </article>
    <div>
      <label>{{ t('主题') }}
        <select v-model="draft.theme" @change="draft.accent=''">
          <option v-if="draft.theme==='custom'" value="custom">{{ t('自定义') }}</option>
          <option v-for="th in THEMES" :key="th.id" :value="th.id">{{ t(th.name) }}</option>
        </select>
      </label>
      <select v-model="draft.mode" :aria-label="t('显示')"><option value="light">{{ t('浅色') }}</option><option value="dark">{{ t('深色') }}</option><option value="auto">{{ t('跟随系统') }}</option></select>
      <input type="color" :value="pal.accent" @input="draft.accent=$event.target.value" :aria-label="t('强调色')" />
    </div>
    <div>
      <select v-model="draft.font" :aria-label="t('字体')"><option v-for="(label,key) in fonts" :key="key" :value="key">{{ label }}</option></select>
      <select v-model="draft.size" :aria-label="t('字号')"><option value="standard">{{ t('标准') }}</option><option value="large">{{ t('大') }}</option><option value="xlarge">{{ t('特大') }}</option></select>
      <select v-model="draft.density" :aria-label="t('密度')"><option value="compact">{{ t('紧凑') }}</option><option value="comfortable">{{ t('舒适') }}</option><option value="relaxed">{{ t('宽松') }}</option></select>
      <label><input v-model="draft.reduce" type="checkbox" /> {{ t('减少动态效果') }}</label>
    </div>
    <div>
      <b>{{ t('声部色板') }}</b>
      <button v-for="(label,key) in palettes" :key="key" class="btn sm" @click="draft.colors=PALETTES[key].slice()">{{ label }}</button>
    </div>
    <div v-if="draft.colors.length">
      <input v-for="(_,i) in draft.colors" :key="i" type="color" v-model="draft.colors[i]" :aria-label="t('音轨')+' '+(i+1)" />
    </div>
    <small>{{ t('仅预览，应用后生效。预设包含显示参数，不包含壁纸、文件路径和语言。') }}</small>
    <div>
      <button class="btn sm primary" @click="apply">{{ t('应用外观') }}</button>
      <button v-if="previous" class="btn sm" @click="draft=previous; apply()">{{ t('恢复上次外观') }}</button>
      <button class="btn sm" @click="file.click()">{{ t('导入预设') }}</button>
      <input ref="file" type="file" accept=".json" hidden @change="load" />
      <button class="btn sm" @click="save">{{ t('导出预设') }}</button>
    </div>
  </section>
</template>
<style scoped>
.profiles { display:grid; gap:var(--sp-3); margin-top:var(--sp-3); font-size:var(--fs-sm); }
.profiles div { display:flex; flex-wrap:wrap; gap:var(--sp-1); align-items:center; }
article { display:grid; gap:var(--sp-1); padding:var(--sp-3); border:1px solid; }
article span { font-variant-numeric:tabular-nums; }
article i { height:8px; border-radius:var(--r-sm); }
.profiles select { color:var(--text); background:var(--surface); border:1px solid var(--hairline); border-radius:var(--r-sm); padding:var(--sp-1); }
.profiles input[type=color] { width:30px; padding:1px; cursor:pointer; }
small { color:var(--text2); font-size:var(--fs-sm); }
@media (max-height: 720px) {
  .profiles { gap:var(--sp-2); margin-top:var(--sp-2); }
  .profiles article { padding:var(--sp-2); }
  .profiles > div:last-child { position:sticky; bottom:0; padding-block:var(--sp-2); background:var(--surface); border-top:1px solid var(--hairline); }
  .profiles :is(button,input,select) { scroll-margin-block:48px; }
}
</style>
