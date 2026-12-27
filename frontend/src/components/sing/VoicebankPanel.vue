<script setup lang="ts">
import { computed, onActivated, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import Icon from '../Icon.vue';
import { t } from '../../core/i18n.js';
import { useDiffsingerStore } from '../../stores/diffsinger';
import { useSingerStore } from '../../stores/singer';
const router = useRouter();

const ds = useDiffsingerStore();
const singerStore = useSingerStore();

onActivated(() => { void singerStore.loadBanks(); });
onMounted(() => {
  void singerStore.loadBanks();
  void ds.loadStatus(true);
  void ds.loadVocoders();
  void ds.loadSpeakers();
});

const busy = ref(false);
const msg = ref('');

/* ---- 声库体检（P2-16）：装库时就把「能不能用」算清楚，别等渲染失败 ---- */
type ProbeCheck = { id: string; level: 'ok' | 'warn' | 'error'; text: string; fix?: string };
const probe = ref<{ dir: string; name: string; busy: boolean; error: string; checks: ProbeCheck[]; stats: any } | null>(null);

async function runProbe(b: any) {
  const bridge = (window as any).fuBridge;
  if (!bridge || typeof bridge.probeVoicebank !== 'function') {
    msg.value = t('当前环境不支持声库体检（请使用桌面版）');
    return;
  }
  probe.value = { dir: b.dir, name: b.name, busy: true, error: '', checks: [], stats: null };
  try {
    const r = await bridge.probeVoicebank({ voicebank: b.dir, engine: 'diffsinger', vocoder: ds.vocoderPick });
    if (!r || !r.ok) {
      if (probe.value) { probe.value.busy = false; probe.value.error = (r && r.error) || t('体检失败'); }
      return;
    }
    if (probe.value) {
      probe.value.busy = false;
      probe.value.checks = r.checks || [];
      probe.value.stats = r.stats || null;
    }
  } catch (e: any) {
    if (probe.value) { probe.value.busy = false; probe.value.error = String((e && e.message) || e); }
  }
}

const shown = computed(() => singerStore.banks);
/** 某个目录被哪些轨道用着（避免误删正在用的声库） */
const usedIn = (dir: string) => singerStore.bankInUse(dir);

async function refresh() { await singerStore.loadBanks(); }

async function run(fn: () => Promise<any>) {
  busy.value = true;
  msg.value = '';
  try { msg.value = (await fn()) || ''; }
  catch (e) { msg.value = String((e && (e as any).message) || e); }
  finally { busy.value = false; }
}

async function removeBank(dir: string) {
  const error = await ds.deleteVoicebank(dir);
  if (!error) await refresh();
  return error;
}
</script>

<template>
  <div class="vbp-page">
    <div class="vbp-head">
      <Icon name="box" :size="15" />
      <b>{{ t('声库管理') }}</b>
      <button class="btn primary" @click="router.push('/resources?tab=model&m=ds')">
        <Icon name="download" :size="12" /> {{ t('下载歌手') }}
      </button>
      <span class="sp" />
      <button class="btn" :disabled="busy" @click="run(refresh)">
        <Icon name="refresh" :size="12" /> {{ t('刷新') }}
      </button>
    </div>

    <Transition name="fade">
      <p v-if="msg" class="vbp-msg small">{{ msg }}</p>
    </Transition>

    <section class="vbp-card vbp-card-in" style="--i: 0" data-guide="banks-installed">
      <div class="vbp-title">
        <Icon name="mic" :size="13" /> {{ t('已装声库') }}
        <span class="sp" />
        <span class="muted">DiffSinger · {{ shown.length }}</span>
      </div>

      <p v-if="!shown.length" class="muted small">{{ t('还没有声库。') }}</p>
      <ul v-else class="vbp-list">
        <li v-for="(b, i) in shown" :key="b.engine + b.dir" class="vbp-row" :style="{ '--i': i }">
          <span class="tag e-diffsinger">DS</span>
          <span class="nm">{{ b.name }}</span>
          <span class="dir muted small" :title="b.dir">{{ b.dir }}</span>
          <span v-if="usedIn(b.dir)" class="inuse">{{ t('使用中') }}</span>
          <button class="btn" :disabled="probe && probe.busy"
                  @click="runProbe(b)"><Icon name="target" :size="12" /> {{ t('体检') }}</button>
          <button class="btn danger"
                  :disabled="busy || usedIn(b.dir)"
                  @click="run(() => removeBank(b.dir))"><Icon name="trash" :size="12" /> {{ t('删除') }}</button>
        </li>
      </ul>

      <!-- 体检结果：一行一条，error 红、warn 黄，附可执行建议 -->
      <Transition name="vbp-drop">
      <div v-if="probe" class="vbp-probe">
        <div class="vbp-probe-head">
          <b>{{ t('体检：') }}{{ probe.name }}</b>
          <span v-if="probe.busy" class="muted small">{{ t('检查中…') }}</span>
          <span class="sp" />
          <button class="btn" @click="probe = null"><Icon name="close" :size="12" /> {{ t('关闭') }}</button>
        </div>
        <p v-if="probe.error" class="edt-msg small bad">{{ probe.error }}</p>
        <ul class="vbp-checks">
          <li v-for="(c, i) in probe.checks" :key="c.id" :class="c.level" class="vbp-check" :style="{ '--i': i }">
            <i>{{ c.level === 'ok' ? '✓' : (c.level === 'warn' ? '!' : '×') }}</i>
            <span class="txt">{{ c.text }}</span>
            <span v-if="c.fix" class="fix muted small">{{ c.fix }}</span>
          </li>
        </ul>
      </div>
      </Transition>

    </section>


    <!-- ============ DiffSinger 推理组件 ============ -->
    <section class="vbp-card vbp-card-in" style="--i: 1" data-guide="banks-ds">
      <div class="vbp-title">
        <Icon name="gear" :size="13" /> {{ t('DiffSinger 推理组件') }}
        <span class="sp" />
        <button class="btn" :disabled="busy || ds.checking" @click="ds.loadStatus(true)">{{ t('刷新') }}</button>
      </div>
      <div v-if="ds.enabled" class="vbp-grid">
        <div class="vbp-st" :class="{ ok: ds.depsOk }">
          <b>{{ t('Python 组件') }}</b>
          <p v-if="ds.depsOk" class="muted small">
            {{ t('就绪：') }}{{ ds.depsMissing.length === 0 ? 'onnxruntime / pyyaml' : '' }}
          </p>
          <!-- 安装进度（主进程 diffsinger:runtimeProgress → store.runtimePct/runtimeText） -->
          <div v-if="ds.runtimeInstalling" class="ds-prog">
            <div class="ds-prog-track"><i :style="{ transform: 'scaleX(' + ((Math.max(2, ds.runtimePct)) / 100) + ')' }"></i></div>
            <span class="muted small ds-prog-text">
              {{ ds.runtimeText || t('正在安装…') }} {{ Math.round(ds.runtimePct) }}%
            </span>
            <button class="btn" @click="ds.cancelRuntimeInstall()">{{ t('取消') }}</button>
          </div>
          <p v-else-if="!ds.depsOk" class="muted small">{{ ds.depsError || (t('缺失：') + ds.depsMissing.join(', ')) }}</p>
          <button v-if="!ds.depsOk && !ds.runtimeInstalling" class="btn" :disabled="busy" @click="run(() => ds.installRuntime())">
            <Icon name="download" :size="12" /> {{ t('安装') }}
          </button>
        </div>
        <div class="vbp-st" :class="{ ok: ds.vocoderInstalled }">
          <b>{{ t('声码器') }}</b>
          <p class="muted small">
            {{ ds.vocoderInstalled ? t('已就绪') : t('请导入声码器或自带声码器的歌手') }}
          </p>
          <!-- 通用声码器选择。★ 只在声库**没自带** dsvocoder 时生效（自带优先）—— 文案里说清，
               否则用户会以为能强行换掉某个声库自带的声码器。 -->
          <div v-if="ds.vocoderInstalled" class="vbp-voc">
            <select class="select-input" :value="ds.vocoderPick"
                    @change="ds.setVocoder($event.target.value)">
              <option value="">{{ t('自动（用默认的那一个）') }}</option>
              <option v-for="v in ds.vocoders" :key="v.id" :value="v.path">{{ v.name }}</option>
            </select>
            <p class="muted small">{{ t('声库自带 dsvocoder 时这一项会被忽略（自带优先）') }}</p>
          </div>
          <!-- 多说话人声库：默认说话人。★ 只在真的存在多说话人声库时才显示 ——
               单说话人环境下多一个只有一个选项的下拉，纯噪声。 -->
          <div v-if="ds.speakerOptions.length > 1" class="vbp-voc">
            <select class="select-input" :value="ds.speakerPick" @change="ds.setSpeaker($event.target.value)">
              <option value="">{{ t('默认（声库声明的第一个）') }}</option>
              <option v-for="sp in ds.speakerOptions" :key="sp" :value="sp">{{ sp }}</option>
            </select>
            <p class="muted small">{{ t('多说话人声库：选本轨用哪个说话人（引擎按它的 .emb 嵌入合成；名字不在当前声库里时回落第一个）') }}</p>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* ★ 实心底：壁纸开启时 .app-main 透明，这里必须自己铺不透明底，否则文字压在壁纸上 */
.vbp-page { height: 100%; overflow: auto; background: var(--canvas); padding: 12px 16px 18px; }
.vbp-head { display: flex; align-items: center; gap: var(--sp-3); padding-bottom: 10px;
            border-bottom: 1px solid var(--border); flex-wrap: wrap; }
.vbp-head b { font-size: var(--fs-lg); }
.vbp-msg { margin: 8px 0 0; color: var(--brand-text); }
.vbp-card { border: 1px solid var(--border); border-radius: var(--r-md); padding: 10px 12px;
            margin-top: 12px; background: var(--surface); }
.vbp-title { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-md); margin-bottom: 8px; }
.vbp-title .sp { flex: 1; }
.vbp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--sp-3); }
.vbp-st { border: 1px solid var(--border); border-radius: var(--r-md); padding: 8px 10px; background: var(--canvas); }
.vbp-st.ok { border-color: rgba(80, 190, 120, .5); }
.vbp-st b { font-size: var(--fs-sm); }
.vbp-list { list-style: none; margin: 0; padding: 0; }
.vbp-list li { display: flex; align-items: center; gap: var(--sp-2); padding: 5px 0;
               border-bottom: 1px solid var(--border); }
