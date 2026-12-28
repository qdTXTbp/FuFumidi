<script setup>
import { computed, onActivated, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import VoiceSources from './VoiceSources.vue';
import sources from '../../core/voice_sources.json';
import Icon from '../Icon.vue';
import { t } from '../../core/i18n.js';
import { useAppStore } from '../../stores/app';

const props = defineProps({ models: Array, progress: Object });
const emit = defineEmits(['download', 'cancel']);
const bridge = window.fuBridge;
const router=useRouter();
const engine=ref(null);
const sourceRows=computed(()=>sources.gpt.map(row=>({...row,license:row.license?t(row.license):''})));
const packsFor=row=>(row.packs||[]).map(id=>props.models.find(m=>m.id===id)).filter(Boolean);
function speak(key='') {
  router.push({path:'/views',query:{tab:'dialogue',voice:key||undefined}});
}
function goPack(id) {
  const voice=roles.value.find(v=>v.pack===id);
  if (voice) speak(voice.key);
  else scan();
}
const app = useAppStore();
const profiles = ref({});
const roles = ref([]);
const busy = ref(false);
const exporting = ref(false);
const version = ref('v5turbo');
const filter = ref('');
const labels = { v2:'V2', v2Pro:'V2 Pro', v2ProPlus:'V2 Pro Plus', v4:'V4', v5turbo:'V5 Turbo', v5dev:'V5 Dev' };
const matched = computed(() => roles.value.filter(v =>
  [v.name, v.source, v.version, v.author, v.language].join(' ').toLowerCase().includes(filter.value.toLowerCase().trim())));
const selected = computed(() => (profiles.value[version.value] || []).map(id => props.models.find(m=>m.id===id)).filter(Boolean));
const missing = computed(() => selected.value.filter(m=>!m.exists));
const active = computed(() => selected.value.filter(m=>props.progress[m.id]?.active));
const bytes = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : Math.ceil(n/1e6) + ' MB';
async function scan(choose = false) {
  if (!bridge?.gptVoices || busy.value) return;
  busy.value = true;
  try {
    const r = await bridge.gptVoices(choose);
    if (r?.canceled) return;
    if (!r?.voices) throw new Error(r?.error || t('读取失败'));
    roles.value = r.voices;
    engine.value = r.runtime;
    profiles.value = r.profiles;
  } catch (e) { app.toast(t(e.message), 'warn'); }
  finally { busy.value = false; }
}
async function reveal(key) {
  try { if (await bridge.gptReveal(key)) return; } catch {}
  app.toast(t('请刷新角色列表'), 'warn');
}
async function exportFiles() {
  if (exporting.value || missing.value.length) return;
  exporting.value = true;
  try {
    const r = await bridge.gptExport(version.value);
    if (!r?.ok && !r?.canceled) app.toast(t(r?.error || '导出失败'), 'warn');
    else if (r?.ok) app.toast(t('导出成功'), 'ok');
  } finally { exporting.value = false; }
}
function install() {
  if (active.value.length) active.value.forEach(m=>emit('cancel',m.id));
  else missing.value.forEach(m=>emit('download',m));
}
onMounted(() => scan());
onActivated(() => scan());
watch(()=>props.models.map(m=>m.exists?m.id:'').join(','),()=>scan());
</script>

<template>
  <section class="gsv">
    <div class="line">
      <strong>{{t('本机角色')}} · {{roles.length}}</strong>
      <button type="button" class="btn sm primary" @click="speak()"><Icon name="dialogue" :size="14"/>{{t('台词合成')}}</button>
      <input v-if="roles.length > 3" class="gsv-search" type="search" v-model="filter" :placeholder="t('搜索角色')" :aria-label="t('搜索角色')">
      <div class="spacer"></div>
      <button class="btn sm" @click="scan(true)" data-mcp-sensitive :disabled="busy"><Icon name="folder" :size="14"/>{{t('选择 Fabric 目录')}}</button>
      <button class="icon-btn" :title="t('刷新')" :aria-label="t('刷新')" @click="scan()" :disabled="busy"><Icon name="refresh" :size="14"/></button>
    </div>
    <div class="gsv-roles" v-if="matched.length">
      <details v-for="v in matched" :key="v.key">
        <summary>
          <span class="gsv-avatar">{{v.name.slice(0,1)}}</span>
          <span class="gsv-id"><b :title="v.name">{{v.name}}</b>
          <small>{{[v.source,labels[v.version]||v.version,v.lora?'LoRA':'',v.language].filter(Boolean).join(' · ')}}</small></span>
          <span class="warning" v-if="v.missing.length">{{ t('缺失') }} {{ v.missing.join(' / ') }}</span>
          <Icon v-else name="chevron" :size="13"/>
        </summary>
        <div class="gsv-meta">
          <span>{{[v.author,bytes(v.bytes)].filter(Boolean).join(' · ')}}</span>
          <button v-if="v.usable" class="btn sm" @click="speak(v.key)">{{t('合成台词')}}</button>
          <button class="btn sm ghost" @click="reveal(v.key)">{{t('打开目录')}}</button>
        </div>
        <p>{{v.license ? t(v.license) : t('请核对角色包授权')}}</p>
      </details>
    </div>
    <small v-else-if="!busy">{{ filter ? t('无匹配结果') : t('未发现本机角色') }}</small>
    <div class="gsv-download">
      <div class="line">
        <strong>{{t('语音合成组件')}}</strong>
        <select v-model="version" :aria-label="t('模型版本')" :disabled="exporting">
          <option v-for="(label,key) in labels" :key="key" :value="key">{{label}}</option>
        </select>
        <button class="btn sm ghost" @click="bridge.openExternal('https://huggingface.co/lj1995/GPT-SoVITS')">{{t('来源与许可')}}</button>
        <div class="spacer"></div>
        <button v-if="active.length || missing.length" class="btn sm primary" @click="install">
          {{ active.length ? t('取消下载') : t('补齐组件') + ' · ' + bytes(missing.reduce((n,m)=>n + m.downloadBytes,0)) }}
        </button>
        <button v-else class="btn sm primary" :disabled="!selected.length||exporting" @click="exportFiles">
          {{ exporting ? t('导出中') : t('导出模型目录') }}
        </button>
      </div>
      <div class="line tags">
        <span v-for="item in selected" :key="item.id" :class="{ready:item.exists}">
          {{item.name}} · {{item.exists?t('已安装'):t('缺失')}}
        </span>
      </div>
      <div class="line">
        <small>{{engine?.available?'Fabric · '+engine.device.toUpperCase():t('未连接语音引擎')}}</small>
        <button v-if="!engine?.available" class="btn sm ghost" @click="bridge?.openExternal('https://github.com/Turing-Mirror/GPT-SoVITS-Fabric')">{{t('获取引擎')}}</button>
      </div>
    </div>
    <div class="line"><strong>{{t('角色来源')}} · {{sources.gpt.length}}</strong><small>{{t('仅下载权重，需自备获授权的参考音。')}}</small></div>
    <VoiceSources :rows="sourceRows">
      <template #default="{row}">
        <template v-for="m in packsFor(row)" :key="m.id">
          <button v-if="progress[m.id]?.active" class="btn sm" @click="emit('cancel',m.id)">{{t('取消')}} · {{progress[m.id].percent}}%</button>
          <button v-else-if="m.exists" class="btn sm" @click="goPack(m.id)">{{ row.packs.length>1 ? m.name : t('合成台词') }}</button>
          <button v-else class="btn sm" @click="emit('download',m)" :title="m.name+' · '+bytes(m.downloadBytes)">
            <Icon name="download" :size="13"/>{{ row.packs.length>1 ? m.name : progress[m.id]?.error ? t('重试') : bytes(m.downloadBytes) }}
          </button>
          <span v-if="progress[m.id]?.error" class="warning" role="alert">{{progress[m.id].error}}</span>
        </template>
      </template>
    </VoiceSources>
  </section>
</template>

<style scoped>
.gsv { display:grid; min-width:0; gap:var(--sp-2); margin:var(--sp-3) 0; }
.line, summary, .gsv-meta { display:flex; align-items:center; gap:var(--sp-2); }
.line, .gsv-meta { flex-wrap:wrap; }
.line strong { font-size:var(--fs-sm); }
.spacer { flex:1; }
.gsv-search, select { border:1px solid var(--hairline); border-radius:var(--r-md); padding:6px 10px; background:var(--surface); color:var(--text); font-size:var(--fs-sm); max-width:100%; }
.gsv-search { width:160px; }
.gsv-roles { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr)); gap:var(--sp-2); max-height:260px; overflow:auto; align-items:start; }
.gsv-roles details, .gsv-download { background:var(--surface); border:1px solid var(--hairline); border-radius:var(--r-lg); }
summary { cursor:pointer; padding:11px; }
summary::marker { content:''; }
.gsv-id,.gsv-id b,.gsv-id small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block; min-width:0; }
.gsv-id { flex:1; font-size:var(--fs-sm); }
.gsv-avatar { width:34px; height:34px; display:grid; place-items:center; font-weight:600; background:color-mix(in srgb,var(--accent) 12%,var(--surface)); color:var(--accent); border-radius:50%; }
.gsv-meta, .gsv p { flex-wrap:wrap; justify-content:space-between; margin:0 12px 10px; font-size:var(--fs-xs); overflow-wrap:anywhere; }
.gsv-download { padding:var(--sp-3); }
small, .gsv p { color:var(--text2); font-size:var(--fs-xs); }
.tags { margin:8px 0; font-size:var(--fs-xs); }
.tags span { border-radius:var(--r-sm); padding:4px 7px; background:var(--surface-soft); color:var(--text2); }
.tags span.ready { color:var(--success); }
.warning { color:var(--error); font-size:var(--fs-xs); }
</style>
