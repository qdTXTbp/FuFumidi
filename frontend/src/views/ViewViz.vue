<script setup>
import WaterfallControls from '../components/WaterfallControls.vue';
import { useTasksStore } from '../stores/tasks';
import { taskResources } from '../core/task-resources.js';
import { autoQuality, pianoInput } from '../core/viz/piano.js';
import { pianoMonitor } from '../core/viz/piano-audio.js';
import VizLayoutControls from '../components/VizLayoutControls.vue';
import VizNavControls from '../components/viz/VizNavControls.vue';
import { useVizPanel } from '../components/viz/useVizPanel.js';
import { docked } from '../core/viz/view-motion.js';
import { lightPaper, liveRow, paintFrequency, paintWave, paintHarmony } from '../core/viz/meters.js';
import { panelIds } from '../core/viz/dashboard.js';
import { visualCredit } from '../core/viz/credits.js';
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue';
import { useAppStore } from '../stores/app';
import { useVizBgStore } from '../stores/vizbg';
import { getSynth, ensureAudio, getPlayer, playbackSource } from '../audio.js';
import { FX_DEFAULT_COLORS } from '../core/palette.js';

const app = useAppStore();
const currentSong = computed(() => app.currentSong);
import {useLinked} from '../core/media-library/linked.js';
const linked=useLinked('viz');
const audioOnly = computed(() => currentSong.value?.kind === 'audio' && !linked.clock.value);
import { indexedVisualSong as visualSong } from '../core/visual-source.js';
// Cached visualizations must not index a large arrangement behind the editor.
const foreground = ref(false);
const performanceSong = computed(() => !foreground.value ? null : linked.clock.value
  ? visualSong(linked.clock.value.song)
  : visualSong(currentSong.value?.song, app.tracks));
import Icon from '../components/Icon.vue';
// ★ 音符瀑布重写版（2026-12）：core/viz/waterfall2.js —— 与视频导出用同一个函数，
//   预览与成片是同一幅画。旧的重型管线（scene/compile + webgl2 + bloom）不再参与实时绘制。
import { drawWaterfall2 } from '../core/viz/waterfall2.js';
import { rmsFromBytes, smoothEnergyDt, FX_DEFAULTS, buildActiveIndex, activeNotesAt } from '../core/viz.js';
// 配色：取色方式 / 预设 / 参数范围都来自 state/colors.js（与渲染层同一份，不在 UI 里另写一遍）
import { COLOR_MODES, COLOR_PRESETS, COLOR_PARAMS } from '../core/viz/state/colors.js';
import { t } from '../core/i18n.js';
import NumSlider from '../components/NumSlider.vue';
import StoneSceneSelect from '../components/StoneSceneSelect.vue';
import { stoneScene,stageStyles,updateStyle } from '../stores/stoneScene.js';
import StageStyleControls from '../components/StageStyleControls.vue';
import { surfaceScale } from '../core/rhythm/surface-scale.js';
import { stagePrefs } from '../core/viz/stage.js';
import { liveStage } from '../core/viz/live-stage.js';

const mode = ref('dash'); // 'dash' | 'waterfall' | 'orchestra' (A) | 'neotrail' (B)
const wfZoom = ref(1);
const immersive = ref(false);
// A / B 两个内置视觉引擎的轻量选项。它们和瀑布流共用同一份本地偏好，导出页也读这份。
const aFocus = ref(true), aLabels = ref('auto');
const aVoices = ref(false), aPulse = ref(false), bSustain = ref(true), bBalance = ref(true);
function stageOptions(includeStyles=true) {
  return stagePrefs({scenes:includeStyles?stageStyles.value:null,aScene:stoneScene.value,aFocus:aFocus.value,aLabels:aLabels.value,aVoices:aVoices.value,aPulse:aPulse.value,
    bTilt:bTilt.value,bLinkMode:bLinkMode.value,bSingleArc:bSingleArc.value,bSustain:bSustain.value,bBalance:bBalance.value});
}
const bTilt = ref(60), bLinkMode = ref('greedy'), bSingleArc = ref(false);
const LABEL_MODES = [{ id: 'auto', label: '自动' }, { id: 'all', label: '全部' }, { id: 'off', label: '关闭' }];

/* ---------------- 音符瀑布的背景 ----------------
   ★ 状态住在 stores/vizbg.ts：**导出视频页读的是同一份**（同一 localStorage 键、
     同一绘制函数 core/viz.js 的 paintVizBg）。以前两边各存一份，用户在瀑布流里挑的
     图片、透明档、模糊/暗化，导出的成片一概不认 —— 看到的和导出的不是一幅画。
    theme       主题渐变
    solid       纯色（深色底更适合投影/OBS）
    image       自定义图片（可模糊 + 暗化）—— 参照 SeeMusic / Synthesia 的背景图玩法
    transparent 真·透明（导出的 PNG/视频直接当叠加层，不再是一块白底）—— 默认档 */
const vizBg = useVizBgStore();
const bg = vizBg.bg;                // reactive，模板与绘制都直接读它
const bgMore = ref(false);          // 设置条是否展开：纯 UI 状态，不进 store
/* ---------------- 视效面板：独立浮层 + 可在工具内拖动（2026-10-17） ----------------
   为什么浮层化：原来视效条住在文档流里，一展开画布就被挤矮 —— 调参数时反而看不清效果。
   现在面板 Teleport 到 body、position:fixed，可以拖到不挡视线的地方，画布保持满幅。
   拖动手柄**只有标题栏**（面板里的滑块/色块照常点，不会一碰就拖走）；位置记在 localStorage。 */
const {fxPanel,fxPanelEl,fxPanelPos,fxPanelSize,dragging:panelDragging,
  toggleFxPanel,fitPanel,hidePanel,dockPanel,keyPanel,resetPanelPos,onPanelDown,
  panelFields,fieldValues,editField}=useVizPanel(savePrefs);
const positionFields={x:'水平位置',y:'垂直位置',w:'宽度',h:'高度'};
const navigating=ref(false);
const navButton=ref(null);
function endNavigation(){
  navigating.value=false;
  nextTick(()=>navButton.value?.focus({preventScroll:true}));
}
watch([mode,currentSong,immersive],()=>{navigating.value=false;});
watch(navigating,on=>{if(on)leavePiano();});
const fxItems = vizBg.FX_ITEMS;     // 视效开关清单（顺序即界面顺序）
/* ---------------- 配色（2026-10-17 推倒重做） ----------------
   旧版有两行互相压制的控件：选了"按音高"之后，"配色档"就整排失效；
   而且"按音高/按左右手"返回 hsl() 字符串，在 GPU 路径上解析不出来 → 全部变白。
   现在拆成两条正交轴：**取色方式**（色相从哪来）× **调色参数**（基准/跨度/旋转/饱和/亮度），
   预设只是往参数里填一组值，填完还能继续拖 —— 所以每个控件都必然改变画面。 */
const colorMode = computed(() => (bg.fx && bg.fx.colorMode) || (bg.fx && bg.fx.colorBy) || 'track');
const colorPreset = computed(() => (bg.fx && bg.fx.preset) || 'rainbow');
// 色相基准/跨度只在"按音高"下参与取色；其余模式下这两条不显示，免得出现"拖了没反应"的死控件
const colorParams = computed(() => COLOR_PARAMS.filter((p) => colorMode.value === 'pitch' || (p.k !== 'hueBase' && p.k !== 'hueSpan')));
function fxColor(k) {
  const cur = bg.fx ? bg.fx[k] : undefined;
  return typeof cur === 'string' ? cur : FX_DEFAULTS[k];
}
function applyColorPreset(p) {
  vizBg.setFxAny('preset', p.k);
  vizBg.setFxAny('hueBase', p.hueBase);
  vizBg.setFxAny('hueSpan', p.hueSpan);
  vizBg.setFxAny('satAdj', p.satAdj);
  vizBg.setFxAny('lightAdj', p.lightAdj);
  // 预设调的是色相参数，只有"按音高"会用到它们 → 自动切过去，点了就一定看得见变化
  if (colorMode.value !== 'pitch') vizBg.setFxAny('colorMode', 'pitch');
}
function resetColors() {
  vizBg.setFxAny('colorMode', 'track');
  vizBg.setFxAny('hueBase', 0);
  vizBg.setFxAny('hueSpan', 330);
  vizBg.setFxAny('hueShift', 0);
  vizBg.setFxAny('satAdj', 0);
  vizBg.setFxAny('lightAdj', 0);
  vizBg.setFxAny('handL', FX_DEFAULT_COLORS.handL);
  vizBg.setFxAny('handR', FX_DEFAULT_COLORS.handR);
  vizBg.setFxAny('velLow', FX_DEFAULT_COLORS.velLow);
  vizBg.setFxAny('velHigh', FX_DEFAULT_COLORS.velHigh);
}
const fxThemeInput = ref('');        // 自定义主题名（D8：命名交给用户）
// 参数滑块的当前值（bg.fx 可能还没这批键 —— store 首次读写会补默认）
/* ★ 「键盘透视」只在「3D 键盘」开启时生效（编译层同样会强制归零）。
   平板键上拖透视什么都不会变 —— 与其留一个拖了没反应的控件，不如禁用并说明原因。 */
