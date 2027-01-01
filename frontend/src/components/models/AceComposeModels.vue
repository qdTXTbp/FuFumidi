<script setup>
import AcePrecision from './AcePrecision.vue';
function openAceCredit() { window.fuBridge?.openExternal('https://acemusic.ai'); }
// 模型中心 · ACE Music V1 Flash 作曲组件下载卡。
// 编排复用作曲页的安装器（main/ace-install.js）：命令行 / Python 运行环境 / 模型三步，
// 主进程统一登记任务中心、支持取消与断点续装；本卡片只展示状态与触发。
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import Icon from '../Icon.vue';
import { useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';

const app = useAppStore();
const router = useRouter();
const toast = (m, type) => app.toast(m, type);
const bridge = window.fuBridge;

const status = ref(null);
const busy = ref(false);
const cancelling = ref(false);
const precision = ref('');
const source = ref('auto');
let timer = null;

const install = computed(() => (status.value && status.value.install) || null);
const running = computed(() => !!(install.value && install.value.running));
const ready = computed(() => !!(install.value && install.value.ready));
const online = computed(() => !!(status.value && status.value.found));
const STEP_LABEL = () => ({ cli: t('命令行'), runtime: t('Python 运行环境'), models: t('模型') });
const comps = computed(() => {
  const ins = install.value || {};
  return [
    { key: 'cli', label: t('命令行'), ok: !!(ins.cli && ins.cli.ready), hint: (ins.cli && ins.cli.path) || t('acemusic 命令行') },
    { key: 'runtime', label: t('Python 运行环境'), ok: !!(ins.runtime && ins.runtime.ready), hint: (ins.runtime && (ins.runtime.external ? t('使用本机已有环境') : ins.runtime.dir)) || '' },
    { key: 'models', label: t('模型'), ok: !!(ins.models && ins.models.ready), hint: (ins.models && ins.models.dir) || '' },
  ];
});
const missingText = computed(() => {
  const needs = (install.value && install.value.needs) || [];
  return needs.map((n) => STEP_LABEL()[n] || n).join('、');
});
const stepLabel = computed(() => {
  const ins = install.value || {};
  const key = ins.step ? (STEP_LABEL()[ins.step] || ins.step) : '';
  return key || t('正在准备安装…');
});
const progressPct = computed(() => Math.max(0, Math.min(100, Math.round(Number(install.value && install.value.percent) || 0))));

async function refresh() {
  if (!bridge || !bridge.ace) return;
  try { status.value = await bridge.ace.status(); } catch (e) { /* 状态刷新失败，下一轮再试 */ }
  schedule();
}
function schedule() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!bridge || !bridge.ace) return;
  timer = setTimeout(refresh, running.value || busy.value || cancelling.value ? 1500 : 15000);
}
async function startInstall() {
  if (!bridge || !bridge.ace || busy.value || running.value) return;
  busy.value = true;
  try {
    const r = await bridge.ace.install({ source: source.value, precision: precision.value || install.value?.precision || 'auto' });
    if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
    if (r.already) toast(t('ACE Music 组件已就绪'));
    else toast(t('已开始安装 ACE Music，可在任务中心查看进度'));
    await refresh();
  } finally { busy.value = false; }
}
async function cancelInstall() {
  if (!bridge || !bridge.ace || cancelling.value) return;
  cancelling.value = true;
  try {
    const r = await bridge.ace.installCancel();
    if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
    toast(t('已请求取消安装'));
    await refresh();
  } finally { cancelling.value = false; }
}
function goCompose() {
  router.push({ path: '/transcode', query: { tab: 'compose' } });
}
function errorText(r) {
  const code = r && r.code;
  if (code === 'ACE_DISK_FULL') return t('磁盘空间不足');
  if (code === 'ACE_CANCELLED') return t('已取消安装');
  if (code === 'ACE_INSTALL_UNSUPPORTED') return t('当前平台没有可用的 ACE Music 预编译命令行，请手动安装');
  return (r && r.error) || t('操作失败');
}
onMounted(refresh);
onBeforeUnmount(() => { if (timer) clearTimeout(timer); });
</script>