.vbp-list li:last-child { border-bottom: none; }
.vbp-probe { margin-top: 10px; border: 1px solid var(--border); border-radius: var(--r-md); padding: 8px 10px; background: var(--canvas); }
.vbp-probe-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 6px; }
.vbp-probe-head .sp { flex: 1; }
.vbp-checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--sp-1); }
.vbp-checks li { display: flex; align-items: baseline; gap: var(--sp-2); font-size: var(--fs-sm); }
.vbp-checks li i { font-style: normal; width: 12px; text-align: center; }
.vbp-checks li.ok i { color: var(--success-text, var(--t-ok)); }
.vbp-checks li.warn i { color: var(--warn-text, var(--t-warn)); }
.vbp-checks li.error i { color: var(--danger-text, var(--t-err)); }
.vbp-checks li .txt { flex: 0 1 auto; }
.vbp-checks li .fix { flex: 1 1 180px; }
.vbp-list .nm { font-size: var(--fs-md); flex: none; }
.vbp-list .dir { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vbp-list .tag { font-size: var(--fs-xs); padding: 1px 5px; border-radius: var(--r-sm);
                 border: 1px solid var(--border); flex: none; }

/* ---------------- 动效：跟全局一套（0.2~0.34s + var(--ease-out)） ----------------
   ★ 这一页原来一个过渡都没有：切到「声库」页签是整页硬切，列表、体检结果都是「啪」地出现。 */
/* 两块卡片：入页时错位滑入 */
.vbp-card-in { animation: vbpCardIn var(--motion-slow) var(--ease-out) both;
               animation-delay: calc(var(--i, 0) * 60ms); }
@keyframes vbpCardIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
/* 声库行：逐行入场 + 悬停高亮（行多时延迟封顶，不然最后一行要等一秒） */
.vbp-row { animation: vbpRowIn var(--motion-slow) var(--ease-out) both;
           animation-delay: calc(min(var(--i, 0), 12) * 26ms);
           border-radius: var(--r-sm); transition: background var(--motion-base) var(--ease-out), transform var(--motion-base) var(--ease-out); }
.vbp-row:hover { background: color-mix(in srgb, var(--brand-soft) 60%, transparent); transform: translateX(2px); }
@keyframes vbpRowIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
/* 体检面板：高度 + 透明度一起过渡（max-height 给足余量，内容多了也不会被裁） */
.vbp-drop-enter-active, .vbp-drop-leave-active {
  transition: opacity var(--motion-base) var(--ease-out), transform var(--motion-base) var(--ease-out), max-height var(--motion-slow) var(--ease-out);
  overflow: hidden; max-height: 1200px; }
.vbp-drop-enter-from, .vbp-drop-leave-to { opacity: 0; transform: translateY(-6px); max-height: 0; }
/* 体检结果逐条入场 */
.vbp-check { animation: vbpCheckIn var(--motion-base) var(--ease-out) both;
             animation-delay: calc(min(var(--i, 0), 16) * 22ms); }
@keyframes vbpCheckIn { from { opacity: 0; transform: translateX(-4px); } to { opacity: 1; transform: none; } }
.vbp-st { transition: border-color var(--motion-slow) var(--ease-out), background var(--motion-slow) var(--ease-out); }
.tag.e-diffsinger { background: rgba(64, 140, 255, .18); }
.vbp-list .inuse { font-size: var(--fs-xs); color: var(--brand-text); flex: none; }

/* DS 组件安装进度条（runtimePct/runtimeText） */
.ds-prog { display: flex; align-items: center; gap: var(--sp-2); margin-top: 6px; }
.ds-prog-track { flex: 1; min-width: 60px; height: 6px; border-radius: var(--r-sm); background: var(--surface-muted); overflow: hidden; }
.ds-prog-track i { display: block; height: 100%; background: var(--brand); transition: transform var(--motion-base) var(--ease-out); }
.ds-prog-text { white-space: nowrap; }
</style>