function fxParamLocked(p) {
  return !!(p && p.needs) && !(bg.fx && bg.fx[p.needs]);
}
function fxNum(k) {
  const cur = bg.fx ? bg.fx[k] : undefined;
  return typeof cur === 'number' ? cur : FX_DEFAULTS[k];
}
function saveThemeAs() {
  const name = String(fxThemeInput.value || '').trim();
  if (!vizBg.saveTheme(name)) { app.toast(t('先给主题起个名字'), 'warn'); return; }
  app.toast(t('已存为主题：') + name);
  fxThemeInput.value = '';
}
// 模板里的 @input 是「先改 bg 再存」两步（颜色/模糊/暗化都直接改 reactive 字段），
// 所以保留一个薄壳；读写都在 store 里，导出页读到的是同一份。
function saveBg() { vizBg.save(); }
function setBgMode(m) { vizBg.setMode(m); }
function pickBgImage() { void vizBg.pickImage(); }
/** 动态壁纸：打开应用的壁纸库，落点选"音符瀑布背景"（state.ui.wallpaperTarget='viz'） */
function pickBgWall() { app.ui.wallpaperTarget = 'viz'; app.ui.wallpaperOpen = true; }
function clearBgWall() { vizBg.clearWall(); }
// 启动时把上次选过的图/壁纸读回来（路径有效才用；没了就退回主题，不留假档位）
function syncWallpaper() {
  if (foreground.value) vizBg.setWallActive(!audioOnly.value && bg.mode === 'wallpaper');
}
onMounted(() => { void vizBg.init().then(syncWallpaper); });
// 沉浸模式下仪表盘那三张卡片没有意义，直接按瀑布流布局铺满
const isReplicaA = computed(() => mode.value === 'orchestra');
const isReplicaB = computed(() => mode.value === 'neotrail');
const isReplica = computed(() => isReplicaA.value || isReplicaB.value);
const isWaterfall = computed(() => audioOnly.value || mode.value !== 'dash');
const layoutOpen = ref(false);
const panelCount = computed(() => panelIds.filter(id => vizBg.layout[id]).length);
const vizTitle = computed(() => mode.value === 'orchestra' ? '镜头石阶' : mode.value === 'neotrail' ? 'JMBox 光尾' : mode.value === 'dash' ? '仪表盘' : '音符瀑布');
const vizCredit = computed(() => visualCredit(mode.value, t) || (mode.value === 'dash' ? t('播放同步') : t('Synthesia · 播放同步')));
function resetNeoTrail() { updateStyle('trail',{style:'original'}); bTilt.value = 60; bLinkMode.value = 'greedy'; bSingleArc.value = bSustain.value = bBalance.value = false; }

/* 缓存失效就重新查一次：`isConnected === false` 说明这个节点已被 v-if 移除/重建。
   （只查已缓存的那一个 id；画布不存在时返回 null，调用方负责判空。） */
function pickCanvas(id, cached) {
  if (cached && cached.isConnected) return cached;
  return document.getElementById(id) || null;
}
function grabCanvases() {
  cvs.roll = pickCanvas('vizRoll', null);
  cvs.spec = pickCanvas('vizSpectrum', null);
  cvs.scope = pickCanvas('vizScope', null);
  cvs.chord = pickCanvas('vizChord', null);
}
// 切换「仪表盘 ↔ 音符瀑布」会重建节点：等 DOM 更新完再抓一次；tick 里另有兜底
watch(isWaterfall, () => { nextTick(() => { try { grabCanvases(); } catch (e) {} }); });

function cssVar(name, fb) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fb;
  } catch (e) { return fb; }
}

let raf = null;
// ★ 必须是**对象**而不是 null：grabCanvases() 是给字段赋值（cvs.roll = …），
//   声明成 null 会在 onMounted 里抛 TypeError，而 `raf = requestAnimationFrame(tick)`
//   就在它后面 —— 循环永远不启动，仪表盘与瀑布流**一起**全白（用户实测就是这个）。
let cvs = { roll: null, spec: null, scope: null, chord: null };
let spec = [], specFrame = -1, scopeSamples = new Float32Array(0);
const harmonyIndex = computed(()=>performanceSong.value ? buildActiveIndex(performanceSong.value,vizBg.layout.pedal) : []);
watch([currentSong, mode, () => vizBg.layout.spectrum], () => { spec = []; specFrame = -1; });
// 帧间状态交给 core/viz.js 自己按需补齐字段（块、粒子、能量包络都在里面）
let rollState = {};
const quality = autoQuality();
const workload=useTasksStore();
let resourceCap=2, nextBudget=0;
function liveCap(now) {
  if(now>=nextBudget || now+2000<nextBudget){
    nextBudget=now+500;
    const reading=taskResources(workload.tasks,Date.now());
    resourceCap=reading?.pressure==='critical'?0:reading?.pressure==='low'?1:2;
  }
  return resourceCap;
}
const realTier = ref(2);
const flatFallback = ref(false);
const monitor = pianoMonitor(ensureAudio, () => bg.fx, state=>{
  if(state?.status==='error')app.toast(t('音色加载失败，请在音色工坊重新选择'),'warn');
  else app.toast(t('音色加载中，就绪后请重新按键'));
});
const hasLiveKeys = computed(() => !audioOnly.value && !isReplica.value && bg.fx.keysOn);
const canImmerse = computed(() => !!currentSong.value || hasLiveKeys.value);
function activeLayout() {
  return hasLiveKeys.value ? rollState.pianoLayout : null;
}
const keyboard = pianoInput(activeLayout, monitor.attack, handle => handle.stop());
function leavePiano() {
  keyboard.reset();
  rollState.pianoLayout = null;
  monitor.close();
}
function visibilityChanged() {
  if(document.hidden){
    keyboard.reset();
    if(raf)cancelAnimationFrame(raf);
    raf=null;lastPaint=0;
  }else if(foreground.value&&!raf)raf=requestAnimationFrame(tick);
}
function keyCursor(event) {
  keyboard.move(event);
  const layout = activeLayout();
  const r = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.cursor = layout && (event.clientY - r.top) * layout.height >= layout.top * r.height ? 'pointer' : '';
}
watch([currentSong, mode, () => bg.fx.keysOn, () => bg.fx.fullRange, wfZoom], leavePiano);
watch([()=>playbackSource.value.generation,()=>playbackSource.value.preset?.key],leavePiano);
watch(()=>app.playing,playing=>{if(!playing)leavePiano();});
let tdBuf = null, freqBuf = null;
function frequencies(analyser) {
  if (freqBuf?.length !== analyser.frequencyBinCount) freqBuf = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(freqBuf);
  return freqBuf;
}
watch(performanceSong, (song) => {
  rollState = {};
  disposeReplicas();
  if (foreground.value && !song && cvs.roll) clearCanvas(cvs.roll);
});
watch(audioOnly, () => {
  hidePanel();
  layoutOpen.value = false;
  syncWallpaper();
});