<template>
  <div class="acec-page">
    <div class="acec-card" :class="{ ready }">
      <div class="acec-head">
        <div class="acec-badge"><Icon name="spark" :size="18" /></div>
        <div class="acec-title">
          <strong><a href="https://acemusic.ai" style="color:inherit;text-decoration:underline" @click.prevent="openAceCredit">ACE Music</a> V1 Flash</strong>
          <span class="acec-sub">{{ t('整曲作曲模型 · 写词成歌，支持翻唱与重编') }}</span>
        </div>
        <span v-if="online" class="acec-pill on">{{ t('服务运行中') }}</span>
        <span v-else-if="ready" class="acec-pill ok"><Icon name="check" :size="12" />{{ t('已就绪') }}</span>
        <span v-else-if="running" class="acec-pill run">{{ t('安装中…') }}</span>
        <span v-else class="acec-pill"><Icon name="download" :size="12" />{{ t('待安装') }}</span>
      </div>

      <div class="acec-comps">
        <div v-for="(c, idx) in comps" :key="c.key" class="acec-comp" :class="{ ok: c.ok }" :style="{ '--fu-i': idx }">
          <Icon :name="c.ok ? 'installed' : 'download'" :size="14" />
          <div class="acec-comp-txt">
            <b>{{ c.label }}</b>
            <span class="acec-path" :title="c.hint">{{ c.hint || (c.ok ? '' : t('待下载')) }}</span>
          </div>
        </div>
      </div>

      <AcePrecision v-model="precision" :info="install" :disabled="running || busy" />
      <p v-if="!ready && missingText" class="acec-need">{{ t('待安装') }}：{{ missingText }}</p>

      <p v-if="install && install.dirs" class="acec-hint acec-ellipsis" :title="install.dirs.models">{{ t('安装位置') }}：{{ install.dirs.models }}</p>

      <div v-if="running" class="acec-progress">
        <div class="acec-bar"><i :style="{ width: progressPct + '%' }"></i></div>
        <span class="acec-step">{{ stepLabel }} · {{ progressPct }}%</span>
        <span v-if="install && install.text" class="acec-step-text" :title="install.text">{{ install.text }}</span>
        <button class="btn sm ghost" :disabled="cancelling" @click="cancelInstall">{{ cancelling ? t('正在请求…') : t('取消安装') }}</button>
      </div>
      <p v-else-if="install && install.error" class="acec-err">{{ install.error }}</p>

      <div v-if="!running && (!ready || (precision && precision !== install?.precision))" class="acec-actions">
        <select v-model="source" class="acec-select" :aria-label="t('模型下载源')">
          <option value="auto">{{ t('自动选择源') }}</option>
          <option value="cnb">CNB</option>
          <option value="modelscope">{{ t('国内源 ModelScope') }}</option>
          <option value="huggingface">{{ t('国外源 Hugging Face') }}</option>
        </select>
        <button class="btn primary" :disabled="busy" @click="startInstall">
          {{ busy ? t('正在启动安装…') : (ready ? t('应用精度') : install?.cli?.ready ? t('继续安装') : t('一键安装')) }}
        </button>
      </div>
      <div v-else-if="ready" class="acec-actions">
        <span class="acec-okline"><Icon name="check" :size="14" />{{ t('组件已就绪，去作曲页启动服务即可写歌') }}</span>
        <button class="btn primary" @click="goCompose">{{ t('去作曲') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.acec-page { padding: var(--sp-3) var(--sp-4) var(--sp-6); overflow: auto; }
.acec-card { border: 1px solid var(--hairline); background: var(--surface); border-radius: var(--r-lg); padding: var(--sp-4) var(--sp-5); display: flex; flex-direction: column; gap: var(--sp-3); max-width: 1024px; margin: 0 auto;
  transition: border-color var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)),
              box-shadow var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease));
  animation: fu-reveal-up var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)) backwards; }
