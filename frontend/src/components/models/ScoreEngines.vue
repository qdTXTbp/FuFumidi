<script>
// Installations survive category switches. Keep the lock and last result
// outside the mounted card so reopening it cannot start a second installer.
import { reactive } from 'vue';
const engines = reactive([
  { id:'audiveris', name:'Audiveris', icon:'layers', probe:'status', install:'install' },
  { id:'homr', name:'homr', icon:'spark', probe:'homrStatus', install:'homrInstall' },
]);
</script>
<script setup>
import { computed, onActivated, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import Icon from '../Icon.vue';
import { useCreationStore } from '../../stores/creation.js';
import { t } from '../../core/i18n.js';

const router = useRouter();
const creation = useCreationStore();
const bridge = window.fuBridge;
const api = bridge?.omrEngine;
const desktop = typeof bridge?.scoreToMidi === 'function';
const busy = computed(() => engines.some(e => e.installing));
const ready = e => e.id === 'homr' ? e.info?.ready && !e.info.broken : e.info?.installed;
function open(id) {
  if (creation.opened) {
    creation.opened = false;
    void creation.saveLayout();
  }
  router.push({ path:'/transcode', query:{ tab:'score', engine:id } });
}
async function inspect(e) {
  if (!api?.[e.probe] || e.checking || e.installing) return;
  e.checking = true;
  e.error = '';
  try {
    const info = await api[e.probe]();
    if (!info || info.ok === false) throw Error(info?.error || t('检测失败'));
    e.info = info;
  } catch (err) {
    e.info = null;
    e.error = err.message || t('检测失败');
  } finally { e.checking = false; }
}
function refresh() { return Promise.all(engines.map(inspect)); }
onMounted(refresh);
onActivated(refresh);

async function install(e) {
  if (busy.value || e.checking || !e.info || ready(e) || !api?.[e.install]) return;
  e.installing = true;
  e.percent = 0;
  e.error = '';
  let off;
  try {
    off = api.onProgress?.(event => {
      const phase = event?.phase || '';
      if (e.id === 'homr' ? !phase.startsWith('homr-') : !['download','verify','extract'].includes(phase)) return;
      e.percent = Math.min(99, Math.max(0, Math.round(Number(event.percent) || 0)));
    });
    const result = await api[e.install]();
    if (!result || result.ok === false) throw Error(result?.error || t('安装失败'));
    e.info = result;
    if (!ready(e)) e.error = result.reason || t('安装失败');
  } catch (err) {
    e.error = err.message || t('安装失败');
  } finally {
    e.installing = false;
    off?.();
  }
}

const rows = computed(() => {
  const enter = id => ({ state:'ready', status:t('可用'), action:t('进入识谱'), run:() => open(id) });
  const unavailable = { state:'offline', status:t('桌面版不可用') };
  const builtin = { id:'classical', icon:'scan', name:t('内置识谱'), tag:t('通用 · 钢琴 · 单旋律'),
    ...(desktop ? enter('classical') : unavailable) };
  return [builtin, ...engines.map(e => {
    const homr = e.id === 'homr';
    const version = e.info?.version ? ' · v' + String(e.info.version).replace(/^v/i,'') : '';
    const tag = (homr ? t('独立环境') : t('印刷谱')) + version;
    const row = { id:e.id, name:e.name, icon:e.icon, tag, detail:e.info?.license };
    if (e.installing) return { ...row, state:'busy', status:t('安装中…')+' '+e.percent+'%', percent:e.percent };
    if (!desktop || !api?.[e.probe]) return { ...row, ...unavailable };
    if (e.checking) return { ...row, state:'busy', status:t('检测中…') };
    if (!e.info) return { ...row, state:'error', status:t('检测失败'), error:e.error, action:t('重试'), run:() => inspect(e) };
    if (ready(e)) return { ...row, ...enter(e.id) };
    const repair = e.info.installed || e.info.broken;
    const state = repair || e.error ? 'error' : 'missing';
    const status = repair ? (e.info.broken ? t('需要修复') : t('缺少权重')) : t('未安装');
    if (!api[e.install]) return { ...row, state, status:t('需外部安装') };
    const action = repair ? t('修复') : e.error ? t('重试') : homr ? t('单独安装') : t('安装');
    return { ...row, state, status, action, error:e.error, run:() => install(e), disabled:busy.value };
  })];
});
// 供模型中心侧边栏「识谱」计数与顶部已安装指标复用：按卡片实际条目统计。
function getStats() {
  return {
    total: rows.value.length,
    installed: rows.value.filter(r => r.state === 'ready').length,
  };
}
defineExpose({ refresh, getStats });
</script>

<template>
  <section class="score-engines" :aria-label="t('识谱引擎')">
    <article v-for="(row, idx) in rows" :key="row.id" :data-score-engine="row.id" :data-state="row.state" :style="{ '--fu-i': idx }">
      <div class="engine-name">
        <i><Icon :name="row.icon" :size="17"/></i>
        <div>
          <strong>{{ row.name }}</strong>
          <small :title="row.detail || row.tag">{{ row.tag }}</small>
        </div>
      </div>
      <div class="engine-actions">
        <span role="status">{{ row.status }}</span>
        <button v-if="row.run" type="button" class="btn sm" :disabled="row.disabled"
          :aria-label="row.action+' · '+row.name" @click="row.run">
          <Icon :name="row.state==='ready'?'forward':row.error?'refresh':'download'" :size="13"/>{{ row.action }}
        </button>
      </div>
      <small v-if="row.error" class="engine-error" role="alert" :title="row.error">{{ row.error }}</small>
      <progress v-if="row.percent!=null" :value="row.percent" max="100" :aria-label="row.name"></progress>
    </article>
  </section>
</template>
<style scoped>
.score-engines { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,236px),1fr)); gap:var(--sp-3); margin-bottom:var(--sp-3); }
article { position:relative; display:flex; flex-direction:column; min-width:0; gap:var(--sp-2); padding:var(--sp-3); overflow:hidden; border:1px solid var(--hairline); border-radius:var(--r-lg); background:var(--surface);
  animation: fu-reveal-up var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)) backwards;
  animation-delay: calc(var(--fu-i, 0) * 55ms);
  transition: border-color var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)),
              transform var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)),
              box-shadow var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)); }