function clearCanvas(cv) {
  const w = cv.clientWidth || 200, h = cv.clientHeight || 120;
  const dpr = surfaceScale(w,h,window.devicePixelRatio);
  const W = Math.max(1,Math.floor(w * dpr)), H = Math.max(1,Math.floor(h * dpr));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function drawPanelHint(ctx,w,h,text) {
  if(rollState.energy>.02 || h<62) return;
  ctx.save();
  ctx.font='12px "Microsoft YaHei","Segoe UI",sans-serif';
  ctx.fillStyle=cssVar('--stone','#8395ad');
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  ctx.fillText(text,w/2,h*.22,w-20);
  ctx.restore();
}
function drawSpectrum(cv, analyser, seconds, light) {
  const {ctx:ctx2d,w,h}=clearCanvas(cv);
  const frame = Math.floor(seconds*24);
  if(frame<specFrame || frame>specFrame+5) spec=[];
  if(analyser && (frame!==specFrame || !spec.length)){
    if (spec.length) for(let skip=specFrame+1;skip<frame;skip++)spec.unshift(null);
    spec.unshift(liveRow(analyser,frequencies(analyser)));
    if(spec.length>48)spec.length=48;
    specFrame=frame;
  }
  paintFrequency(ctx2d,w,h,spec,Math.min(18000,(analyser?.context.sampleRate||48000)/2),light);
  if (!app.playing) drawPanelHint(ctx2d, w, h, t('播放时显示频谱'));
}

function drawScope(cv, analyser, light) {
  const {ctx:ctx2d,w,h}=clearCanvas(cv);
  if(analyser) {
    if(scopeSamples.length!==analyser.fftSize)scopeSamples=new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(scopeSamples);
  }
  paintWave(ctx2d,w,h,analyser?[scopeSamples]:[],analyser?.context.sampleRate,light);
  if (!app.playing) drawPanelHint(ctx2d, w, h, t('播放时显示波形'));
}

function drawIdle(cv, text) {
  const { ctx, w, h } = clearCanvas(cv);
  ctx.fillStyle = cssVar('--canvas', '#ffffff');
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = cssVar('--stone', 'rgba(10,10,10,.55)');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '11px "Microsoft YaHei", "Segoe UI", sans-serif';
  ctx.fillText(text, w / 2, h / 2);
}

// A recording has no note geometry. Use the same post-effects analyser as
// the dashboard, with logarithmic frequency bands and a centered waveform.
function drawAudioScene(cv, analyser) {
  const { ctx, w, h } = clearCanvas(cv);
  const bins = frequencies(analyser);
  const bars = Math.max(1, Math.min(96, Math.floor(w / 8)));
  const step = w / bars;
  const mid = h / 2;
  const ink = cssVar('--accent-sapphire', '#4689fb');
  const accent = cssVar('--accent-sky', '#62b6ff');
  const fill = ctx.createLinearGradient(0, mid, 0, h);
  fill.addColorStop(0, accent);
  fill.addColorStop(1, ink);
  ctx.save();
  ctx.fillStyle = fill;
  ctx.globalAlpha = .58;
  for (let i = 0; i < bars; i++) {
    const low = Math.floor((1 + bins.length) ** (i / bars) - 1);
    const high = Math.min(bins.length, Math.max(low + 1, Math.floor((1 + bins.length) ** ((i + 1) / bars) - 1)));
    let peak = 0;
    for (let k = low; k < high; k++) peak = Math.max(peak, bins[k]);
    const height = 1 + mid * .83 * peak / 255;
    ctx.fillRect(i * step + 1, mid - height, Math.max(1, step - 2), height * 2);
  }
  ctx.restore();
  ctx.beginPath();
  for (let i = 0; i < tdBuf.length; i++) {
    const x = w * i / (tdBuf.length - 1), y = mid + (tdBuf[i] - 128) * mid * .9 / 128;
    if (!i) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.lineWidth = 2;
  ctx.strokeStyle = ink;
  ctx.stroke();
  if (!app.playing && rollState.energy < .01) {
    ctx.fillStyle = cssVar('--text2', ink);
    ctx.textAlign = 'center';
    ctx.font = '14px "Segoe UI", sans-serif';
    ctx.fillText(t('播放时显示波形'), w / 2, mid - 24, Math.max(1, w - 32));
  }
}

function drawChord(cv, song, tick, hand, light) {
  const {ctx,w,h}=clearCanvas(cv);
  const notes=song?activeNotesAt(song,tick,{index:harmonyIndex.value,pitchedOnly:true}):[];
  for(const g of hand.gestures)if(g.end===Infinity)notes.push({midi:g.pitch,vel:g.vel});
  paintHarmony(ctx,w,h,notes,light);
}

function drawRoll(ctx2d, c, u, activeNotes, song, tick) {
  drawWaterfall2(ctx2d, c, u, song, tick, {
    state: rollState,
    tier: realTier.value, hand: keyboard.snapshot(),
    zoom: wfZoom.value,
    layout: vizBg.layout,
    showLyrics: true,
    lyricAt: '',
    activeNotes,
    energy: rollState.energy || 0,
    // 视效开关：与背景同源（stores/vizbg），导出页读同一份 —— 预览与成片才不会两幅画
    fx: vizBg.fxOpts(),
    theme: vizBg.vizTheme(),   // ★ 视觉主题（舞台/键面/材质）也走同一份设置
    // 背景只作用于音符瀑布（频谱/示波器/和弦仍是主题底）
    bg: vizBg.drawOpts(),
  });
  flatFallback.value = bg.fx.keysOn && bg.fx.keys3d && rollState.keyboardRenderer === '2d';
}

/* ---------------- 源码包 A/B：独立内置引擎 ----------------
 * 两者都接受「秒」而不是 tick；曲目字段与 tick→秒采用 replica 适配层（与导出共用）。
 * 引擎只负责画面，播放/计时/界面仍由本页原有逻辑管理。创建一次后按帧 renderAt/render，
 * 换曲、改选项、离开页面时销毁。 */
let vizA = null, vizASong = null, vizB = null, vizBSong = null;
let lastStageFrame = null;
const renderedStyle = ref('');
const stageError = ref(false);
const stageFallback = computed(() => isReplica.value && !audioOnly.value &&
  renderedStyle.value === 'original' &&
  stageStyles.value[isReplicaA.value ? stoneScene.value : 'trail'].style !== 'original');
function invalidateStageFrame() {
  lastStageFrame = null;
  renderedStyle.value = '';
  stageError.value = false;
}
function disposeA() {
  if (isReplicaA.value || lastStageFrame?.stage === vizA) invalidateStageFrame();
  try { vizA?.dispose?.(); } catch { /* The graphics context can already be gone. */ }
  vizA = vizASong = null;
}
function disposeB() {
  if (isReplicaB.value || lastStageFrame?.stage === vizB) invalidateStageFrame();
  try { vizB?.dispose?.(); } catch { /* The graphics context can already be gone. */ }
  vizB = vizBSong = null;
}
function disposeReplicas() { disposeA(); disposeB(); }
function liveStageOptions() {
  return {...stageOptions(), fx:vizBg.fxOpts(),onFallback(_error,backend) {
    if (backend === 'original') renderedStyle.value = 'original';
  }};
}
function secondsAtTick(song, tick) {
  try {
    if (song && typeof song.baseSec === 'function') {
      const v = Number(song.baseSec(tick));
      if (Number.isFinite(v)) return Math.max(0, v);
    }
  } catch (e) {}
  const tpb = Number(song && song.tpb) || 480;
  return Math.max(0, Number(tick) || 0) * 60 / (120 * tpb);
}
function drawStage(cv, song, seconds) {
  if (isReplicaA.value) {
    if (!vizA || vizASong !== song) {
      disposeA();
      vizA = liveStage(song,liveStageOptions(),false);
      vizASong = song;
    }
  } else if (!vizB || vizBSong !== song) {
    disposeB();
    vizB = liveStage(song,liveStageOptions(),true);
    vizBSong = song;
  }
  const stage = isReplicaA.value ? vizA : vizB;
  const old = lastStageFrame;
  const dpr = surfaceScale(cv.clientWidth,cv.clientHeight,window.devicePixelRatio);
  const reduced = document.documentElement.classList.contains('reduce-motion');
  if (old && old.stage === stage && old.cv === cv && old.seconds === seconds && !stage.needsFrame?.() &&
      old.w === cv.clientWidth && old.h === cv.clientHeight && old.dpr === dpr &&
      old.reduced === reduced && cv.width === Math.floor(old.w*dpr) && cv.height === Math.floor(old.h*dpr)) return;
  const { ctx, w, h } = clearCanvas(cv);
  // Short forward seeks while paused are discontinuities, too. The
  // original light trail otherwise retains particles from the old pose.
  if (!app.playing && old?.seconds !== seconds) stage.seek?.(seconds);
  if (isReplicaA.value) stage.draw(ctx, seconds, w, h, app.playing);
  else stage.render(ctx, seconds, w, h, app.playing);
  const stats=stage.getStats?.();
  renderedStyle.value=stats?.style||(stats?.thread==='worker'&&stats?.notes==null ? '' : 'original');
  lastStageFrame = {stage, cv, seconds, w, h, dpr, reduced};
}
watch(() => bg.fx, disposeReplicas, {deep:true});
watch(stageStyles,(next,old)=>{
  if(next[stoneScene.value]!==old[stoneScene.value])disposeA();
  if(next.trail!==old.trail)disposeB();
});
watch([stoneScene, aFocus, aLabels, aVoices, aPulse], disposeA);
watch([bTilt, bLinkMode, bSingleArc, bSustain, bBalance], disposeB);
// A scene owns its renderer and worker only while visible.
const modeAnim = ref(false);
let modeAnimRaf = 0, modeAnimTimer = 0;
function playModeSwitch() {
  modeAnim.value = false;
  cancelAnimationFrame(modeAnimRaf);
  clearTimeout(modeAnimTimer);
  modeAnimRaf = requestAnimationFrame(() => {
    modeAnim.value = true;
    modeAnimTimer = setTimeout(() => { modeAnim.value = false; }, 520);
  });
}
watch(mode, (m) => {
  // The waterfall can overwrite this very same canvas at the same tick.
  invalidateStageFrame();
  if (m !== 'orchestra') disposeA();
  if (m !== 'neotrail') disposeB();
  if (m === 'orchestra' || m === 'neotrail') hidePanel();
  playModeSwitch();
});


// 音乐能量：取自 AnalyserNode 的字节波形，与视频导出侧（viz.rmsAt）是同一个度量，
// 只是那边的信号源是解码后的 PCM。包络平滑把值存回 rollState，供绘制读取。
function readEnergy(syn) {
  const a = syn && syn.analyser;
  if (!a) return 0;
  if (!tdBuf || tdBuf.length !== a.fftSize) tdBuf = new Uint8Array(a.fftSize);
  a.getByteTimeDomainData(tdBuf);
  return rmsFromBytes(tdBuf);
}

// 高刷屏 rAF 可达 300fps：频谱/瀑布限流到 ~60fps（视觉无差别，省 5 倍 FFT 与绘制）
const MIN_FRAME_MS = 15;
let lastPaint = 0;
let lastAudioTry = 0;   // 音频引擎未就绪时的重试节流
// ★ 播放中 ctx 挂起看门狗：context 被环境半途压回 suspended 时 currentTick 冻结，
//   音符瀑布看起来「完全卡住」（2026-10-17 用户实测 5.2.0；启动体检覆盖不到半途）。
//   连续 ~1.2s 非 running 就自愈一次（store.healEngineDuringPlay：救不回来就重建并续播）。
let ctxBadSince = 0;
let ctxHealAt = 0;
function watchCtxDuringPlay(syn, now) {
  if (!syn || !syn.ctx) return;
  if (app.playing && syn.ctx.state !== 'running') {
    if (!ctxBadSince) ctxBadSince = now;
    if (now - ctxBadSince > 1200 && now - ctxHealAt > 5000) {
      ctxHealAt = now;
      ctxBadSince = 0;
      try { app.toast(t('音频引擎异常，正在自动恢复…')); } catch (e) {}
      try { Promise.resolve(app.healEngineDuringPlay()).catch(() => {}); } catch (e) {}
    }
  } else {
    ctxBadSince = 0;
  }
}
function tick(ts) {
  if(!foreground.value||document.hidden){raf=null;return;}
  raf = requestAnimationFrame(tick);
  const now = ts || performance.now();
  if (now - lastPaint < MIN_FRAME_MS) return;
  const dt = lastPaint ? Math.min(.15, (now - lastPaint) / 1000) : 1 / 60;
  const sampling=app.playing && !document.hidden && !audioOnly.value && !isReplica.value;
  realTier.value = Math.min(liveCap(now), quality(now, sampling && lastPaint ? now-lastPaint : 0, bg.fx.performanceTier));
  lastPaint = now;
  const syn = getSynth();
  const song = performanceSong.value;
  const player = getPlayer();
  const cursor = linked.position();
  const mapped = linked.clock.value ? cursor?.tick : player?.currentTick()??0;
  watchCtxDuringPlay(syn, now);
  // Stage scenes follow the score clock and never consume analyser data.
  cvs.roll = pickCanvas('vizRoll', cvs.roll);
  if (!syn && now - lastAudioTry > 2000) {
    lastAudioTry = now;
    try { ensureAudio(); } catch (e) { /* retry on the next timer */ }
  }
  if (!audioOnly.value && isReplica.value) {
    if (!stageError.value && song && cvs.roll?.clientWidth && cvs.roll.clientHeight) {
      // The linked clock already applied the anchors and the audio rate.
      // Avoid a round trip through MIDI ticks at tempo boundaries.
      const seconds = linked.clock.value ? cursor?.sec : secondsAtTick(song,mapped);
      try {
        if (Number.isFinite(seconds)) drawStage(cvs.roll,song,seconds);
        else { clearCanvas(cvs.roll);invalidateStageFrame(); }
      } catch (error) {
        // Even the original renderer can fail after device loss. Avoid
        // re-allocating every animation frame while audio keeps playing.
        disposeReplicas();
        cvs.roll.width = cvs.roll.height = 1;
        stageError.value = true;
        console.warn('[viz] Stage unavailable',error);
      }
    }
    return;
  }
  if (!isWaterfall.value) {
    cvs.spec = pickCanvas('vizSpectrum', cvs.spec);
    cvs.scope = pickCanvas('vizScope', cvs.scope);
    cvs.chord = pickCanvas('vizChord', cvs.chord);
  }
  const analyser = syn?.analyser;
  if (analyser) {
    rollState.energy = smoothEnergyDt(rollState.energy, readEnergy(syn), dt);
    window.__fufumidiVizEnergy = rollState.energy;
  }
  if (audioOnly.value) {
    if (cvs.roll?.clientWidth) {
      if (analyser) drawAudioScene(cvs.roll, analyser);
      else drawIdle(cvs.roll, t('播放时显示波形'));
    }
    return;
  }
  const playTick=mapped??0;
  const activeSong=mapped==null?null:song;
  if (!isWaterfall.value) {
    const light=lightPaper(cssVar('--canvas','#101826'));
    const hand=keyboard.snapshot();
    const seconds=linked.clock.value?app.curSec:app.playing&&song?song.baseSec(playTick):(syn?.ctx.currentTime??0);
    if(cvs.spec?.clientWidth)drawSpectrum(cvs.spec,analyser,seconds,light);
    if(cvs.scope?.clientWidth)drawScope(cvs.scope,analyser,light);
    if(cvs.chord?.clientWidth)drawChord(cvs.chord,activeSong,playTick,hand,light);
  }
  if (cvs.roll?.clientWidth && (song || mode.value === 'waterfall' || mode.value==='dash')) {
    const { ctx, w, h } = clearCanvas(cvs.roll);
    drawRoll(ctx,w,h,[],activeSong,playTick);
  }
}

/* ---------------- 沉浸模式 ---------------- */
// 进入时隐去顶栏 / 侧栏 / 播放栏，底部换成本页的 HUD 浮层；
// 退出时把这三处恢复成「进入之前的原样」（用户可能本来就关着侧栏）。
let barsSaved = null;
let measureTimers = [];

function setImmersive(on) {
  if (on === immersive.value) return;
  if (on && !canImmerse.value) return;
  immersive.value = on;
  if (on) {
    barsSaved = { sidebar: app.sidebarOpen, playerbar: app.playerbarOpen };
    app.sidebarOpen = false;
    app.playerbarOpen = false;
    app.ui.immersive = true;
    // 沉浸标记打在 <html> 上：外壳（分组标签/侧栏/播放栏）与滚动条由 styles.css 统一收掉，
    // 组件内的 scoped 样式够不到这些兄弟节点。
    document.documentElement.classList.add('fu-immersive');
    // 原生标题栏在 web 内容之外，CSS 藏不掉 —— 只有窗口真全屏能收掉它。
    try { window.fuBridge?.setFullScreen?.(true); } catch (e) {}
    // 全屏切换会改窗口尺寸，而画布尺寸是"读一次 clientWidth/Height"算出来的：
    // 立刻 + 120ms + 600ms 各重算一次，把过渡期间的空档也覆盖掉（实测只算一次会留底边）。
    const remeasure = () => {
      if (!foreground.value || !immersive.value) return;
      try { grabCanvases(); window.dispatchEvent(new Event('resize')); } catch (e) {}
    };
    nextTick(remeasure);
    measureTimers = [setTimeout(remeasure, 120), setTimeout(remeasure, 600)];
    pokeHud();
    app.toast(t('控件 3 秒无操作后自动淡出，移动鼠标或按 I 退出'));
  } else {
    measureTimers.forEach(timer=>clearTimeout(timer));
    measureTimers = [];
    onSeekEnd();
    if (barsSaved) {
      app.sidebarOpen = barsSaved.sidebar;
      app.playerbarOpen = barsSaved.playerbar;
      barsSaved = null;
    }
    app.ui.immersive = false;
    const de = document.documentElement;
    de.classList.remove('fu-immersive');
    de.classList.remove('fu-cursor-hidden');
    try { window.fuBridge?.setFullScreen?.(false); } catch (e) {}
    if (hudTimer) { clearTimeout(hudTimer); hudTimer = null; }
    hudOn.value = true;
  }
}
function toggleImmersive() { setImmersive(!immersive.value); }

// HUD 自动淡出：鼠标/按键一动就亮起来，静止 3 秒后隐去
const hudOn = ref(true);
let hudTimer = null;
function pokeHud() {
  if (!immersive.value) return;
  hudOn.value = true;
  if (hudTimer) clearTimeout(hudTimer);
  hudTimer = setTimeout(() => {
    hudTimer = null;
    if (!immersive.value || dragging.value || document.querySelector('.viz-hud [data-stage-options][aria-expanded=true]')) return;
    hudOn.value = false;
  }, 3000);
}

function onKey(e) {
  if (!foreground.value || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat ||
      e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('.overlay,.ed-modal-mask,[role="dialog"][aria-modal="true"],dialog[open],.st-menu,.viz-page [data-stage-options][aria-expanded=true]')) return;
  const tg = e.target;
  if (e.key === 'Escape' && fxPanel.value) {
    // Numeric editors and pointer cancellation consume Escape first. A native
    // select keeps its first Escape so closing the list cannot close the panel.
    if (fxPanelEl.value?.contains(tg) && (tg?.tagName==='SELECT' || tg?.isContentEditable ||
        ['text','color','search'].includes(tg?.type))) {
      fxPanelEl.value.querySelector('.fx-panel-head')?.focus({preventScroll:true});
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    hidePanel(e);
    return;
  }
  if (immersive.value && tg?.classList?.contains('hud-seek') && e.key === 'Escape') {
    e.preventDefault(); setImmersive(false); return;
  }
  if (tg && (/^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName) || tg.isContentEditable)) return;
  if (e.key === 'i' || e.key === 'I') { e.preventDefault(); toggleImmersive(); }
  else if (e.key === 'Escape' && immersive.value) { e.preventDefault(); setImmersive(false); }
}
function onPointerMove() { if (immersive.value) pokeHud(); }

/* 控件淡出时连**光标**一起藏（用户要求：按钮 / 进度条 / 光标都能完全隐藏）。
   光标藏不藏跟着 hudOn 走：动一下鼠标就回来，静止 3 秒后随控件一起消失。 */
watch([immersive, hudOn], ([im, on]) => {
  const de = document.documentElement;
  if (im && !on) de.classList.add('fu-cursor-hidden');
  else de.classList.remove('fu-cursor-hidden');
});

/* ---------------- HUD 进度条：拖动时显示本地值，不被播放头拉回 ---------------- */
const dragging = ref(false);
const dragVal = ref(0);
// seekRatio targets elapsed seconds. Tick ratios diverge from the slider
// as soon as the score contains tempo changes.
const hudProgress = computed(() => dragging.value ? dragVal.value :
  app.totalSec > 0 ? Math.max(0,Math.min(1,app.curSec/app.totalSec)) : 0);
function onSeekStart() { dragVal.value = hudProgress.value; dragging.value = true; }
function onSeekInput(e) {
  const r = parseFloat(e.target.value);
  dragVal.value = r;
  app.seekRatio(r);
}
function onSeekEnd() { dragging.value = false; if (immersive.value) pokeHud(); }

/* ---------------- 偏好持久化（与 fufumidi_fx / fufumidi_soundfont 同风格） ---------------- */
const LS_VIZ = 'fufumidi_viz';
function loadPrefs() {
  try {
    const s = JSON.parse(localStorage.getItem(LS_VIZ) || 'null');
    if (!s) return;
    if (typeof s.zoom === 'number' && isFinite(s.zoom)) wfZoom.value = Math.min(3, Math.max(0.4, s.zoom));
    if (['dash', 'waterfall', 'orchestra', 'neotrail'].includes(s.mode)) mode.value = s.mode;
    const stage = stagePrefs(s);
    aVoices.value = stage.aVoices;
    aPulse.value = stage.aPulse;
    bSustain.value = stage.bSustain;
    bBalance.value = stage.bBalance;
    if (typeof s.aFocus === 'boolean') aFocus.value = s.aFocus;
    if (['auto', 'all', 'off'].includes(s.aLabels)) aLabels.value = s.aLabels;
    if ([45, 60, 75].includes(s.bTilt)) bTilt.value = s.bTilt;
    if (s.bLinkMode === 'greedy' || s.bLinkMode === 'lookahead') bLinkMode.value = s.bLinkMode;
    if (typeof s.bSingleArc === 'boolean') bSingleArc.value = s.bSingleArc;
    if (s.fxPanelPos && typeof s.fxPanelPos.x === 'number' && typeof s.fxPanelPos.y === 'number') {
      fxPanelPos.value = { x: s.fxPanelPos.x, y: s.fxPanelPos.y, dock:docked(s.fxPanelPos.dock) };
    }
    if (s.fxPanelSize && typeof s.fxPanelSize.w === 'number' && s.fxPanelSize.w > 0) {
      fxPanelSize.value = { w: s.fxPanelSize.w, h: s.fxPanelSize.h || 0 };
    }
  } catch (e) {}
}
function savePrefs() {
  try {
    localStorage.setItem(LS_VIZ, JSON.stringify({
      zoom: wfZoom.value, mode: mode.value, fxPanelPos: fxPanelPos.value, fxPanelSize: fxPanelSize.value,
      ...stageOptions(false),
    }));
  } catch (e) {}
}
watch([wfZoom, mode, aFocus, aLabels, bTilt, bLinkMode, bSingleArc, aVoices, aPulse, bSustain, bBalance], savePrefs);

/* 窗口尺寸变化（含进出全屏 / 拖窗 / 缩放）→ 必须重算画布。
   原先没有任何 resize 监听：画布尺寸只在挂载与切模式时读一次，
   全屏后就会沿用旧高度，底部留出一条。 */
function onWindowResize() {
  if (!foreground.value) return;
  fitPanel();
  try { grabCanvases(); } catch (e) {}
  if (immersive.value) pokeHud();
}

onMounted(() => {
  foreground.value = true;
  loadPrefs();
  try { ensureAudio(); } catch (e) { /* 不支持 Web Audio 时仅渲染瀑布 */ }
  grabCanvases();
  window.addEventListener('keydown', onKey);
  window.addEventListener('mousemove', onPointerMove);
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('blur', keyboard.reset);
  document.addEventListener('visibilitychange', visibilityChanged);
  raf = requestAnimationFrame(tick);
});
// KeepAlive 保活期间停掉循环：频谱/瀑布每帧都要算 FFT 与大量绘制，
// 离开本页后继续跑会明显拖慢整个应用
// 动态壁纸的播放跟着"页面在不在台前"走：离开本页就暂停解码（别在看不见的地方烧 GPU）
onActivated(() => {
  foreground.value = true;
  grabCanvases();
  if (!raf) raf = requestAnimationFrame(tick);
  syncWallpaper();
});
onDeactivated(() => {
  spec=[];specFrame=-1;lastPaint=0;
  leavePiano();
  rollState = {};
  foreground.value = false;
  navigating.value=false;
  hidePanel();
  if (raf) cancelAnimationFrame(raf);
  raf = null;
  cancelAnimationFrame(modeAnimRaf);
  clearTimeout(modeAnimTimer);
  modeAnim.value = false;
  disposeReplicas();
  // KeepAlive retains the DOM. Release its pixel buffers until reactivated.
  for (const canvas of Object.values(cvs)) if (canvas) canvas.width = canvas.height = 1;
  setImmersive(false);
  vizBg.setWallActive(false);
});
onBeforeUnmount(() => {
  leavePiano();
  foreground.value = false;
  hidePanel();
  if (raf) cancelAnimationFrame(raf);
  raf = null;
  if (hudTimer) { clearTimeout(hudTimer); hudTimer = null; }
  cancelAnimationFrame(modeAnimRaf);
  clearTimeout(modeAnimTimer);
  disposeReplicas();
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('mousemove', onPointerMove);
  window.removeEventListener('resize', onWindowResize);
  window.removeEventListener('blur', keyboard.reset);
  document.removeEventListener('visibilitychange', visibilityChanged);
  setImmersive(false);
  vizBg.setWallActive(false);
  spec = [];
});
</script>

<template>
  <div class="page viz-page" :class="{ 'waterfall': isWaterfall, immersive, 'mode-swap': modeAnim }">
    <div class="viz-col">
      <div class="viz-hero card">
        <div class="vc-head" :class="{ 'hud-hidden': immersive && !hudOn }">
          <template v-if="audioOnly || mode!=='dash'"><span class="dot" style="background:var(--brand-coral)"></span><b>{{ audioOnly ? t('音频可视化') : t(vizTitle) }}</b></template>
          <span v-if="audioOnly" class="muted small" data-guide="viz-audio">{{ t('实时频谱与波形') }}</span>
          <template v-else>
          <button class="chip-btn" :class="{ 'active': mode === 'dash' }" data-guide="viz-modes" @click="mode = 'dash'">{{ t('仪表盘') }}</button>
          <button class="chip-btn" :class="{ 'active': mode === 'waterfall' }" data-guide="viz-waterfall" @click="mode = 'waterfall'">{{ t('瀑布流') }}</button>
          <button class="chip-btn" :class="{ 'active': isReplicaA }" :title="t('镜头跟随声部，石阶按乐器着色')" @click="mode = 'orchestra'">{{ t('镜头石阶') }}</button>
          <button class="chip-btn" :class="{ 'active': isReplicaB }" :title="t('三维光尾与粒子')" @click="mode = 'neotrail'">{{ t('光尾') }}</button>
          <!-- 配色原本是工具栏上一个单独循环的 chip；用户要求「配色归入视效」——
               它本来就是视效的一部分（轨道色 / 按音高推导的两套 HSL），现在住进视效面板。 -->
          <!-- 背景：主题 / 纯色 / 图片 / 透明（叠加层）。SeeMusic 那类软件把"背景图 + 模糊"
               当成主要观感开关，这里补上；透明档配合导出即可当 OBS 叠加层。 -->

          <!-- 视效：3D 键盘 / 粒子光效 / 落键光柱 / 击键光带 / 音符质感。
               参考 SeeMusic、Synthesia、Lumiric Stage 那类瀑布流的语言：
               「灯、粒子、键的厚度」才是观感差异，而不是把音符块画得更大。 -->
          <button v-if="!isReplica" class="chip-btn" :class="{ active: fxPanel }" data-guide="viz-fx" :title="t('瀑布流视效（配色 / 3D 键盘 / 粒子 / 光柱 / 光带 / 质感）')" :aria-expanded="fxPanel" aria-haspopup="dialog" @click="toggleFxPanel">
            <Icon name="spark" :size="12" />{{ t('视效') }}
          </button>
          </template>
          <span style="flex:1"></span>
          <template v-if="!audioOnly && !isReplica">
            <button class="chip-btn" v-if="!immersive" :class="{active: layoutOpen}" :aria-expanded="layoutOpen" @click="layoutOpen = !layoutOpen">{{ t('画面布局') }}</button>
            <button class="chip-btn" @click="wfZoom = Math.max(0.4, +(wfZoom - 0.1).toFixed(2))">−</button>
            <span class="vc-zoom">{{ Math.round(wfZoom * 100) }}%</span>
            <button class="chip-btn" @click="wfZoom = Math.min(3, +(wfZoom + 0.1).toFixed(2))">+</button>
          </template>
          <button v-if="!audioOnly&&!immersive" ref="navButton" class="chip-btn" data-guide="viz-nav" :disabled="!currentSong"
                  :class="{active:navigating}" :aria-pressed="navigating" :title="t('临时查看画面，导出保持原构图')" @click="navigating=!navigating">
            {{t('镜头导航')}}
          </button>
          <button class="chip-btn" :disabled="!immersive && !canImmerse" data-guide="viz-immersive" :title="t('沉浸模式')" @click="toggleImmersive">
            <Icon name="expand" :size="13" />{{ t('沉浸模式') }}
          </button>
          <span class="muted small" style="margin-left:10px">{{ linked.problem.value ? t('MIDI 已更改，请重新选择') : linked.clock.value ? t('MIDI 联动')+' · '+linked.choice.value.midi?.name : audioOnly ? t('转录为 MIDI 后可切换音符视图') : vizCredit }}</span>
          <span v-if="stageFallback" role="status" class="muted small">{{ t('增强场景暂不可用，已切回原版') }}</span>
          <template v-if="stageError && isReplica && !audioOnly">
            <span role="status" class="muted small">{{ t('渲染失败') }}</span>
            <button class="chip-btn" @click="invalidateStageFrame">{{ t('重试') }}</button>
          </template>
        </div>
        <VizLayoutControls v-if="layoutOpen && !isReplica && !immersive" :dashboard="mode === 'dash'" />
        <div v-if="!audioOnly && isReplica && !immersive" class="viz-replica-bar">
          <template v-if="isReplicaA">
            <StoneSceneSelect />
            <StageStyleControls :scene="stoneScene" />
            <span class="muted small">{{ t('镜头') }}</span>
            <button class="chip-btn" :class="{ active: aFocus }" @click="aFocus = true">{{ t('自适应') }}</button>
            <button class="chip-btn" :class="{ active: !aFocus }" @click="aFocus = false">{{ t('固定') }}</button>
            <button class="chip-btn" :class="{active:aVoices}" :aria-pressed="aVoices" @click="aVoices=!aVoices">{{ t('声部编队') }}</button>
            <button class="chip-btn" :class="{active:aPulse}" :disabled="!aFocus" :aria-pressed="aPulse" @click="aPulse=!aPulse">{{ t('重拍镜头') }}</button>
            <template v-if="stoneScene!=='court' || stageStyles.court.style==='original'">
            <span class="muted small">{{ t('标签') }}</span>
            <button v-for="lm in LABEL_MODES"  :key="lm.id" class="chip-btn" :class="{ active: aLabels === lm.id }" @click="aLabels = lm.id">{{ t(lm.label) }}</button>
            </template>
          </template>
          <template v-else>
            <StageStyleControls scene="trail" />
            <span class="muted small">{{ t('倾斜') }}</span>
            <button v-for="deg in [45, 60, 75]" :key="deg" class="chip-btn" :class="{ active: bTilt === deg }" @click="bTilt = deg">{{ deg }}°</button>
            <span class="muted small">{{ t('连接') }}</span>
            <button class="chip-btn" :class="{ active: !bSingleArc && bLinkMode === 'greedy' }" @click="bLinkMode = 'greedy';bSingleArc=false">{{ t('贪心') }}</button>
            <button class="chip-btn" :class="{ active: !bSingleArc && bLinkMode === 'lookahead' }" @click="bLinkMode = 'lookahead';bSingleArc=false">{{ t('前瞻') }}</button>
            <button class="chip-btn" :class="{ active: bSingleArc }" @click="bSingleArc = !bSingleArc">{{ t('单弧线') }}</button>
            <button class="chip-btn" :class="{active:bSustain}" :aria-pressed="bSustain" @click="bSustain=!bSustain">{{ t('踏板光尾') }}</button>
            <button class="chip-btn" :class="{active:bBalance}" :aria-pressed="bBalance" @click="bBalance=!bBalance">{{ t('密集段限光') }}</button>
            <button class="chip-btn" @click="resetNeoTrail">{{ t('原版默认') }}</button>
          </template>
        </div>
        <!-- ★ 沉浸模式不显示这条：沉浸态的 .vc-head 是绝对定位浮层，设置条留在文档流里会与它重叠，
             而且浅色控件压在满屏画面上很突兀。退出沉浸后设置条原样回来。 -->

        <!-- 视效面板内容（原来在文档流里，现在整体搬进上面的浮层）：
             ① 主题（含用户自定义主题的命名/删除）② 参数滑块 ③ 特效开关 ④ 取色/配色/调色
             ★ 所有值都住在 stores/vizbg，导出页读同一份 —— 预览与成片必须是一幅画。 -->
          <!-- ★ 视效面板：独立浮层 + 可拖动（2026-10-17）。
               放在文档流里会把画布挤矮，调参数时看不见效果；浮层化后画布保持满幅，
               面板可以拖到不挡视线的地方。拖动手柄**只有标题栏**，滑块/色块照常点。 -->
          <Teleport to="body">
            <div v-if="fxPanel" ref="fxPanelEl" role="dialog" :aria-label="t('视效面板')" class="fx-panel"
                 :style="{
                   left: fxPanelPos.x + 'px', top: fxPanelPos.y + 'px',
                   width: fxPanelSize.w ? fxPanelSize.w + 'px' : '', height: fxPanelSize.h ? fxPanelSize.h + 'px' : '',
                 }">
              <div class="fx-panel-head" :class="{dragging:panelDragging}" tabindex="0" :aria-label="t('拖动标题移动面板')"
                   :title="t('拖动标题移动面板')" @pointerdown="onPanelDown" @keydown="keyPanel">
                <Icon name="spark" :size="13" />
                <b>{{ t('视效') }}</b>
                <span style="flex:1"></span>
                <select :value="fxPanelPos.dock" class="fx-dock" :aria-label="t('面板停靠')" @change="dockPanel($event.target.value)">
                  <option value="free">{{t('浮动')}}</option><option value="left">{{t('左侧')}}</option>
                  <option value="right">{{t('右侧')}}</option><option value="top">{{t('顶部')}}</option>
                  <option value="bottom">{{t('底部')}}</option>
                </select>
                <button class="chip-btn" type="button" :title="t('位置与尺寸')" :aria-label="t('位置与尺寸')"
                  :aria-expanded="panelFields" :class="{active:panelFields}" @click="panelFields=!panelFields">
                  <Icon name="sliders" :size="14"/>
                </button>
                <button class="chip-btn" :title="t('重置布局')" @click="resetPanelPos">{{ t('复位') }}</button>
                <button class="chip-btn" :title="t('关闭')" :aria-label="t('关闭')" @click="hidePanel"><Icon name="close" :size="13" /></button>
              </div>
              <div class="fx-panel-body">
                <div v-if="panelFields" class="fx-fields" role="group" :aria-label="t('位置与尺寸')">
                  <label v-for="(name,key) in positionFields" :key="key">
                    <span>{{t(name)}} · px</span>
                    <input type="number" step="1" min="0" :value="fieldValues[key]" :disabled="panelDragging"
                      @change="editField(key,$event.target)"
                      @keydown.enter.prevent.stop="$event.target.blur()"
                      @keydown.esc.prevent.stop="$event.target.value=fieldValues[key]; $event.target.blur()"/>
                  </label>
                </div>
          <WaterfallControls v-if="!audioOnly && !isReplica" :tier="realTier" :fallback="flatFallback" />
          <div class="viz-bg-bar">
            <span class="muted small">{{ t('视效主题') }}</span>
            <!-- 内置主题 = 视觉主题（舞台/键面/音符材质/后处理整包换）；用户主题带 user 标记 -->
            <button v-for="th in vizBg.themeList()" :key="th.k" class="chip-btn"
                    :class="{ active: vizBg.themeName === th.k }" @click="vizBg.applyTheme(th.k)">{{ t(th.label) }}</button>
            <input class="viz-theme-input" v-model="fxThemeInput" :placeholder="t('新主题名')"
                   @keydown.enter="saveThemeAs" />
            <button class="chip-btn" :title="t('把当前参数存成自定义主题（名字你定）')" @click="saveThemeAs">
              <Icon name="save" :size="12" />{{ t('存为主题') }}
            </button>
            <button v-if="vizBg.userThemes[vizBg.themeName]" class="chip-btn"
                    :title="t('删除这个自定义主题')" @click="vizBg.deleteTheme(vizBg.themeName)">✕</button>
            <span style="flex:1"></span>
            <button class="chip-btn" :title="t('全部打开')" @click="vizBg.resetFx(true)">{{ t('全开') }}</button>
            <button class="chip-btn" :title="t('全部关掉（回到旧观感）')" @click="vizBg.resetFx(false)">{{ t('全关') }}</button>
          </div>
          <div class="viz-bg-bar">
            <span class="muted small">{{ t('视效参数') }}</span>
            <template v-for="p in vizBg.FX_PARAMS.filter(row => !['partScale','bloom','persp'].includes(row.k))" :key="p.k">
              <span class="muted small" :title="fxParamLocked(p) ? t('这项只在「3D 键盘」开启时生效') : ''">{{ t(p.label) }}</span>
              <NumSlider :model-value="fxNum(p.k)" :default-value="FX_DEFAULTS[p.k]" :aria-label="t(p.label)" @update:model-value="v2 => vizBg.setFxAny(p.k, +v2)"
                         :min="p.min" :max="p.max" :step="p.step" range-style="width:74px" :input-width="54" no-input
                         :disabled="fxParamLocked(p)" />
            </template>
          </div>
          <div class="viz-bg-bar">
            <span class="muted small">{{ t('特效') }}</span>
            <button v-for="f in fxItems" :key="f.k" class="chip-btn"
                    :class="{ active: !!(bg.fx && bg.fx[f.k]) }" :title="t(f.hint)"
                    @click="vizBg.setFx(f.k, !(bg.fx && bg.fx[f.k]))">{{ t(f.label) }}</button>
            <span class="muted small" style="margin-left:6px">{{ t('取色') }}</span>
            <button v-for="m in COLOR_MODES" :key="m.k" class="chip-btn"
                    :class="{ active: colorMode === m.k }"
                    :title="t('色相从哪来')" @click="vizBg.setFxAny('colorMode', m.k)">{{ t(m.label) }}</button>
            <span class="muted small" style="margin-left:6px">{{ t('配色预设') }}</span>
            <button v-for="cp in COLOR_PRESETS" :key="cp.k" class="chip-btn"
                    :class="{ active: colorPreset === cp.k }"
                    :title="t('填一组色相参数，填完还能继续拖滑块')" @click="applyColorPreset(cp)">{{ t(cp.label) }}</button>
            <template v-if="colorMode === 'hand' || colorMode === 'duet'">
              <span class="muted small" style="margin-left:6px">{{ t(colorMode === 'duet' ? '第一色' : '左手') }}</span>
              <input type="color" class="viz-color" :value="fxColor('handL')" :aria-label="t('左手颜色')"
                     @input="vizBg.setFxAny('handL', $event.target.value)">
              <span class="muted small">{{ t(colorMode === 'duet' ? '第二色' : '右手') }}</span>
              <input type="color" class="viz-color" :value="fxColor('handR')" :aria-label="t('右手颜色')"
                     @input="vizBg.setFxAny('handR', $event.target.value)">
            </template>
            <template v-else-if="colorMode === 'vel'">
              <span class="muted small" style="margin-left:6px">{{ t('弱') }}</span>
              <input type="color" class="viz-color" :value="fxColor('velLow')" :aria-label="t('弱力度颜色')"
                     @input="vizBg.setFxAny('velLow', $event.target.value)">
              <span class="muted small">{{ t('强') }}</span>
              <input type="color" class="viz-color" :value="fxColor('velHigh')" :aria-label="t('强力度颜色')"
                     @input="vizBg.setFxAny('velHigh', $event.target.value)">
            </template>
          </div>
          <div class="viz-bg-bar">
            <span class="muted small">{{ t('调色') }}</span>
            <template v-for="p in colorParams" :key="p.k">
              <span class="muted small">{{ t(p.label) }}</span>
              <NumSlider :model-value="fxNum(p.k)" :default-value="FX_DEFAULTS[p.k]" :aria-label="t(p.label)" @update:model-value="v2 => vizBg.setFxAny(p.k, +v2)"
                         :min="p.min" :max="p.max" :step="p.step" range-style="width:74px" :input-width="54" no-input />
            </template>
            <span style="flex:1"></span>
            <button class="chip-btn" :title="t('配色参数回到默认（取色方式=轨道色）')" @click="resetColors">{{ t('配色重置') }}</button>
          </div>
              </div>
              <button type="button" data-panel-resize :aria-label="t('调整面板大小')" :title="t('调整面板大小')"
                :class="['fx-resize',fxPanelPos.dock]" @pointerdown="onPanelDown" @keydown="keyPanel"></button>
            </div>
          </Teleport>
        <div class="vc-body" :class="{ 'bd-canvas': bg.mode === 'transparent' || bg.mode === 'we', reviewing:navigating }">
          <iframe v-if="!audioOnly && bg.mode === 'we' && bg.weUrl" class="viz-we-bg" :src="bg.weUrl" allow="autoplay" aria-hidden="true"></iframe>
          <!-- ★ 画布自己有一层 CSS 底色（.vc-body canvas 的 background）—— 透明档只 clearRect
               是没用的，元素底色照样透不出来。所以透明档必须把画布元素的底色也去掉，
               并由容器铺 --canvas（否则透出的是卡片那层半透明白，和沉浸态不一致）。 -->
          <canvas id="vizRoll" style="touch-action:none" :data-stage-rendered="renderedStyle || undefined"
                  @contextrestored="invalidateStageFrame"
                  @pointerenter="activeLayout() && monitor.warm()" @pointerdown="keyboard.down" @pointermove="keyCursor" @pointerup="keyboard.stop"
                  @pointercancel="keyboard.stop" @lostpointercapture="keyboard.stop" :class="{ 'cv-transparent': bg.mode === 'transparent' || bg.mode === 'we' }"></canvas>
          <VizNavControls v-if="navigating" @close="endNavigation"/>
          <div v-if="!currentSong && isReplica" class="viz-empty" role="status">
            <b>{{ t('还没有可播放的曲目') }}</b>
            <span>{{ t('载入一首曲目后，这里会显示音符瀑布与实时频谱。') }}</span>
            <button class="btn sm" @click="app.setView('music')">{{ t('去曲库') }}</button>
          </div>
          <div v-if="immersive" class="viz-hud" :class="{ 'hud-hidden': !hudOn }" @focusin="pokeHud" @keydown="pokeHud">
            <button v-if="currentSong" class="hud-btn" :title="app.playing ? t('暂停') : t('播放')" @click="app.togglePlay()">
              <Icon :name="app.playing ? 'pause' : 'play'" :size="18" />
            </button>
            <span v-if="currentSong" class="hud-time">{{ app.curStr }} / {{ app.totalStr }}</span>
            <span v-else-if="hasLiveKeys" class="hud-name">{{ t('点击琴键演奏，按住拖动可滑奏') }}</span>
            <input v-if="currentSong" class="hud-seek" type="range" min="0" max="1" step="0.0001" :aria-label="t('播放进度')"
                   :value="hudProgress" @pointerdown="onSeekStart" @pointerup="onSeekEnd"
                   @pointercancel="onSeekEnd" @lostpointercapture="onSeekEnd" @blur="onSeekEnd" @input="onSeekInput">
            <template v-if="!audioOnly && isReplica">
              <StoneSceneSelect v-if="isReplicaA" />
              <StageStyleControls :scene="isReplicaA ? stoneScene : 'trail'" @panel-close="pokeHud" />
            </template>
            <button v-else-if="!audioOnly" class="hud-btn" :title="t('视效面板')" :aria-expanded="fxPanel" aria-haspopup="dialog" @click="toggleFxPanel"><Icon name="spark" :size="14" /></button>
            <span v-if="currentSong" class="hud-name">{{ currentSong.name }}</span>
            <button class="hud-btn hud-exit" :title="t('退出沉浸模式（Esc）')" @click="setImmersive(false)">
              <Icon name="close" :size="14" />{{ t('退出') }}
            </button>
          </div>
        </div>
      </div>

      <div class="viz-grid" v-if="!isWaterfall" :style="{ '--panels': panelCount }">
        <div v-if="vizBg.layout.spectrum" class="viz-card card">
          <div class="vc-head"><span class="dot" style="background:var(--brand-blue)"></span><b>{{ t('频谱瀑布') }}</b><span class="muted small" style="margin-left:auto">{{ t('竖直下落') }}</span></div>
          <div class="vc-body"><canvas id="vizSpectrum"></canvas></div>
        </div>
        <div v-if="vizBg.layout.scope" class="viz-card card">
          <div class="vc-head"><span class="dot" style="background:var(--brand-purple)"></span><b>{{ t('波形示波器') }}</b><span class="muted small" style="margin-left:auto">{{ t('时域') }}</span></div>
          <div class="vc-body"><canvas id="vizScope"></canvas></div>
        </div>
        <div v-if="vizBg.layout.chord" class="viz-card card">
          <div class="vc-head"><span class="dot" style="background:var(--brand-magenta)"></span><b>{{ t('实时和弦') }}</b><span class="muted small" style="margin-left:auto">{{ t('播放同步') }}</span></div>
          <div class="vc-body"><canvas id="vizChord"></canvas></div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page.viz-page, .viz-page { display: flex; flex-direction: column; height: 100%; min-height: 0; width: 100%; max-width: none; box-sizing: border-box; }
.viz-col { display: flex; flex-direction: column; gap: var(--sp-4); height: 100%; min-height: 0; }
.viz-hero { display: flex; flex-direction: column; min-height: 0; position: relative; }
.viz-hero .vc-body { height: 46vh; min-height: 260px; position: relative; }
/* 卡片列用 minmax(0,1fr)：canvas 的内在宽度（300px）会把纯 1fr 撑破并横向裁切 */
.viz-grid { display: grid; grid-template-columns: repeat(var(--panels), minmax(0, 1fr)); gap: var(--sp-4); }
.viz-card { min-width: 0; padding: var(--sp-3); }
.viz-grid .vc-head { margin-bottom: var(--sp-2); gap: var(--sp-2); }
.viz-grid .vc-head .dot { height: 12px; width: 3px; border-radius: var(--r-pill); }
.viz-grid canvas { border: 0; border-radius: var(--r-md); }
.viz-card .vc-body { height: clamp(112px, 18vh, 214px); }
/* Size the desk against the available work area, after the player and tasks. */
.viz-page:not(.waterfall):not(.immersive) .viz-col {
  container-type: size; overflow-y: auto; min-width: 0;
}
.viz-page:not(.waterfall):not(.immersive) .viz-hero { flex: 1 0 auto; }
.viz-page:not(.waterfall):not(.immersive) .viz-hero .vc-body {
  flex: 1 0 156px; height: auto; min-height: 156px;
}
.viz-page:not(.waterfall):not(.immersive) .viz-grid { flex: 0 0 auto; }
.viz-grid .vc-head { white-space: nowrap; }
@container (min-height: 340px) {
  .viz-card .vc-body { height: clamp(96px, 24cqh, 216px); }
}
@container (max-height: 530px) {
  .viz-grid, .viz-hero.card { gap: var(--sp-2); }
  .viz-grid .viz-card, .viz-hero.card { padding: var(--sp-2); }
  .viz-grid .vc-head, .viz-hero .vc-head { margin-bottom: var(--sp-1); }
}
@container (max-width: 780px) {
  .viz-grid { gap: var(--sp-2); }
  .viz-grid .vc-head .muted { display:none; }
  .viz-grid .viz-card { padding: var(--sp-2); }
}
@container (max-width: 565px) {
  .viz-grid { grid-template-columns: repeat(min(2, var(--panels)), minmax(0, 1fr)); }
  .viz-grid .viz-card:nth-child(3) { grid-column: 1 / -1; }
  .viz-grid .viz-card .vc-body { height: 105px; }
}
@container (max-width: 360px) { .viz-grid { grid-template-columns: minmax(0, 1fr); } }
.vc-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 10px; font-size: var(--fs-md); font-weight: 600; color: var(--ink); flex-wrap: wrap; }
.vc-head b { letter-spacing: -0.2px; }
.vc-head .vc-zoom { font-size: var(--fs-xs); min-width: 44px; text-align: center; font-weight: 500; }
.viz-empty { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:var(--sp-3); border:1px dashed var(--hairline); border-radius:var(--r-sm); background:color-mix(in srgb, var(--canvas) 82%, transparent); z-index:2; text-align:center; padding:20px; }
.viz-empty b { font-size:var(--fs-md); color:var(--text); }
.viz-empty span { font-size:var(--fs-sm); color:var(--text3); max-width:420px; }
.vc-body canvas { width: 100%; height: 100%; display: block; border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--canvas); }
.chip-btn.active { background: var(--accent); color: var(--on-accent); }
/* 背景设置条：低调的一行，不抢画面 */
.viz-bg-bar { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; padding: 6px 12px 8px; font-size: var(--fs-sm);
              border-bottom: 1px solid var(--hairline); margin-bottom: 2px; }