.acec-card.ready { border-color: color-mix(in srgb, var(--t-ok) 45%, var(--hairline)); }
.acec-head { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; }
.acec-badge { width: 40px; height: 40px; border-radius: var(--r-md); background: var(--accent-grad); color: var(--on-accent); display: grid; place-items: center; flex: none; }
.acec-badge svg { transition: transform var(--spring-dur-base, var(--dur-base)) var(--spring-ease-bouncy, var(--ease-emphasized)); }
.acec-card:hover .acec-badge svg { transform: scale(1.12) rotate(-4deg); }
.acec-title { display: flex; flex-direction: column; gap: 2px; min-width: 0; margin-right: auto; }
.acec-title strong { font-size: var(--fs-lg); }
.acec-sub { color: var(--text2); font-size: var(--fs-sm); }
.acec-pill { display: inline-flex; align-items: center; gap: var(--sp-1); border: 1px solid var(--hairline); border-radius: var(--r-pill); padding: 3px 10px; font-size: var(--fs-xs); color: var(--text2); flex: none;
  animation: fu-pop-in var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-bouncy, var(--ease-emphasized)) backwards;
  transition: color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)),
              border-color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)),
              background-color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)); }
.acec-pill.ok { color: var(--t-ok); border-color: color-mix(in srgb, var(--t-ok) 45%, var(--hairline)); }
.acec-pill.run { color: var(--accent); border-color: var(--accent); }
.acec-pill.on { color: var(--accent); border-color: var(--accent); }
.acec-comps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--sp-2); }
.acec-comp { display: flex; align-items: flex-start; gap: var(--sp-2); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: var(--sp-2) var(--sp-3); background: var(--surface); min-width: 0; color: var(--text2);
  animation: fu-reveal-up var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)) backwards;
  animation-delay: calc(var(--fu-i, 0) * 55ms);
  transition: border-color var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)),
              color var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)),
              box-shadow var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)),
              transform var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)); }
.acec-comp:hover { transform: translate3d(0, -2px, 0); box-shadow: var(--sh-1); }
.acec-comp.ok { color: var(--t-ok); border-color: color-mix(in srgb, var(--t-ok) 30%, var(--hairline)); }
.acec-comp svg { flex: none; transition: transform var(--spring-dur-base, var(--dur-base)) var(--spring-ease-bouncy, var(--ease-emphasized)); }
.acec-comp:hover svg { transform: scale(1.12) rotate(-4deg); }
.acec-comp-txt { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.acec-comp-txt b { font-size: var(--fs-sm); color: var(--text); }
.acec-path { font-size: var(--fs-xs); color: var(--text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.acec-need { margin: 0; font-size: var(--fs-sm); color: var(--text); animation: fu-reveal-up var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-base, var(--ease)) backwards; }
.acec-hint { margin: 0; font-size: var(--fs-xs); color: var(--text3); }
.acec-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.acec-progress { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; animation: fu-reveal-up var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-base, var(--ease)) backwards; }
.acec-bar { flex: 1 1 220px; height: 6px; border-radius: var(--r-pill); background: var(--surface-soft); overflow: hidden; min-width: 160px; }
.acec-bar i { display: block; height: 100%; border-radius: inherit; background: var(--accent-grad); position: relative;
  transition: width var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)); }
.acec-bar i::after { content: ''; position: absolute; inset: 0; background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--on-accent) 45%, transparent), transparent); background-size: 200% 100%; animation: fu-shimmer 1.4s linear infinite; }
.acec-step { font-size: var(--fs-sm); color: var(--text); flex: none; font-variant-numeric: tabular-nums; }
.acec-step-text { font-size: var(--fs-xs); color: var(--text3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40%; }
.acec-err { margin: 0; font-size: var(--fs-sm); color: var(--t-err); animation: fu-reveal-up var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-base, var(--ease)) backwards; }
.acec-actions { border-top:1px solid var(--hairline);padding-top:14px;justify-content:flex-end;display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; animation: fu-reveal-up var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-base, var(--ease)) backwards; }
.acec-select { border: 1px solid var(--hairline); background: var(--surface); color: var(--text); border-radius: var(--r-md); padding: 7px 10px; font-size: var(--fs-sm); }
.acec-okline { display: inline-flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--text2); margin-right: auto; }
@media (max-width: 900px) { .acec-comps { grid-template-columns: 1fr; } }
</style>
