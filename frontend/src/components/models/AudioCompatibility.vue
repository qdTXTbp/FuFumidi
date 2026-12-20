<script setup>
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { t } from '../../core/i18n.js';
import { audioFormats, platforms, platformState, states } from '../../core/audio_compatibility750.js';
import Icon from '../Icon.vue';

const emit = defineEmits(['catalog']);
const router = useRouter();
const plugin = window.fuBridge?.plugin;
const os = navigator.userAgentData?.platform || navigator.platform || '';
const localPlatform = /win/i.test(os) ? 'Windows' : /mac/i.test(os) ? 'macOS' : /linux/i.test(os) ? 'Linux' : '';
const platform = ref(localPlatform || 'Windows');
const search = ref('');
const filter = ref('');
const host = ref(null);
const pending = ref(false);
const actions = {
  edit: ['打开工作台', '/views', 'edit'],
  midi: ['编辑与导出 MIDI', '/views', 'edit'],
  wav: ['转换与导出 WAV', '/transcode', 'convert'],
  daw: ['导出 DAWproject', '/transcode', 'convert'],
  singer: ['调教', '/transcode', 'singer'],
  cover: ['翻唱', '/transcode', 'cover'],
  sf: ['音色工坊', '/resources', 'soundfonts'],
  voices: ['声库 · DiffSinger', 'catalog', 'ds'],
  rvc: ['RVC 模型', 'catalog', 'rvc'],
  sources: ['更多音源', 'catalog', 'sources'],
};
function go(id) {
  const [, path, tab] = actions[id];
  if (path === 'catalog') emit('catalog', tab);
  else router.push({ path, query: { tab } });
}
const rows = computed(() => {
  const words = search.value.toLowerCase().trim().split(/\s+/);
  return audioFormats.map(item => ({
    ...item, status: platformState(item, platform.value), text: t(item.note),
  })).filter(item => (!filter.value || item.status === filter.value) &&
    words.every(word => [item.name, item.text, t(states[item.status]), item.host && 'python pedalboard soundfile numpy']
      .join(' ').toLowerCase().includes(word)));
});

// No scanning, process launch or filesystem access on page load. The existing
// IPC dialog selects a local interpreter and checks it before saving the choice.
async function inspectHost(pick) {
  if (pending.value || !plugin) return;
  pending.value = true;
  try {
    if (pick) {
      const result = await plugin.pickPython();
      if (result?.canceled) return;
      if (!result?.ok) throw new Error(result?.error || t('宿主不可用'));
    }
    const result = await plugin.status();
    host.value = { ok: !!result.ok, interpreter: result.hostPython, error: result.error, files: result.plugins?.length || 0 };
  } catch (error) { host.value = { ok: false, error: error.message || t('宿主不可用') }; }
  finally { pending.value = false; }
}
</script>

<template>
  <div class="compat">
    <div class="filters">
      <label class="search"><Icon name="search" :size="14" />
        <input v-model="search" type="search" :aria-label="t('搜索格式、插件或依赖')" :placeholder="t('搜索格式、插件或依赖')">
      </label>
      <select v-model="platform" class="select-input" :aria-label="t('目标平台')">
        <option v-for="name in platforms" :key="name" :value="name">{{ name }}</option>
      </select>
      <select v-model="filter" class="select-input" :aria-label="t('全部状态')">
        <option value="">{{ t('全部状态') }}</option>
        <option v-for="(text, value) in states" :key="value" :value="value">{{ t(text) }}</option>
      </select>
      <span aria-live="polite">{{ rows.length }} / {{ audioFormats.length }}</span>
    </div>
    <p>{{ t('按桌面版入口说明可用范围。切换平台只改变参考信息，不代表已安装依赖或通过实机验证。') }}</p>
    <p>{{ t('交换前保存工程。乐器发送 MIDI，声音发送 WAV，外部处理完成后在工作台添加音频。') }}</p>
    <article v-for="row in rows" :key="row.name" class="capability">
      <div class="name"><h3>{{ row.name }}</h3><span class="state" :class="row.status">{{ t(states[row.status]) }}</span></div>
      <div class="scope">
        <p>{{ row.text }}</p>
        <div v-if="row.host && row.status === 'offline'" class="host">
          <p>{{ t('需要可信的 Python 宿主和 pedalboard、numpy、soundfile。检查仅验证宿主依赖，不加载效果器。') }}</p>
          <div v-if="plugin && localPlatform === platform" class="buttons">
            <button class="btn sm" :disabled="pending" @click="inspectHost(false)">{{ pending ? t('检查中…') : t('检查宿主') }}</button>
            <button class="btn sm ghost" :disabled="pending" @click="inspectHost(true)">{{ t('选择可信 Python 宿主') }}</button>
          </div>
          <small v-else>{{ t('请在对应平台的桌面版检查本机宿主。') }}</small>
          <div v-if="host" role="status" class="result">
            <strong>{{ host.ok ? t('宿主就绪') : t('宿主不可用') }}</strong>
            <span v-if="host.interpreter">{{ host.interpreter }}</span>
            <span v-if="host.ok">{{ t('已发现的 VST3 文件') }} · {{ host.files }}</span>
            <span v-else>{{ host.error }}</span>
          </div>
        </div>
      </div>
      <div class="buttons">
        <button v-for="id in [row.action, row.secondary].filter(Boolean)" :key="id"
                class="btn sm" @click="go(id)">{{ t(actions[id][0]) }}</button>
      </div>
    </article>
    <button v-if="!rows.length" class="btn sm" @click="search = ''; filter = ''">{{ t('清除筛选') }}</button>
  </div>
</template>

<style scoped>
.compat,.scope,.host,.result { display: grid; gap: var(--sp-2); min-width: 0; }
.compat { color: var(--steel); font-size: var(--fs-sm); }
.filters,.search,.buttons,.name { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; flex-wrap: wrap; }
.search { flex: 1 1 250px; padding-inline: var(--sp-3); border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); }
.search:focus-within { border-color: var(--brand-coral); }
.search input { flex: 1; min-width: 0; height: 32px; border: none; outline: none; color: var(--ink); background: transparent; }
.capability { display: grid; grid-template-columns: minmax(140px, 1fr) minmax(200px, 3fr) minmax(140px, 1fr); gap: var(--sp-3); border-top: 1px solid var(--hairline); padding: var(--sp-3) 0; align-items: start; }
h3,p { margin: 0; line-height: 1.6; overflow-wrap: anywhere; }
h3 { font-size: var(--fs-md); color: var(--ink); }
.state { border-radius: var(--r-sm); padding: 2px 6px; background: var(--surface-soft); font-size: var(--fs-xs); }
.supported { color: var(--t-ok, var(--ink)); }
.offline { color: var(--brand-coral); }
.external { color: var(--t-warn); }
.host { background: var(--surface-soft); border-radius: var(--r-md); padding: var(--sp-3); overflow-wrap: anywhere; }
.result { gap: 3px; }
.buttons .btn { max-width: 100%; white-space: normal; height: auto; min-height: 30px; }
@media (max-width: 1080px) { .capability { grid-template-columns: 1fr; } }
</style>