.viz-bg-bar input[type=range] { accent-color: var(--accent); }
.viz-theme-input {
  width: 108px; height: 24px; padding: 0 8px; font-size: var(--fs-sm);
  border: 1px solid var(--hairline); border-radius: var(--r-sm);
  background: var(--surface); color: var(--ink);
}
.viz-bg-color { width: 28px; height: 22px; padding: 0; border: 1px solid var(--border); border-radius: var(--r-sm); background: transparent; }
.viz-page.waterfall .viz-grid { display: none; }
.viz-page.waterfall .viz-hero { flex: 1; }
/* 全屏瀑布流：不写死 vh 魔法数，直接吃掉剩余高度（窗口变化时自适应） */
.viz-page.waterfall .viz-hero .vc-body { flex: 1; height: auto; min-height: 300px; }

/* ---- 沉浸模式：去掉卡片壳，画面铺满主区，控件浮在画面上并自动淡出 ---- */
/* ★ 沉浸态的底色必须与非沉浸的透明档**完全一致**（用户实测：两边背景不一样）。
   统一用 --canvas：非沉浸那边由 .vc-body.bd-canvas 铺同色，两边看起来才是同一个背景。
   HUD 的可读性靠它自己的深色渐变 + 深色 chip 解决，不靠整块改底色。 */
