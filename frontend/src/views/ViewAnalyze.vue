<script setup>
import { ref, shallowRef, toRaw, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated, nextTick } from 'vue';
import Icon from '../components/Icon.vue';
import { useAppStore } from '../stores/app';
import { barChart, hBarChart, DUR_LABELS, keySpecLabel } from '../core/analysis.js';
import { drawOnsets } from '../core/song-analysis.js';
import { analyzeForView } from '../core/song-analysis-view.js';
import { measureMap } from '../core/measure_map.js';

const app = useAppStore();
const currentSong = computed(() => app.currentSong);
import WorkbenchRange from '../components/WorkbenchRange.vue';
import { setWorkbenchRange, workbenchRange } from '../core/workbench_range.js';
const melody = ref(0), lyricTrack = ref(0);
const toast = (m, t) => app.toast(m, t);
import { KEY_NAME, noteName, fmtTime } from '../core/util.js';
import { trackColorOf } from '../core/palette.js';
import { t } from '../core/i18n.js';

const densityZoom = ref(1);
const failed = ref(false);
const analysisBatch = 80;
const visibleMods = ref(analysisBatch), visibleSegments = ref(analysisBatch);
const data = shallowRef(null);
const extra = shallowRef(null);      // P1-2b：转调段 / 段落聚类
const meters = computed(() => measureMap(currentSong.value?.song));
const range = computed({
  get: () => workbenchRange(currentSong.value?.song, app.practice),
  set: value => setWorkbenchRange(currentSong.value?.song, value),
});
const densityStart = ref(0);
const densityWindow = computed(() => {
  const list = data.value?.dens || [];
  const length = Math.max(1,Math.ceil(list.length/densityZoom.value));
  const start = Math.max(0,Math.min(list.length-length,densityStart.value));
  return {start, counts:list.slice(start,start+length)};
});
// 本视图被 <KeepAlive> 缓存：离开后实例仍在、DOM 已脱离文档，
// 此时若继续算统计/画图，document.getElementById 会拿到 null 并抛错
const active = ref(true);
let resizeHandler = null;
let analyzeTimer = null;

function barOf(tick) {
  return meters.value.indexAt(Math.min(tick, Math.max(0, (currentSong.value?.song.totalTicks || 1) - 1))) + 1;
}
function inspect(start, end, source) {
  const s = currentSong.value?.song;
  if (!s) return;
  const from = Math.max(0, start), to = Math.min(s.totalTicks,end);
  if (!(to > from)) return;
  range.value = {from,to,source};
  if (app.practice) app.clearPracticeLoop();
  app.seekSec(s.baseSec(from));
}
function openRange() {
  const r = range.value;
  if (!r || !app.setPracticeLoop(r.from,r.to)) return toast(t('练习区间至少需要 0.1 秒'),'warn');
  if (!app.playing) void app.togglePlay();
}
function chooseDensity(e) {
  const rect = e.currentTarget.getBoundingClientRect();
  const {start,counts} = densityWindow.value;
  const index = Math.max(0, Math.min(counts.length-1, Math.floor((e.clientX-rect.left-6) / Math.max(1,rect.width-12)*counts.length)));
  const bar = meters.value.at(start+index);
  inspect(bar.start,bar.end,counts[index] + t(' 个音符'));
}

function cssVar(name, fb) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fb;
  } catch (e) { return fb; }
}

let job = null;
function stopAnalysis() {
  clearTimeout(analyzeTimer);
  job?.abort();
  job = null;
}

// Never retain a running analysis in a hidden KeepAlive page. A late result
// from a previous song or an earlier studio revision must not replace this one.
function collect() {
  stopAnalysis();
  extra.value = data.value = null;
  failed.value = false;
  visibleMods.value = visibleSegments.value = analysisBatch;
  densityStart.value = 0;
  const song = toRaw(currentSong.value?.song);
  if (!song || !active.value) return;
  const request = job = new AbortController();
  analyzeTimer = setTimeout(async () => {
    try {
      const result = await analyzeForView(song, request.signal);
      if (job !== request || !result || !active.value) return;
      extra.value = result.extra;
      data.value = result.stats;
    } catch {
      if (job === request) failed.value = true;
    } finally {
      if (job === request) job = null;
    }
  }, 30);
}

