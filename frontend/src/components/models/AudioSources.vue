<script setup>
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { t } from '../../core/i18n.js';
import { audioSources } from '../../core/audio_sources750.js';
import { useSingerStore } from '../../stores/singer';
import { useDiffsingerStore } from '../../stores/diffsinger';
import { useAppStore } from '../../stores/app';
import Icon from '../Icon.vue';

const app = useAppStore();
const router = useRouter();
const bridge = window.fuBridge;
const search = ref('');
const group = ref('');
const busy = ref('');
const imported = ref(null);
const error = ref('');
const groups = computed(() => [
  ['', t('全部')], ['sf', 'SoundFont'], ['utau', 'UTAU'], ['ds', 'DiffSinger'],
  ['vocoder', t('声码器')], ['rvc', 'RVC'],
]);
const visible = computed(() => {
  const words = search.value.trim().toLowerCase().split(/\s+/);
  return audioSources.filter(item => {
    if (group.value && item.kind !== group.value) return false;
    const text = [item.name, item.format, item.author, item.family, t(item.family),
      item.kind === 'sf' ? 'soundfont' : '', item.note && t(item.note)].join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });
});

async function official(item) {
  try {
    const result = await bridge.openExternal(item.url);
    if (result?.ok === false) throw new Error(result.error || t('加载失败'));
  } catch (err) { app.toast(err.message || t('加载失败'), 'warn'); }
}
async function importRvc() {
  const picked = await bridge.rvcPickFiles();
  if (picked?.canceled) return picked;
  if (picked?.error) throw new Error(picked.error);
  const files = picked?.files || [];
  const weights = files.filter(path => /\.pth?$/i.test(path));
  const indexes = files.filter(path => /\.index$/i.test(path));
  if (weights.length !== 1 || indexes.length > 1) throw new Error(t('请选择一份 .pth 或 .pt 权重，最多搭配一份 .index 索引。'));
  const model = weights[0];
  const index = indexes[0];
  const config = files.find(path => /\.ya?ml$/i.test(path));
  const name = model.split(/[\\/]/).pop().replace(/\.pth?$/i, '');
  return bridge.rvcImportFiles({ model, index, config }, { name });
}
async function importLocal(item) {
  if (busy.value) return;
  error.value = '';
  busy.value = item.name;
  try {
    let result;
    if (item.kind === 'sf') result = await bridge.sfWorkshop.import();
    else if (item.kind === 'rvc') result = await importRvc();
    else if (item.kind === 'utau') result = await bridge.utauImportVoicebankZip();
    else result = await bridge.diffsingerImportVoicebankZip();
    if (result?.canceled) return;
    if (!result?.ok) throw new Error(result?.error || t('导入失败'));
    const kind = result.kind === 'vocoder' ? 'vocoder' : result.kind === 'voicebank' ? 'ds' : item.kind;
    imported.value = { kind, name: result.model?.name || result.name || item.format };
    if (kind === 'ds' || kind === 'vocoder') await useDiffsingerStore().refreshImport(result);
    if (kind === 'ds' || kind === 'utau') await useSingerStore().loadBanks();
    app.toast(t('已导入') + ' · ' + imported.value.name, 'ok');
  } catch (err) {
    error.value = err.message || t('导入失败');
    app.toast(error.value, 'warn');
  } finally { busy.value = ''; }
}
function goTo(kind) {
  if (kind === 'rvc') return router.push({ path: '/resources', query: { tab: 'model', m: 'rvc' } });
  if (kind === 'sf') return router.push({ path: '/resources', query: { tab: 'soundfonts' } });
  app.setView('banks');
}
</script>

<template>
  <section class="audio-sources">
    <div class="source-bar">
      <label class="source-search"><Icon name="search" :size="15" />
        <input v-model="search" type="search" :placeholder="t('搜索乐器、模型、作者或格式')" :aria-label="t('搜索乐器、模型、作者或格式')">
      </label>
      <button v-for="[id, label] in groups" :key="id" class="btn sm" :class="{ primary: group === id }"
              :aria-pressed="group === id" @click="group = id">{{ label }}</button>
      <span aria-live="polite">{{ visible.length }} / {{ audioSources.length }}</span>
    </div>
    <p>{{ t('从作者页面核对许可并下载。仅导入可信文件，导入后再到对应页面启用或试听。') }}</p>
    <p v-if="!group || group === 'sf'">{{ t('在 FreePats 页面找到同名条目，选择 SF2 行并解压。单乐器音色不覆盖全部 GM 乐器。') }}</p>
    <div v-if="imported" class="receipt" role="status">
      <span>{{ t('已导入') }} · {{ imported.name }}</span>
      <button class="btn sm primary" @click="goTo(imported.kind)">
        {{ imported.kind === 'sf' ? t('音色工坊') : imported.kind === 'rvc' ? t('RVC 模型') : t('声库管理') }}
      </button>
    </div>
    <p v-if="error" class="issue" role="alert">{{ error }}</p>
    <div class="source-grid">
      <article v-for="item in visible" :key="item.name" class="card source-item">
        <div class="meta"><strong>{{ t(item.family) }}</strong><span>{{ item.format }}</span></div>
        <h3>{{ item.name }}</h3>
        <small>{{ item.author }}<template v-if="item.size"> · {{ item.size }}</template></small>
        <p v-if="item.note">{{ t(item.note) }}</p>
        <div class="source-actions">
          <button class="btn sm" :disabled="!bridge?.openExternal" @click="official(item)">{{ t('作者下载页') }}</button>
          <button class="btn sm ghost" :disabled="!bridge || !!busy" @click="importLocal(item)">
            {{ busy === item.name ? t('处理中…') : t('本地导入') }}
          </button>
        </div>
      </article>
    </div>
    <div v-if="!visible.length" class="receipt">
      <span>{{ t('没有匹配的模型') }}</span>
      <button class="btn sm" @click="group = ''; search = ''">{{ t('清除筛选') }}</button>
    </div>
  </section>
</template>

<style scoped>
.audio-sources { display: grid; gap: var(--sp-2); min-width: 0; }
.source-bar,.receipt,.source-actions,.meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
.source-search { display: flex; flex: 1 1 235px; min-width: 0; gap: var(--sp-2); align-items: center; padding: 0 var(--sp-3); border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); }
.source-search:focus-within { border-color: var(--brand-coral); }
.source-search input { flex: 1; min-width: 0; height: 32px; border: none; outline: 0; background: transparent; color: var(--ink); }
.source-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 248px), 1fr)); gap: var(--sp-3); margin-top: var(--sp-2); }
.source-item { min-width: 0; display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-4); }
h3,p { margin: 0; overflow-wrap: anywhere; }
h3 { color: var(--ink); font-size: var(--fs-md); }
p,.source-bar,small,.meta { font-size: var(--fs-sm); color: var(--steel); line-height: 1.55; }
.meta,.receipt { justify-content: space-between; }
.meta strong { color: var(--brand-coral); }
.source-actions { margin-top: auto; padding-top: var(--sp-2); }
.receipt { padding: var(--sp-3); background: var(--surface-soft); border-radius: var(--r-md); overflow-wrap: anywhere; }
.issue { color: var(--t-err); }
</style>