/* ★ fixed + inset:0：实测旧写法在沉浸态下画面**下移 61px（顶栏高度）、右侧留 10px（滚动条槽）**——
   只写 padding:0/max-width:none 管不到父容器的内边距与滚动条。铺满由这里保证，不靠外层。 */
.viz-page.immersive { position: fixed; inset: 0; z-index: 30; padding: 0; max-width: none; background: var(--canvas); }
.viz-page.immersive .viz-hero {
  border: 0; border-radius: 0; background: transparent; box-shadow: none; padding: 0;
}
.vc-body canvas.cv-transparent { background: transparent; }
.viz-we-bg { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; pointer-events: none; z-index: 0; }
.vc-body canvas { position: relative; z-index: 1; }
.vc-body.reviewing { overflow:hidden; }
.vc-body.reviewing #vizRoll { pointer-events:none; transform:var(--review-frame,none); will-change:transform; }
.vc-body.bd-canvas { background: var(--canvas); }
.viz-page.immersive .vc-body canvas { border: 0; border-radius: 0; }
/* ★ 高度链必须显式到底：.vc-body 靠 flex:1 撑，而 .viz-col/.viz-hero 若没有 100%，
   全屏切换（窗口从 1268×785 变 1536×960）时会把画布留出一条底边（用户实测反馈「底部有一点没挡住」）。
   这里把整条链钉死，并让画布 block 化、去掉任何边框/圆角带来的 1~2px 误差。 */