function draw() {
  const a = data.value;
  if (!a) return;
  if (!active.value || !byId('azPitch')) return;   // 被缓存/未挂载时 canvas 取不到
  const song = currentSong.value.song;

  // 音高分布
  barChart(byId('azPitch'), a.pitch, {
    hotAt: i => i === 0,
    labels: ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'],
  });
  // 力度分布
  barChart(byId('azVel'), a.vel);
  // 时值分布
  barChart(byId('azDur'), a.dur, { labels: DUR_LABELS });
  // 音轨概览
  hBarChart(byId('azTracks'), song.tracks.map((tr, i) => ({
    label: tr.name, val: tr.notes.length, color: trackColorOf(tr, i, { total: song.tracks.length, seed: song.name || '' }),
  })));
  // 小节密度（可缩放）
  const {start,counts} = densityWindow.value;
  const bars = counts.length;
  const focus = range.value;
  const from = focus && barOf(focus.from), to = focus && barOf(focus.to-1);
  barChart(byId('azDensity'), counts, {
    hotAt: i => focus && start+i+1 >= from && start+i+1 <= to,
    labels: Array.from({length:Math.min(5,bars)},(_,i) => String(start+1+i*Math.ceil(bars/5))),
  });

  // 音频 / MIDI 对齐对比
  const cvCmp = byId('azCompare');
  if (cvCmp && cvCmp.clientWidth) {
    const dpr = window.devicePixelRatio || 1;
    const w = cvCmp.clientWidth, h = cvCmp.clientHeight || 140;
    const W = Math.floor(w * dpr), H = Math.floor(h * dpr);
    if (cvCmp.width !== W || cvCmp.height !== H) { cvCmp.width = W; cvCmp.height = H; }
    const ctx = cvCmp.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const total = song.totalSec || 1;
    ctx.fillStyle = cssVar('--surface-soft', 'rgba(10,10,10,0.03)'); ctx.fillRect(0, 0, w, h);
    const audio = song.audio;
    if (audio && audio.peaks && audio.peaks.length) {
      ctx.fillStyle = 'rgba(20,86,240,0.28)';
      const step = audio.peaks.length / w;
      for (let x = 0; x < w; x++) {
        const idx = Math.floor(x * step); const v = (audio.peaks[idx] || 0);
        const bh = Math.max(1, v * (h / 2 - 6));
        ctx.fillRect(x, h / 2 - bh, 1, bh * 2);
      }
    }
    ctx.fillStyle = 'rgb(255,85,48)';
    drawOnsets(a.onsets, song.baseSec, total, w, (x, count) => {
      ctx.globalAlpha = 1 - Math.pow(0.15, count);
      ctx.fillRect(x, 4, 1, h - 8);
    });
    ctx.globalAlpha = 1;
    ctx.fillStyle = cssVar('--slate', 'rgba(10,10,10,0.55)'); ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(t('蓝：音频波形 · 橙：MIDI 起音'), 4, 2);
  }

  // 力度动态曲线
  const velCv = byId('azVelCurve');
  if (velCv && velCv.clientWidth) {
    const dpr = window.devicePixelRatio || 1;
    const w = velCv.clientWidth, h = velCv.clientHeight || 120;
    const W = Math.floor(w * dpr), H = Math.floor(h * dpr);
    if (velCv.width !== W || velCv.height !== H) { velCv.width = W; velCv.height = H; }
    const ctx = velCv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = cssVar('--surface-soft', 'rgba(10,10,10,0.03)'); ctx.fillRect(0, 0, w, h);
    const seg = a.velCurve.length;
    ctx.strokeStyle = 'rgba(20,86,240,0.85)'; ctx.lineWidth = 1.5; ctx.beginPath();
    for (let i = 0; i < seg; i++) {
      const v = a.velCurve[i];
      const x = i / (seg - 1) * w, y = h - 4 - (h - 12) * v;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function byId(id) { return document.getElementById(id); }

function summaryText() {
  const a = data.value;
  if (!a) return '';
  let txt = t('整体概况：') + cardValue(a, 'key') + ' · ' + a.all + t(' 个音符 · 音域 ') + (a.all ? noteName(a.lo) + ' – ' + noteName(a.hi) : '—') + t(' · 平均密度 ') + a.avg.toFixed(1) + t(' 音符/秒');
  if (a.avg > 8) txt += t('。该曲音符较密集，快速段落可能有较高演奏难度');
  else if (a.avg < 2) txt += t('。该曲节奏较舒缓，整体律动平稳');
  else txt += t('。整体密度适中，节奏律动较为均衡');
  return txt + t('。');
}

function chordChips() {
  const a = data.value;
  if (!a || !a.chords.length) return [];
  const sigN = a.sig.num || 4;
  const DEGREE = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ'];
  const SCALE = a.scale;
  return a.chords.map(c => {
    // 优先用结构化的 root（扩展后缀 m7/maj7/dim/sus4、转位 C/E 等无法用字符串反解）；
    // 回退分支兼容旧版本缓存的分析结果
    const cr = (typeof c.root === 'number') ? c.root : KEY_NAME.indexOf(String(c.name).replace(/m$/, ''));
    const idx = SCALE.indexOf(((cr - a.rootPc) + 12) % 12);
    return {
      deg: !a.keySpec ? '' : idx >= 0 ? DEGREE[idx] : '♯',
      name: c.name,
      count: c.count,
      bars: c.bars.slice(0, 12).join(','),
      first: c.bars[0],
    };
  });
}

function jumpToBar(bar, chord) {
  const measure = meters.value.at(bar-1);
  inspect(measure.start, measure.end, chord);
}

// ★ 不要在模块作用域里调 t()：模块在「应用语言」之前就 import 完了，翻译会被
//   冻结在启动语言上 —— 实测切到 English 后整页仍是中文（语言切换只重渲染，
//   不会重新执行模块）。所以这类表一律写成函数，在渲染时求值。
const cards = () => [
  ['key', t('调性'), !data.value?.keySpec ? t('依据不足') : data.value.keySpec.margin < .05 ? t('候选接近') : t('智能估计')],
  ['bpm', t('速度'), t('BPM（起始）')],
  ['sig', t('拍号'), t('拍')],
  ['notes', t('音符总数'), t('全部音轨合计')],
  ['range', t('音域'), t('MIDI 音号')],
  ['poly', t('最大复音'), t('同时发声峰值')],
  ['density', t('音符密度'), t('音符 / 秒')],
  ['tracks', t('音轨数'), t('含鼓组')],
  ['dur', t('时长'), t('秒')],
];

function cardValue(a, k) {
  if (!a) return '—';
  switch (k) {
    case 'key': return a.keySpec ? keySpecLabel(a.keySpec) : '—';
    case 'bpm': return String(currentSong.value.song.initialBpm);
    case 'sig': return (a.sig ? a.sig.num + '/' + a.sig.den : '4/4');
    case 'notes': return String(a.all);
    case 'range': return a.all ? noteName(a.lo) + ' – ' + noteName(a.hi) : '—';
    case 'poly': return String(a.maxP);
    case 'density': return a.avg.toFixed(1);
    case 'tracks': return String(currentSong.value.song.tracks.length) + (a.drums ? t('（含 ') + a.drums + t(' 鼓组）') : '');
    case 'dur': return fmtTime(currentSong.value.song.totalSec);
    default: return '—';
  }
}

watch([currentSong, () => currentSong.value?.song, () => currentSong.value?.song?.studioRev], () => { if (active.value) collect(); });
watch(data, () => { if (data.value) nextTick(draw); });
watch([densityZoom,densityStart,range], () => { if (data.value) nextTick(draw); });

onMounted(() => {
  collect();
  resizeHandler = () => { if (active.value && data.value) draw(); };
  window.addEventListener('resize', resizeHandler);
});
// KeepAlive 重新激活：DOM 又回到文档中，补一次统计与绘制
onActivated(() => {
  active.value = true;
  collect();
});
onDeactivated(() => {
  active.value = false;
  stopAnalysis();
  data.value = extra.value = null;
});
onBeforeUnmount(() => {
  active.value = false;
  stopAnalysis();
  if (resizeHandler) window.removeEventListener('resize', resizeHandler);
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="page-ic"><Icon name="chart" :size="20" /></div>
      <div class="grow">
        <div class="page-title">{{ t('分析') }}</div>
        <div class="page-sub">{{ t('调性 · 音高 / 力度 / 时值分布 · 音符密度 · 调外音定位') }}</div>
      </div>
    </div>

    <div v-if="!currentSong" class="empty card">
      <div class="empty-ic"><Icon name="chart" :size="34" /></div>
      <b>{{ t('还没有载入曲目') }}</b>
      <p>{{ t('导入 MIDI 文件后即可在此查看音符密度、音域、调性与各类分布统计。') }}</p>
    </div>

    <template v-else-if="data">
      <div class="az-summary card">{{ summaryText() }}
        <div class="muted small">{{ t('按非鼓轨各音级的总时值估计调性，段落按和声与力度变化划分。') }}</div>
        <div v-if="data.keySpec" class="muted small">
          {{ t('相关度') }} {{ data.keySpec.score }} · {{ t('次选调性') }} {{ keySpecLabel(data.keySpec.alternative) }}
          · {{ t('候选差') }} {{ data.keySpec.margin }}
          <b v-if="data.keySpec.margin < .05"> · {{ t('候选接近') }}</b>
        </div>
        <div v-else class="muted small">{{ t('音级分布不足以判断调性，已跳过离调提示。') }}</div>
      </div>
      <WorkbenchRange v-model:melody="melody" v-model:lyric-track="lyricTrack" @loop="openRange" />
      <div v-if="range" class="az-range card">
        <b>{{ range.source }}</b>
        <span>{{ t('小节') }} {{ barOf(range.from) }}–{{ barOf(range.to-1) }}</span>
      </div>

      <div class="stat-grid">
        <div class="stat-card" v-for="[k, label, sub] in cards()" :key="k">
          <div class="sc-label">{{ label }}</div>
          <div class="sc-value">{{ cardValue(data, k) }}</div>
          <div class="sc-sub">{{ sub }}</div>
        </div>
      </div>

      <!-- P1-2b：转调与段落 -->
      <div class="az-card card" v-if="extra && (extra.mods.length || extra.segs.length || extra.skipped)">
        <h4><Icon name="chart" :size="14" /> {{ t('转调与调性') }}</h4>
        <div class="mod-list" v-if="extra.mods.length">
          <div class="mod-row" v-for="(m, i) in extra.mods.slice(0,visibleMods)" :key="'m' + i">
            <b>{{ keySpecLabel(m) }}</b>
            <span>{{ barOf(m.startTick) }}–{{ barOf(m.endTick-1) }} {{ t('小节') }}</span>
            <span class="muted">{{ t('相关度') }} {{ m.score }} · {{ t('最小候选差') }} {{ m.margin }}</span>
            <button class="btn sm" @click="inspect(m.startTick,m.endTick,keySpecLabel(m))">{{ t('定位') }}</button>
          </div>
          <button v-if="visibleMods < extra.mods.length" class="btn sm" @click="visibleMods += analysisBatch">{{ t('加载更多') }} · {{ visibleMods }} / {{ extra.mods.length }}</button>
        </div>
        <div v-else class="muted small">{{ extra.skipped ? t('曲目过大，已跳过转调滑窗') : t('未检测到转调') }}</div>
      </div>
      <div class="az-card card" v-if="extra && extra.segs.length">
        <h4><Icon name="chart" :size="14" /> {{ t('段落结构') }}</h4>
        <div class="seg-list">
          <div class="seg-row" v-for="(sg, i) in extra.segs.slice(0,visibleSegments)" :key="'s' + i">
            <b>{{ sg.label || t('段落') }} {{ i + 1 }}</b>
            <span>{{ sg.startBar }}–{{ sg.endBar }} {{ t('小节') }}</span>
            <span class="muted">{{ sg.chords.slice(0, 8).map((c) => c.name).join(' ') }}</span>
            <button class="btn sm" @click="inspect(sg.startTick,sg.endTick,sg.label || t('段落'))">{{ t('定位') }}</button>
          </div>
          <button v-if="visibleSegments < extra.segs.length" class="btn sm" @click="visibleSegments += analysisBatch">{{ t('加载更多') }} · {{ visibleSegments }} / {{ extra.segs.length }}</button>
        </div>
      </div>

      <div class="az-card card">
        <h4><Icon name="music" :size="14" /> {{ t('最常用和弦（按小节统计）') }}</h4>
        <div class="chord-chips">
          <button class="chip" v-for="c in chordChips()" :key="c.name" :title="t('定位') + c.first + t(' 小节')"
                  @click="jumpToBar(c.first,c.name)">
            {{ c.deg }} {{ c.name }} <b>{{ c.count }}</b>
            <span>{{ c.bars }}</span>
          </button>
          <span v-if="!chordChips().length" class="muted small">{{ t('未检测到明显和弦进行') }}</span>
        </div>
      </div>

      <div class="az-row">
        <div class="az-card card"><h4><Icon name="chart" :size="14" /> {{ t('音高分布（MIDI 音号）') }}</h4><div class="chart-wrap"><canvas id="azPitch"></canvas></div></div>
        <div class="az-card card"><h4><Icon name="chart" :size="14" /> {{ t('力度分布（Velocity）') }}</h4><div class="chart-wrap"><canvas id="azVel"></canvas></div></div>
      </div>
      <div class="az-row">
        <div class="az-card card"><h4><Icon name="chart" :size="14" /> {{ t('音符时值分布') }}</h4><div class="chart-wrap"><canvas id="azDur"></canvas></div></div>
        <div class="az-card card"><h4><Icon name="chart" :size="14" /> {{ t('音轨概览') }}</h4><div class="chart-wrap"><canvas id="azTracks"></canvas></div></div>
      </div>
      <div class="az-row">
        <div class="az-card card az-wide">
          <h4><Icon name="chart" :size="14" /> {{ t('时间线密度（音符 / 小节）') }}
            <span class="az-zoom">
              <button class="chip-btn" @click="densityZoom = Math.max(1, +(densityZoom / 2).toFixed(3))">−</button>
              <span class="az-zoom-txt">{{ Math.round(densityZoom * 100) }}%</span>
              <button class="chip-btn" @click="densityZoom = Math.min(8, +(densityZoom * 2).toFixed(3))">+</button>
            </span>
          </h4>
          <input v-if="densityZoom>1" type="range" :aria-label="t('小节')" min="0" :max="data.dens.length-densityWindow.counts.length" v-model.number="densityStart" />
          <div class="chart-wrap cw-tall"><canvas id="azDensity"  @click="chooseDensity" :title="t('点击柱形定位小节')"></canvas></div>
        </div>
      </div>
      <div class="az-row">
        <div class="az-card card az-wide"><h4><Icon name="chart" :size="14" /> {{ t('音频 / MIDI 对齐对比') }}</h4><div class="chart-wrap cw-tall"><canvas id="azCompare"></canvas></div></div>
      </div>
      <div class="az-row">
        <div class="az-card card">
          <h4><Icon name="chart" :size="14" /> {{ t('调外音定位') }}</h4>
          <div class="az-txt">
            <template v-if="!data.keySpec">{{ t('依据不足') }}</template>
            <template v-else-if="data.offCount">
              {{ t('调外音') }} {{ data.offCount }} · {{ data.offPitches.join(t('、')) }}
              <p class="muted small">{{ t('转调、借用和弦和经过音也可能出现在这里，建议先试听。') }}</p>
              <button v-for="bar in data.offBars" :key="bar" class="btn sm" @click="jumpToBar(bar, t('调外音'))">
                {{ t('小节') }} {{ bar }}
              </button>
            </template>
            <template v-else>{{ t('未检测到明显离调音符，整体音高较贴合调性。') }}</template>
          </div>
        </div>
        <div class="az-card card">
          <h4><Icon name="chart" :size="14" /> {{ t('节奏稳定性') }}</h4>
          <div class="az-txt">
            <template v-if="data.humanPct < 15">{{ t('节奏稳定性：整体接近量化网格（偏差 ') }}{{ data.humanPct }}%{{ t('），律动规整。') }}</template>
            <template v-else-if="data.humanPct < 30">{{ t('节奏稳定性：轻度人工化/摇摆（偏差 ') }}{{ data.humanPct }}%{{ t('），有一定表现力。') }}</template>
            <template v-else>{{ t('节奏稳定性：偏差较大（') }}{{ data.humanPct }}%{{ t('），可能存在明显抢拍/拖拍，建议重点检查。') }}</template>
          </div>
        </div>
      </div>
      <div class="az-row">
        <div class="az-card card az-wide"><h4><Icon name="chart" :size="14" /> {{ t('力度动态曲线') }}</h4><div class="chart-wrap cw-short"><canvas id="azVelCurve"></canvas></div></div>
      </div>
    </template>
    <div v-else-if="failed" class="empty card">
      <b>{{ t('分析失败') }}</b>
      <button class="btn sm" @click="collect">{{ t('重试') }}</button>
    </div>
    <template v-else>
      <div class="empty card"><b>{{ t('正在分析…') }}</b><p>{{ t('正在读取当前曲目并计算统计。') }}</p></div>
    </template>
  </div>
</template>

<style scoped>
/* Keep the selected range pinned inside the same scroll area as the charts. */
.page { container: analysis / inline-size; width:100%; overflow:auto; }
.page:has(.az-range) { scroll-padding-top:88px; }
.az-range { position:sticky; top:0; z-index:2; display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); padding:var(--sp-2); background:var(--surface); }
#azDensity { cursor:crosshair; }
/* P1-2b 转调 / 段落列表（只用 token） */
.mod-list, .seg-list { display: flex; flex-direction: column; gap: var(--sp-1); }
.mod-row, .seg-row { display: flex; flex-wrap: wrap; font-size: var(--fs-sm); align-items: center; gap: var(--sp-3); padding: var(--sp-1) 0; border-top: 1px solid var(--hairline); }
.mod-row b, .seg-row b { min-width: 88px; }
.mod-row .muted, .seg-row .muted { margin-left: auto; }
.stat-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: var(--sp-3); margin-bottom: 14px; }
.stat-card { border: 1px solid var(--border); border-radius: var(--r-lg); padding: 12px 14px; background: var(--surface); }
.stat-card .sc-label { font-size: var(--fs-xs); color: var(--stone); margin-bottom: 4px; }
.stat-card .sc-value { font-size: var(--fs-lg); font-weight: 700; color: var(--ink); letter-spacing: -0.3px; }
.stat-card .sc-value { overflow-wrap: anywhere; }
.az-card + .az-card { margin-top: var(--sp-3); }
.az-row .az-card { margin-top: 0; min-width: 0; }
.az-txt .btn { margin: var(--sp-1) var(--sp-1) 0 0; }
.stat-card .sc-sub { font-size: var(--fs-xs); color: var(--stone); margin-top: 3px; }
.az-summary { font-size: var(--fs-md); color: var(--slate); line-height: 1.7; margin-bottom: 14px; }
.az-row { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-4); margin-bottom: 14px; }
@container analysis (max-width: 600px) { .az-row { grid-template-columns: 1fr; } }
.az-card.az-wide { grid-column: 1 / -1; }
.az-card h4 { display: flex; align-items: center; gap: var(--sp-2); margin: 0 0 10px; font-size: var(--fs-md); font-weight: 600; color: var(--ink); }
.az-card h4 .az-zoom { margin-left: auto; display: flex; align-items: center; gap: var(--sp-2); font-weight: 500; }
.az-card h4 .az-zoom-txt { font-size: var(--fs-xs); min-width: 40px; text-align: center; }
/* 图表高度跟随窗口：大屏不浪费、小屏不必整页滚动 */
.chart-wrap { height: clamp(120px, 17vh, 190px); }
.chart-wrap.cw-tall { height: clamp(140px, 21vh, 210px); }
.chart-wrap.cw-short { height: clamp(110px, 15vh, 170px); }
.chart-wrap canvas { width: 100%; height: 100%; display: block; }
@media (max-width: 900px) { .chart-wrap, .chart-wrap.cw-tall, .chart-wrap.cw-short { height: clamp(110px, 16vh, 150px); } }
.az-txt { font-size: var(--fs-md); color: var(--slate); line-height: 1.8; min-height: 40px; }
.chord-chips { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.chord-chips .chip { display: inline-flex; align-items: baseline; gap: var(--sp-2); padding: 5px 10px; border: 1px solid var(--border); border-radius: var(--r-pill); background: var(--surface); font-size: var(--fs-sm); color: var(--ink); cursor: pointer; }
.chord-chips .chip:hover { border-color: var(--brand-coral); color: var(--brand-coral); }
.chord-chips .chip b { color: var(--brand-coral); font-weight: 600; }
.chord-chips .chip span { color: var(--stone); font-size: var(--fs-xs); }
@media (max-height:740px) {
  .page { padding:var(--sp-2); }
}
@container analysis (max-width:1050px) {
  .page-head:has(~ .az-summary), .az-summary > .small:first-child { display:none; }
  .az-card, .az-summary { padding:var(--sp-2); }
  .az-summary { margin-bottom:var(--sp-2); font-size:var(--fs-sm); line-height:var(--lh-base); }
  .az-card + .az-card { margin-top:var(--sp-2); }
  .az-card h4 { margin-bottom:var(--sp-1); }
  .az-row, .stat-grid { gap:var(--sp-2); margin-bottom:var(--sp-2); }
  .stat-card { padding:var(--sp-1) var(--sp-2); }
  .stat-card .sc-value { font-size:var(--fs-md); }
  .stat-card .sc-label, .stat-card .sc-sub { margin:0; }
  .wb-range { padding:var(--sp-1); gap:var(--sp-1); }
  .wb-range :deep(.btn) { padding-inline:var(--sp-2); }
  .wb-range :deep(select) { max-width:13ch; }
}
@container analysis (max-width:600px) {
  .stat-grid { grid-template-columns:repeat(3,minmax(0,1fr)); }
}
@container analysis (max-width:400px) {
  .stat-grid { grid-template-columns:repeat(2,minmax(0,1fr)); }
}
</style>