article:focus-within,article:hover { border-color:color-mix(in srgb,var(--accent) 45%,var(--hairline)); transform: translate3d(0, -2px, 0); box-shadow: var(--sh-1); }
article[data-state=ready] { border-color: color-mix(in srgb, var(--t-ok) 28%, var(--hairline)); }
.engine-name,.engine-actions,.engine-actions span { display:flex; align-items:center; gap:var(--sp-2); }
.engine-name i { display:grid; place-items:center; flex:none; width:32px; height:32px; border-radius:var(--r-md); background:color-mix(in srgb,var(--accent) 10%,var(--surface)); color:var(--accent);
  transition: transform var(--spring-dur-base, var(--dur-base)) var(--spring-ease-bouncy, var(--ease-emphasized)), background-color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)); }
article:hover .engine-name i { transform: scale(1.1) rotate(-4deg); }
.engine-name div { display:grid; gap:2px; min-width:0; }
strong { color:var(--text); font-size:var(--fs-md); font-weight:600; }
small,.engine-actions { color:var(--text2); font-size:var(--fs-xs); font-variant-numeric:tabular-nums; }
small,strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.engine-actions { margin-top:auto; flex-wrap:wrap; justify-content:space-between; min-height:29px; }
.engine-actions span { gap:var(--sp-1); }
.engine-actions span:before { content:''; width:6px; height:6px; border-radius:50%; background:currentColor; flex:none; }
[data-state=ready] span { color:var(--t-ok); }
[data-state=error] span,.engine-error { color:var(--t-err); }
[data-state=busy] span,.engine-actions button { color:var(--accent); }
.engine-actions button { gap:var(--sp-1); }
progress { position:absolute; inset:auto 0 0; width:100%; height:3px; border:0; appearance:none; }
progress::-webkit-progress-bar { background:var(--surface-soft); }
progress::-webkit-progress-value { background:var(--accent); }
</style>