.viz-page.immersive,
.viz-page.immersive .viz-col,
.viz-page.immersive .viz-hero { height: 100%; }
.viz-page.immersive .viz-hero { display: flex; flex-direction: column; }
.viz-page.immersive .vc-body { flex: 1 1 auto; min-height: 0; height: auto; }
.viz-page.immersive .vc-body canvas { display: block; width: 100%; height: 100%; }
.viz-page.immersive .viz-hero > .vc-head {
  position: absolute; top: 0; left: 0; right: 0; z-index: 3;
  margin: 0; padding: 8px 14px;
  background: linear-gradient(to bottom, rgba(0, 0, 0, .5), rgba(0, 0, 0, 0));
  color: var(--on-accent);
  transition: opacity var(--motion-slow) var(--ease-out);
}
/* 沉浸态的控件压在画面之上：统一改成白色系，深浅主题下都能读 */
/* 沉浸态底色可能是浅色（--canvas）：chip 用**深色半透明** + 白字，浅底深底都读得清 */
.viz-page.immersive .vc-head .chip-btn {
  background: rgba(0, 0, 0, .45);
  border-color: rgba(255, 255, 255, .22);
  color: var(--on-accent);
}
.viz-page.immersive .vc-head .chip-btn:hover { background: rgba(0, 0, 0, .62); }
.viz-page.immersive .vc-head .chip-btn.active { background: var(--btn-bg); color: var(--btn-fg);   /* 反相实心：深色档下原来写死近黑，等于看不清 */ }
.viz-page.immersive .vc-head .muted,
.viz-page.immersive .vc-head .vc-zoom { color: rgba(255, 255, 255, .82); }

.viz-hud {
  position: absolute; left: 0; right: 0; bottom: 0; z-index: 3;
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 10px 16px;
  background: linear-gradient(to top, rgba(0, 0, 0, .52), rgba(0, 0, 0, 0));
  color: var(--on-accent);
  transition: opacity var(--motion-slow) var(--ease-out);
}
.viz-hud:has(.scene-style) { flex-wrap: wrap; }
.viz-hud:has(.scene-style) .hud-name { flex: 0 1 auto; max-width: 18%; }
.viz-hud:has(.scene-style) .hud-seek { min-width: 110px; }
.viz-hud > .select-input { width: auto; }
.hud-btn {
  display: inline-flex; align-items: center; gap: var(--sp-2);
  flex: none;
  padding: 7px 12px; border: 1px solid rgba(255, 255, 255, .24);
  border-radius: var(--r-pill);
  background: rgba(255, 255, 255, .16); color: var(--on-accent);
  font-size: var(--fs-md); font-weight: 600; cursor: pointer;
}
.hud-btn:hover { background: rgba(255, 255, 255, .28); }
.hud-time { flex: none; font-size: var(--fs-sm); font-variant-numeric: tabular-nums; opacity: .92; }
.hud-name { flex: none; max-width: 32%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-md); font-weight: 600; opacity: .92; }
.hud-seek { flex: 1; min-width: 0; accent-color: var(--on-accent); }
.hud-exit { margin-left: auto; }
/* 静止后整层隐去：只留画面 */
.hud-hidden { opacity: 0; pointer-events: none; }

/* ---------------- 视效面板（浮层 + 可拖动） ----------------
   Teleport 到 body，所以这里不能用祖先选择器定位；靠 position:fixed + 高 z-index。
   玻璃质感：半透明底 + 背景模糊，压在画面上也能看清下面的音符。 */
.fx-panel {
  position: fixed;
  z-index: 4200;
  display:flex;
  flex-direction:column;
  width: min(560px, 92vw);
  min-width: min(330px,96vw);
  max-width: 96vw;
  max-height: 86vh;
  overflow:hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--ui-popover);
  box-shadow: 0 18px 50px rgba(0, 0, 0, .45);
  color: var(--ink);
}
.fx-panel-head {
  display: flex; flex-wrap:wrap; align-items: center; gap: var(--sp-2);
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
  cursor: grab;
  flex:none;
  user-select: none;
  touch-action: none;          /* 拖动时不要触发页面滚动/手势 */
  position: sticky; top: 0;
  background: inherit;
  border-radius: var(--r-md) var(--r-md) 0 0;
}
.fx-fields {display:grid;grid-template-columns:repeat(auto-fit,minmax(98px,1fr));gap:var(--sp-2);
  padding:var(--sp-2) var(--sp-3);border-bottom:1px solid var(--ui-edge)}
.fx-fields label {min-width:0;display:grid;gap:3px;color:var(--ui-muted);font-size:var(--fs-xs)}
.fx-fields input {min-width:0;width:100%;padding:4px 6px;border:1px solid var(--ui-edge);
  border-radius:var(--r-sm);background:var(--ui-field);color:var(--ink);font-variant-numeric:tabular-nums}
.fx-panel-head b { font-size: var(--fs-md); }
.fx-panel-head.dragging { cursor:grabbing; }
.fx-panel-head:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.fx-dock { padding:3px 6px; color:var(--ink); background:var(--ui-field); border:1px solid var(--ui-edge); border-radius:var(--r-sm); font-size:var(--fs-sm); }
.fx-panel-head .chip-btn { cursor: pointer; }
.fx-panel-body { display:flex; flex:1 1 auto; min-height:0; flex-direction:column; padding-bottom:16px; overflow:auto; overscroll-behavior:contain; }
.fx-panel-body > * { flex:none; }
.fx-resize { position:absolute; width:22px; height:22px; right:0; bottom:0; padding:0; background:transparent; border:0; touch-action:none; cursor:nwse-resize; }
.fx-resize::after { content:''; position:absolute; inset:9px 5px 5px 9px; border-right:3px double var(--ui-muted); border-bottom:3px double var(--ui-muted); }
.fx-resize:hover::after { border-color:var(--accent); }
.fx-resize.right { left:0; right:auto; transform:scaleX(-1); cursor:nesw-resize; }
.fx-resize.bottom { top:0; bottom:auto; transform:scaleY(-1); cursor:nesw-resize; }
/* 面板里的控件比工具条里更紧凑：窄面板下换行次数少一半 */
.fx-panel-body .viz-bg-bar { padding: 5px 10px 6px; gap: var(--sp-2); }
.fx-panel-body .chip-btn { padding: 3px 8px; font-size: var(--fs-sm); }
.fx-panel-body :deep(.muted.small) { font-size: var(--fs-xs); }
.fx-panel-body .viz-bg-bar { border-radius: 0; }
@media (max-width: 720px) {
  .hud-name { display: none; }
}
/* A/B 内置引擎：仅在非沉浸态出现的轻量参数条，沿用工具条 chip 语言 */
.viz-replica-bar { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; padding: 0 2px 8px; }
.viz-replica-bar .muted { margin: 0 2px 0 6px; }
.viz-replica-bar .muted:first-child { margin-left: 0; }

.viz-page.immersive:not(.waterfall) .viz-hero { flex: 1; height: auto; }
.viz-page.immersive .viz-grid { grid-template-columns: repeat(var(--panels), minmax(0, 1fr)); gap: var(--sp-2); padding: var(--sp-2); }
.viz-page.immersive .viz-grid .vc-body { height: clamp(80px, 18vh, 200px); }
.viz-page.immersive .viz-grid .muted { display: none; }
.viz-page.immersive .viz-grid .viz-card:nth-child(3) { grid-column: auto; }
@media (max-width: 560px) {
  .viz-page.immersive .viz-grid { grid-template-columns: repeat(min(2,var(--panels)), minmax(0, 1fr)); }
  .viz-page.immersive .viz-grid .viz-card:nth-child(3) { grid-column: 1 / -1; }
  .viz-page.immersive .viz-grid .vc-body { height: 10vh; }
}

/* ---- 切换可视化方式（仪表盘 / 瀑布流 / 镜头石阶 / 光尾）：画面揭幕 ----
   旧画面 → 新画面不再硬切；只动 opacity/transform，不重挂 canvas。
   ★ 不要在大画布上做 filter: blur() 动画 —— 实测一帧要把主线程拖住 100~300ms（比切换本身还慢）。
   html.reduce-motion / prefers-reduced-motion 下由 motion.css 的全局规则压到 0.01ms。 */
.viz-page.mode-swap .viz-hero > .vc-body,
.viz-page.mode-swap .viz-grid {
  animation: viz-mode-reveal var(--spring-dur-base, var(--dur-base)) var(--spring-ease-page-in, var(--ease-standard)) both;
}
@keyframes viz-mode-reveal {
  from { opacity: .25; transform: translate3d(0, 8px, 0) scale(.994); }
  to { opacity: 1; transform: none; }
}
</style>
