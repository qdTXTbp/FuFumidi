<script setup lang="ts">
import { phraseClock } from '../core/phrase_assist.js';
import { useUpdateGuard, protectWrite } from '../core/updateGuard';
import { bridge, isDesktop } from '../api';
import { useIdleRender } from '../core/useIdleRender';
/** DiffSinger voice editor and score import. */
import { computed, inject, nextTick, onActivated, onDeactivated, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { localAudioURL } from '../core/cover_timeline.js';
import { WORKSPACE_TABS } from '../core/workspace_tabs.js';
import { pointerDrag } from '../core/direct-manipulation.js';
import { workModeKey } from '../components/editor/work_mode.js';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import PianoRoll from '../components/pianoroll/PianoRoll.vue';
import { trackColorOf, newNoteId, colorblindMode, setColorblindMode } from '../stores/singer';
import VoicebankRecovery from '../components/sing/VoicebankRecovery.vue';
import { bankFolder, bankOptions, bankPathKey, brokenBank } from '../core/voicebank_links.js';
import VoicebankPanel from '../components/sing/VoicebankPanel.vue';
import PhraseDeck from '../components/sing/PhraseDeck.vue';
import SingerTraining from '../components/sing/SingerTraining.vue';
import SingerChoices from '../components/sing/SingerChoices.vue';
import PhraseAssistant from '../components/sing/PhraseAssistant.vue';
import ArrangeView from '../components/sing/ArrangeView.vue';
import { shiftRange, shiftCurveRange, shiftBoundsRange, partClusters, PART_GAP_BEATS } from '../core/arrange.js';
import CurveCanvas from '../components/sing/CurveCanvas.vue';
import { t, getLang } from '../core/i18n.js';
import { recordExport } from '../core/export_history.js';
import { takeProjectImport } from '../core/project_import_queue.js';
import { takeLyricFocus } from '../core/lyrics_to_singer.js';
import { fitMenu, focusMenuButton } from '../core/menu.js';
import { canExtendLyric, singingMark, splitSingingMarks } from '../core/openutau_lyrics.js';
import { ENGINES, LANGUAGES, makeNote, useSingerStore } from '../stores/singer';
import { useAppStore } from '../stores/app';
import { saveWavBlocks, wavSource } from '../core/wav_export.js';
import { protectMix, RENDER_STEPS, diagnosticLyric } from '../core/singer_quality.js';
import { createStudio } from '../core/studio_project.js';
import { syncVocalClock } from '../core/studio_link.js';
import { studioMidiLane, clearStudioMix } from '../core/studio_mix.js';
import { studioLanes, studioLane } from '../core/studio_lanes.js';
import { getTransport, needsMix } from '../core/sing_transport.js';
import { ensureAudio } from '../audio.js';
import { FX_TYPES, FX_ORDER } from '../core/track_fx.js';
import { CURVE_TARGETS, curveOf, defaultFor, targetsFor } from '../core/track_automation.js';
import { renderedDevice } from '../core/sing_device.js';
import { renderedTiming, renderedTimeline, phoneRange } from '../core/phoneme_timing.js';
import { notePhonemes } from '../core/phoneme.js';
import { computeSpectrogram, drawSpectrogram } from '../core/spectrogram.js';
import { alignLyrics, splitLyricLines, splitNotesToFit } from '../core/sing_align.js';
import NumSlider from '../components/NumSlider.vue';

const store = useSingerStore();
watch([() => store.tracks, () => JSON.stringify(store.tracks.map(tr => [tr.id, tr.engine, tr.singer, tr.singerName]))],
  () => { void store.scanBankLinks(); });
const app = useAppStore();
const route = useRoute();
const router = useRouter();

/*
 * P1-4 统一提示：整个页面**只有一个**提示出口（app.toast）。
 * 早先这里有一条自己的 msg 条（编辑区顶部），错误还会各处 inline ——
 * 用户永远不知道提示会从哪儿冒出来。现在：
 *   say(...)    普通结果（ok/info/warn）
 *   sayErr(...) 失败 + **下一步该做什么**（hint）+ 可展开详情（detail）
 * 常驻的「为什么渲不了」不放 toast（它不该 6 秒后消失），仍留在渲染按钮旁。
 */
function say(m: string, kind: 'info' | 'ok' | 'warn' | 'error' = 'ok', opts: any = {}) {
  app.toast(m, kind, opts);
}
function sayErr(m: string, hint = '', detail = '') {
  if (!m) return;
  app.toast(m, 'error', { hint, detail });
}

type SingTab = 'editor' | 'banks' | 'training';
const asTab = (v: any): SingTab => v === 'training' ? 'training' : v === 'banks' ? 'banks' : 'editor';
// Vocal editing is hosted only by the workbench. Old links redirect there.
// Keep their parent route, toolbars and other cached editors in place.
const hostPath = route.path;
const embedded = hostPath === '/views';
const visibleRoute = () => route.path === hostPath && (!embedded || route.query.tab === 'singer');
const section = () => embedded ? route.query.singTab : route.query.tab;
const tab = ref<SingTab>(asTab(section()));
const trainingPage = ref();
async function openVoiceMaker() {
  toolsOpen.value = false;
  setTab('training');
  await nextTick();
  trainingPage.value?.openMaker();
}
const trainingLoaded = ref(false);
watch(tab, value => { if (value === 'training') trainingLoaded.value = true; }, { immediate:true });
async function openVocalEditor(tryVoice = false) {
  setTab('editor');
  resetRollPanels();
  await nextTick();
  if (tryVoice) await deck.value?.play();
}
watch(() => visibleRoute() ? asTab(section()) : null, (value) => {
  if (value) tab.value = value;
});

function setTab(v: SingTab) {
  tab.value = v;
  if (!visibleRoute()) return;
  const query = { ...route.query };
  const key = embedded ? 'singTab' : 'tab';
  if (v === 'editor') delete query[key];
  else query[key] = v;
  void router.replace({path:hostPath, query});
}
const propsOpen = ref(false);

const RENDER_ENV_STORAGE_KEYS = [
  'fufumidi_ds_vocoder_v2', 'fufumidi_ds_speaker_v2',
];
function syncRenderEnvFromLocal() { store.syncRenderEnv(); }
function onRenderEnvStorage(e: StorageEvent) {
  if (e && e.key != null && RENDER_ENV_STORAGE_KEYS.indexOf(e.key) < 0) return;
  syncRenderEnvFromLocal();
}
function onRenderEnvFocus() { syncRenderEnvFromLocal(); }
watch(tab, (v) => { if (v === 'editor') syncRenderEnvFromLocal(); });
const cands = ref([]);
const candFor = ref('');

const tr = computed(() => store.activeTrack);
const trackLocked = computed(()=>!!tr.value?.locked);
function toggleTrackLock(track:any) {
  if(trackOrderLocked.value || !track || !store.tracks.includes(track))return;
  trackDrag.cancel();
  store.setTrackLocked(track.id,!track.locked);
}
function allowTrackMove(from:string,to:string) {
  if (trackOrderLocked.value || !from || !to) return false;
  const a=store.tracks.findIndex(x=>x.id===from), b=store.tracks.findIndex(x=>x.id===to);
  return a>=0 && b>=0 && a!==b && !store.tracks.slice(Math.min(a,b),Math.max(a,b)+1).some(x=>x.locked);
}
function nextVoiceTrack(id:string,delta:number){
  const i=store.tracks.findIndex(x=>x.id===id), to=i>=0?store.tracks[i+delta]?.id:'';
  return to && allowTrackMove(id,to)?to:'';
}
function menuMoveTrack(id:string,delta:number){
  const to=nextVoiceTrack(id,delta);
  if(to)store.moveTrack(id,to);
  closeTrackMenu();
}
const isDs = computed(() => tr.value?.kind === 'voice' && tr.value?.engine === 'diffsinger');
const isAudio = computed(() => tr.value?.kind === 'audio');
const sel = computed(() => store.activeNote);

/* ---------------------------------------------------------- 轨道属性面板 */
/**
 * 面板分三块：参数 / 效果链 / 自动化。
 *
 * 效果链和自动化是**本轨独享**的（对应 AltZin 的"前置效果链 + 从属轨"），
 * 放在轨道上而不是总线上 —— 一条人声加混响不该把伴奏也拖进混响里。
 */
const propsTab = ref<'params' | 'fx' | 'auto'>('params');
const fxList = computed<any[]>(() => (tr.value?.fx || []).slice());

/* ---- 调教参数预设：只保存整轨音色/渲染参数（不含音符内容） ---- */
const SING_PRESET_KEY = 'fufumidi_sing_presets_v2';
const singPresets = ref<any[]>([]);
const singPresetSel = ref('');
function loadSingPresets() {
  try {
    const a = JSON.parse(localStorage.getItem(SING_PRESET_KEY) || '[]');
    singPresets.value = Array.isArray(a) ? a.filter(p => p?.id && p.name && p.engine === 'diffsinger') : [];
  } catch (e) { singPresets.value = []; }
}
function persistSingPresets() {
  try { localStorage.setItem(SING_PRESET_KEY, JSON.stringify(singPresets.value)); } catch (e) {}
}
loadSingPresets();
async function saveSingPreset() {
  const t0 = tr.value;
  if (!t0 || t0.kind !== 'voice' || app.dialog) return;
  const name = (await app.promptDialog({title:t('预设名'),value:t0.singerName||t0.name||''}))?.trim();
  if (!name || tr.value !== t0) return;
  const preset = {
    id: 'sp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name, engine: t0.engine, singer: t0.singer || '', singerName: t0.singerName || '',
    language: t0.language || '',
    depth: t0.depth, steps: t0.steps, gainDb: t0.gainDb ?? 0,
    fx: JSON.parse(JSON.stringify(t0.fx || [])),
  };
  singPresets.value = [preset, ...singPresets.value.filter(p => p.name !== name)].slice(0, 30);
  persistSingPresets();
  singPresetSel.value = name;
  say(t('已保存预设'), 'ok');
}
async function applySingPreset() {
  const t0 = tr.value;
  const p = singPresets.value.find(x => x.name === singPresetSel.value);
  if (!t0 || !p || t0.kind !== 'voice' || t0.locked) return;
  const previous=t0.singer;
  if (!(await allowVoiceChange(t0, p.singer)) || t0!==tr.value || t0.locked ||
      !store.tracks.includes(t0) || t0.singer!==previous || store.busy) return;
  store.pushUndo();
  const patch: any = {
    singer: p.singer || '', singerName: p.singerName || '', language: p.language || t0.language,
    gainDb: Number.isFinite(p.gainDb) ? p.gainDb : 0,
    fx: JSON.parse(JSON.stringify(p.fx || [])),
  };
  patch.depth = (p.depth !== undefined && p.depth !== null) ? p.depth : undefined;
  patch.steps = (p.steps !== undefined && p.steps !== null) ? p.steps : undefined;
  store.patchTrack(t0.id, patch);
  say(t('已应用预设'), 'ok');
}
function deleteSingPreset() {
  if (!singPresetSel.value) return;
  singPresets.value = singPresets.value.filter(x => x.name !== singPresetSel.value);
  persistSingPresets();
  singPresetSel.value = '';
  say(t('预设已删除'), 'ok');
}


/** 这条轨能挂哪些自动化目标（引擎不同，列表不同） */
const autoTargets = computed<string[]>(() => (tr.value ? store.curveTargets(tr.value.id) : []));
const curAbbr = ref('PIT');

watch([() => tr.value?.id, autoTargets], () => {
  if (autoTargets.value.indexOf(curAbbr.value) < 0) curAbbr.value = autoTargets.value[0] || 'PIT';
}, { immediate: true });

const curCurve = computed<any>(() => (tr.value ? curveOf(tr.value, curAbbr.value) : null));
const curTarget = computed<any>(() => (CURVE_TARGETS as any)[curAbbr.value] || null);

/* 模板里不方便写 TS 断言，这几个取值函数放到 script 侧 */
const fxType = (k: string): any => (FX_TYPES as any)[k] || { label: k, params: [] };
const fxParams = (f: any): any[] => fxType(f.type).params || [];
const curTgt = (a: string): any => (CURVE_TARGETS as any)[a] || { label: a };

function onGainDb(e: Event) {
  const t0 = tr.value;
  if (!t0) return;
  const v = Math.max(-60, Math.min(6, nval(e, 0)));
  if (t0.audio) store.patchAudio(t0.id, { gainDb: v });
  else { store.pushUndo(); store.patchTrack(t0.id, { gainDb: v }); }
}

function onAddFx(e: Event) {
  const el = e.target as HTMLSelectElement;
  const type = el.value;
  el.value = '';                            // 复位，方便连着加
  if (!type || !tr.value) return;
  store.addFx(tr.value.id, type);
}

/** 参数一律走 `patchFx` → `normalizeFx` 钳制，脏值进不了节点 */
function setFxParam(f: any, p: any, e: Event) {
  if (!tr.value) return;
  const v = p.kind === 'enum' ? sval(e) : nval(e, p.def);
  store.pushUndo();
  store.patchFx(tr.value.id, f.id, { params: { [p.k]: v } });
}
function toggleFx(f: any, e: Event) {
  if (!tr.value) return;
  store.pushUndo();
  store.patchFx(tr.value.id, f.id, { enabled: (e.target as HTMLInputElement).checked });
}

/* 自动化点编辑：整组替换 —— 排序和钳制交给 `normalizeCurve` */
function autoPoints(): { beat: number; value: number }[] {
  return (curCurve.value?.points || []).map((p: any) => ({ beat: p.beat, value: p.value }));
}
function autoAddPoint() {
  if (!tr.value) return;
  const t0 = tr.value;
  const last = t0.kind === 'audio' ? null : t0.notes[t0.notes.length - 1];
  const beat = last ? Math.round((last.startBeat + last.durBeat / 2) * 4) / 4 : 0;
  const pts = autoPoints();
  pts.push({ beat, value: defaultFor(curAbbr.value) });
  store.setCurve(t0.id, curAbbr.value, pts);
}
function autoSetPoint(pts: { beat: number; value: number }[], i: number, field: string, e: Event) {
  if (!tr.value) return;
  const v = nval(e, 0);
  const next = pts.map((p) => ({ ...p }));
  if (next[i]) {
    if (field === 'beat') next[i].beat = Math.max(0, v); else next[i].value = v;
  }
  store.setCurve(tr.value.id, curAbbr.value, next);
}
/** 卷帘里双击音符：选中它，并把详情面板打开 —— 颤音/音素/曲线都在那里面（M6c） */
function onEditNoteFromRoll(note: { id:string } | string) {
  store.select(typeof note === 'string' ? note : note.id);
  if (rollPanel.value) setRollPanel();
  sidebar.value = 'details';
}
/* ---------------- 曲线的复制与锁定（M6c，计划书 §4.1 曲线工具条的剩余项） ---------------- */
/** 锁定：锁上以后画布只读，避免「只是想看看」时误改 */
const curveLocked = ref(localStorage.getItem('fufumidi_curve_locked') === '1');
watch(curveLocked, (v) => { try { localStorage.setItem('fufumidi_curve_locked', v ? '1' : '0'); } catch (e) {} });
/** 复制当前参数曲线到别的轨（同引擎的轨才有同一个目标表） */
/* ---- M6c 收尾：参数行（可折叠 / Solo） + 叠加参考轨 ---- */
/** 每行是否展开。默认只展开**当前聚焦**那一行，否则一进来就是七八张画布 */
const rowOpen = ref<Record<string, boolean>>({});
/** Solo：只看这一条（点第二次取消） */
const soloAbbr = ref('');
/** 工具条（平滑/量化）作用于**聚焦行**的画布 —— 动态 ref：只有当前聚焦行的画布挂到 curveCanvasAuto */
function setRowCanvas(a: string, el: any) {
  if (a === curAbbr.value) curveCanvasAuto.value = el;
}
function rowExpanded(a: string) {
  if (soloAbbr.value) return soloAbbr.value === a;
  const v = rowOpen.value[a];
  return v === undefined ? a === curAbbr.value : !!v;
}
function toggleRow(a: string) {
  const cur = rowExpanded(a);
  rowOpen.value = { ...rowOpen.value, [a]: !cur };
  if (soloAbbr.value === a) soloAbbr.value = '';
}
function toggleSolo(a: string) {
  soloAbbr.value = soloAbbr.value === a ? '' : a;
  if (soloAbbr.value) curAbbr.value = a;    // Solo 同时把编辑焦点带过去，工具条才不会打空
}
/** 叠加参考轨：把另一条轨的同名曲线画成灰线 */
const refTrackId = ref('');
const refTrack = computed<any>(() => store.tracks.find((x: any) => x.id === refTrackId.value) || null);
/** 某条参数在参考轨上的同名曲线（没有就返回空数组） */
function ghostFor(abbr: string, tr0?: any) {
  const r = tr0 || refTrack.value;
  if (!r) return [];
  const c: any = curveOf(r, abbr);
  return ((c && c.points) || []).map((p: any) => ({ beat: p.beat, value: p.value }));
}
/** 音高曲线那条（PIT 的镜像 pitchCurve）在参考轨上的点 */
const ghostPitch = computed(() => {
  const r = refTrack.value;
  if (!r) return [];
  return ((r.pitchCurve || []) as any[]).map((p: any) => ({ beat: p.beat, value: p.cents }));
});
const ghostLabel = computed(() => (refTrack.value ? (refTrack.value.name || t('未命名轨')) : ''));
const copyToId = ref('');
const copyTargets = computed(() => store.tracks.filter((x: any) =>
  !x.locked && x.id !== (tr.value && tr.value.id) && x.kind === 'voice' && targetsFor(x.engine, x.kind).indexOf(curAbbr.value) >= 0));
function copyCurveTo(trackId: string) {
  const t0 = tr.value; if (!t0 || !trackId || !copyTargets.value.some(x=>x.id===trackId)) return;
  const c = curCurve.value; if (!c || !c.points.length) { say(t('这条曲线还没有点')); return; }
  store.setCurve(trackId, curAbbr.value, c.points.map((p: any) => ({ beat: p.beat, value: p.value })));
  say(t('已把 ') + curAbbr.value + t(' 曲线复制到目标轨'), 'ok');
}
function copyCurveToAll() {
  const c = curCurve.value; if (!c || !c.points.length) { say(t('这条曲线还没有点')); return; }
  let n = 0;
  for (const x of copyTargets.value) { store.setCurve(x.id, curAbbr.value, c.points.map((p: any) => ({ beat: p.beat, value: p.value }))); n++; }
  say(t('已复制到 ') + n + t(' 条轨'), n ? 'ok' : 'warn');
}
function autoDelPoint(pts: { beat: number; value: number }[], i: number) {
  if (!tr.value) return;
  store.setCurve(tr.value.id, curAbbr.value, pts.filter((_, k) => k !== i));
}

/* ------------------------------------------------------------ 轨道 */
function addTrack(engine) { store.addTrack(engine); }
/** 语言显示名的**唯一来源**：轨道卡片的下拉与上方摘要用同一个标签，
    不再一处显示 "ZH"、另一处显示 "中文"（UX 复核第 2 条）。 */
function langLabel(code: string) {
  const hit = LANGUAGES.find((l) => l.code === code);
  return hit ? t(hit.label) : (String(code || '').toUpperCase() || '—');
}

/* ---- 轨列表：拖拽排序 / 静音 / 双击改名 / 右键菜单 ---- */
const dragId = ref('');
const dragOver = ref('');
const trackOrderLocked=computed(()=>store.busy||projectBusy.value||busyImport.value||mixBusy.value);
function clearTrackDrag() { dragId.value = ''; dragOver.value = ''; }
function trackAt(s:any) {
  if (trackOrderLocked.value || !s.root.isConnected ||
      store.tracks.length!==s.payload.order.length || store.tracks.some((x,i)=>x!==s.payload.order[i])) return '';
  const hit=s.root.ownerDocument.elementFromPoint(s.x,s.y)?.closest('[data-vocal-track]');
  return hit?.parentElement===s.payload.list && allowTrackMove(s.payload.from,hit.dataset.vocalTrack) ? hit.dataset.vocalTrack : '';
}
const trackDrag=pointerDrag({
  capture:false,
  start(e:PointerEvent,s:any) {
    const target=e.target as HTMLElement;
    if(trackOrderLocked.value||store.tracks.length<2||store.tracks.some(x=>x.id===s.root.dataset.vocalTrack && x.locked)||!target.closest('.tk-drag')&&
      (s.kind!=='mouse'||target.closest('button,input,select,textarea,label,a'))) return false;
    return {from:s.root.dataset.vocalTrack,list:s.root.parentElement,order:[...store.tracks]};
  },
  move(_:PointerEvent,s:any) {
    dragId.value=s.payload.from;
    const list=s.payload.list;
    const box=list.getBoundingClientRect();
    if (s.x>=box.left&&s.x<=box.right&&s.y>=box.top&&s.y<=box.bottom) {
      if (s.y<box.top+22) list.scrollTop-=10;
      else if(s.y>box.bottom-22) list.scrollTop+=10;
    }
    dragOver.value=trackAt(s);
  },
  cancel:clearTrackDrag,
  commit(_:PointerEvent,s:any) {
    const to=trackAt(s);
    clearTrackDrag();
    if(!to) { say(t('拖动排序')+' · '+t('已取消'),'info'); return; }
    if(to!==s.payload.from) store.moveTrack(s.payload.from,to);
  },
});
const dragIndex=computed(()=>store.tracks.findIndex(x=>x.id===dragId.value));
function stepTrack(e:KeyboardEvent,id:string,d:number) {
  if(trackDrag.active||trackOrderLocked.value)return;
  const i=store.tracks.findIndex((x:any)=>x.id===id);
  const to=store.tracks[i+d];
  if(i<0||!to||!allowTrackMove(id,to.id))return;
  const grip=e.currentTarget as HTMLElement;
  store.moveTrack(id,to.id);
  nextTick(()=>grip.focus());
}
async function toggleMute(x: any) {
  if (x.audio) store.patchAudio(x.id, { muted: !(x.audio.muted || x.muted) });
  else { store.pushUndo(); store.patchTrack(x.id, { muted: !x.muted }); }
  reloadCurrentMix();
}
function commitTrackName(x:any,next:string|null) {
  if(x.locked || next==null || !store.tracks.includes(x) || next.trim()===x.name) return;
  store.pushUndo();
  store.patchTrack(x.id, { name: next.trim() });
}
function inlineTrackName(e:Event,x:any,cancel=false) {
  const input=e.currentTarget as HTMLInputElement;
  if(!cancel) commitTrackName(x,input.value);
  input.value=x.name;
  if(cancel)input.blur();
}
async function renameTrack(x:any,e?:MouseEvent) {
  if(app.dialog || x.locked || !store.tracks.includes(x) || (e?.target as Element)?.closest('button,input,select,textarea,label,a')) return;
  const previous=x.name;
  const next=await app.promptDialog({title:t('轨道名称'),value:previous||''});
  if(x.name===previous)commitTrackName(x,next);
}
const trackMenu = ref<{ x: number; y: number; track: any } | null>(null);
/* ★ 落点按真实尺寸夹住（旧版裸坐标：窗口下半部右键时菜单会伸出窗口，底部项点不到） */
const trackMenuEl = ref(null);
const trackMenuPos = ref<{ left: number; top: number } | null>(null);
function openTrackMenu(e: MouseEvent|KeyboardEvent, x: any) {
  if ((e.target as Element)?.closest('input,select,textarea')) return;
  e.preventDefault();
  const grip=(e.currentTarget as HTMLElement).closest('.trk-item')?.querySelector('.tk-drag') as HTMLElement;
  if (!grip || trackOrderLocked.value) return;
  grip.focus({preventScroll:true});
  const box=grip.getBoundingClientRect();
  const cx=e instanceof MouseEvent&&e.clientX?e.clientX:box.left;
  const cy=e instanceof MouseEvent&&e.clientY?e.clientY:box.bottom;
  trackMenu.value = { x:cx, y:cy, track:x };
  trackMenuPos.value = null;
  nextTick(() => {
    const p = fitMenu(trackMenuEl.value,cx,cy);
    if (p) trackMenuPos.value = p;
    nextTick(()=>(trackMenuEl.value as HTMLElement|null)?.querySelector('button')?.focus({preventScroll:true}));
  });
  store.selectTrack(x.id);
}
function closeTrackMenu() { trackMenu.value = null; trackMenuPos.value = null; }
function trackMenuStyle() {
  const p = trackMenuPos.value;
  const m = trackMenu.value;
  const at = p || { left: (m && m.x) || 0, top: (m && m.y) || 0 };
  return { left: at.left + 'px', top: at.top + 'px', visibility: p ? 'visible' : 'hidden' };
}
function menuDuplicate(x: any) {
  if (x.kind === 'audio') {
    const source = JSON.parse(JSON.stringify(x));
    const id = source.emptyAudio ? store.addEmptyAudioTrack(source.audioRole)
      : store.addAudioTrack(source.audio.path, source.audio.fileName, source.audio.durationMs);
    store.patchTrack(id, {
      name: (source.name || '') + t(' 副本'), audioRole: source.audioRole || 'backing',
      fx: source.fx, curves: source.curves, gainDb: source.gainDb, muted: source.muted,
      ...(source.audio ? { audio: { ...source.audio, asset: '' } } : {}),
    });
    closeTrackMenu();
    return;
  }
  // 复制轨：新 id + 深拷贝音符（引用共享会让两条轨编辑互相影响）
  const src = JSON.parse(JSON.stringify({ engine: x.engine, name: x.name, singer: x.singer, singerName: x.singerName,
    language: x.language, notes: x.notes, fx: x.fx, curves: x.curves, pitchCurve: x.pitchCurve, gainDb: x.gainDb }));
  store.pushUndo();
  const id = store.addTrack(src.engine);
  store.patchTrack(id, {
    name: (src.name || '') + t(' 副本'), singer: src.singer, singerName: src.singerName,
    language: src.language, gainDb: src.gainDb, pitchCurve: src.pitchCurve,
    // ★ 复制出来的音符要**换新 id**：沿用原 id 会让两条轨的 id 撞车，
    //   而 updateNote 是按 id 找第一条匹配的 → 编辑副本会改到原轨
    notes: src.notes.map((n: any) => ({ ...n, id: newNoteId() })), fx: src.fx, curves: src.curves,
  });
  closeTrackMenu();
}
const bankMenu = computed(() => bankOptions(store.banks, 'diffsinger'));
function selectedBank(track) {
  return bankMenu.value.find(b => bankPathKey(b.dir) === bankPathKey(track.singer));
}
// Keep the original name and path in the project. Only trim archive and
// engine suffixes in the picker, leaving version and variant names visible.
function shortBankName(raw: string) {
  const name = String(raw || '').trim();
  return name.replace(/\.(zip|oudep)$/i,'').replace(/(?:[_. -]+(?:diffsinger|openutau))+$/i,'')
    .replace(/_+/g,' ').trim() || name;
}
function bankLabel(bank) {
  const name = shortBankName(bank.name || bankFolder(bank.dir));
  return bank.label && bank.label !== bank.name && bank.name ? name + ' · ' + bank.dir : name;
}
const singerTitle = computed(() => tr.value?.singerName || bankFolder(tr.value?.singer));
const pickingSinger = ref(false);
async function assignBank(track, dir: string, fromPicker = false) {
  if (store.busy || pickingSinger.value || track?.locked || (track && !store.tracks.includes(track))) return;
  const hit = bankMenu.value.find(b => b.dir === dir);
  if (dir && !hit) return;
  pickingSinger.value = true;
  try {
    if (track?.kind === 'voice') {
      const previous = track.singer;
      if (!(await allowVoiceChange(track, dir))) return;
      if (store.busy || track.locked || !store.tracks.includes(track) || track.singer !== previous) return;
      if (fromPicker && (!visibleRoute() || tr.value !== track || tab.value !== 'editor' || !paletteOpen.value)) return;
      if (previous !== dir || track.singerName !== (hit?.name || '')) {
        store.pushUndo();
        store.patchTrack(track.id, { singer:dir, singerName:hit?.name || '' });
      }
    } else if (fromPicker && hit) {
      // addTrack owns this undo entry. Never replace an audio lane or its source.
      const id = store.addTrack();
      store.selectTrack(id);
      store.patchTrack(id, { singer:hit.dir, singerName:hit.name });
    } else return;
    if (fromPicker) setRollPanel();
  } finally {
    pickingSinger.value = false;
  }
}
function onSingerPick(id: string, e: Event) {
  const input = e.target as HTMLSelectElement;
  const dir = input.value;
  const track = store.tracks.find(row => row.id === id);
  if (!track) return;
  input.value = selectedBank(track)?.dir || track.singer || '';
  return assignBank(track, dir);
}
const deck = ref<{ stop(): void; play(): Promise<void> } | null>(null);
const paletteOpen = ref(false);
const sidebar = ref<'voices' | 'details' | ''>('');
const workMode = inject(workModeKey, null) as { active: {value:boolean}; leave():void } | null;
const switchWorkspace = inject<(id:string) => void>('switchWorkspace', id => app.setView(id));
function goWorkspace(e: Event) {
  const select = e.target as HTMLSelectElement;
  const target = select.value;
  // Navigation may be scheduled before the browser dispatches the pending scroll event.
  prRef.value?.rememberViewport?.();
  select.value = 'singer';
  if (target === 'leave') workMode?.leave();
  else switchWorkspace(target);
}
// The voice roll is the editor. Work mode only changes the surrounding navigation.
// Keep the roll mounted across panel switches so that zoom, playhead and selection survive.
const focusRoll = computed(() => tab.value === 'editor' && !!tr.value && !isAudio.value);
const showProject = ref(false);
const showExtras = ref(false);
const toolsOpen = ref(false);
const toolsTrigger = ref<HTMLButtonElement | null>(null);
const toolsMenu = ref<HTMLElement | null>(null);
const toolsPosition = ref<Record<string, string>>({});
type RollPanel = '' | 'project' | 'singer' | 'properties' | 'layers' | 'phrases' | 'transport' | 'render';
const rollPanel = ref<RollPanel>('');
const projectTools = computed(() => focusRoll.value && rollPanel.value === 'project');

function closeToolsMenu(returnFocus = false) {
  toolsOpen.value = false;
  if (returnFocus) toolsTrigger.value?.focus({ preventScroll: true });
}
function closeOutsideTools(e: Event) {
  if (toolsOpen.value && !e.composedPath().some(el => el === toolsMenu.value || el === toolsTrigger.value)) closeToolsMenu();
}
function switchRollTools() {
  if (toolsOpen.value) return closeToolsMenu(true);
  const trigger = toolsTrigger.value;
  const host = toolsMenu.value?.parentElement;
  if (!trigger || !host) return;
  const origin = host.getBoundingClientRect(), button = trigger.getBoundingClientRect();
  const top = button.bottom - origin.top + host.scrollTop + 2;
  toolsPosition.value = {
    left: Math.max(0, Math.min(button.left - origin.left, origin.width - 320)) + 'px',
    top: top + 'px', maxHeight: Math.max(96, origin.bottom - button.bottom - 8) + 'px',
  };
  toolsOpen.value = true;
  void nextTick(() => toolsMenu.value?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll:true }));
}
function setRollPanel(panel: RollPanel = '') {
  closeToolsMenu();
  rollPanel.value = panel === rollPanel.value ? '' : panel;
  showProject.value = rollPanel.value === 'project';
  if (!showProject.value) arrangeOpen.value = false;
  paletteOpen.value = rollPanel.value === 'singer';
  propsOpen.value = rollPanel.value === 'properties';
  showExtras.value = rollPanel.value === 'render';
  if (rollPanel.value) {
    sidebar.value = '';
    detailOpen.value = false;
  } else {
    void nextTick(() => prRef.value?.scrollEl?.focus({ preventScroll: true }));
  }
}
function resetRollPanels() {
  setRollPanel();
  sidebar.value = '';
  detailOpen.value = false;
}
watch(focusRoll, resetRollPanels);
watch(toolsOpen, (open, _prev, cleanup) => {
  if (!open) return;
  document.addEventListener('pointerdown', closeOutsideTools, true);
  document.addEventListener('focusin', closeOutsideTools, true);
  cleanup(() => {
    document.removeEventListener('pointerdown', closeOutsideTools, true);
    document.removeEventListener('focusin', closeOutsideTools, true);
  });
});
onDeactivated(() => closeToolsMenu());
function dismissVoiceDrawer(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.repeat) return;
  if (toolsOpen.value) closeToolsMenu(true);
  else if (midiPick.value) midiPick.value = null;
  else if (lyricDlg.value) lyricDlg.value = null;
  else if (libDlg.value) libDlg.value = null;
  else if (sidebar.value) sidebar.value = '';
  else if (focusRoll.value && rollPanel.value) setRollPanel();
  else if (detailOpen.value) detailOpen.value = false;
  else return;
  e.preventDefault();
}

async function allowVoiceChange(track, singer = '') {
  if (store.busy || !track || track.locked) return false;
  if (!track.singer || track.singer === singer) return true;
  const lost = track.notes.some(n => n.phonemeOverrides?.length) ? [t('音素时间')] : [];
  if (!lost.length) return true;
  const confirmed = await app.confirmDialog({
    title: t('切换歌手'),
    msg: t('以下参数可能失效或被清除') + ' · ' + [...new Set(lost)].join(' / '),
  });
  return confirmed && !store.busy && !track.locked && store.tracks.includes(track);
}
function focusPhrase(beat: number, pitch: number, ms: number) {
  if (transport.durationMs) transport.seek(ms);
  const pr = prRef.value;
  if (!pr?.scrollEl) return;
  const el = pr.scrollEl;
  el.scrollLeft = Math.max(0, pr.xOf(beat) - el.clientWidth * .2);
  el.scrollTop = Math.max(0, pr.yOf(pitch) - el.clientHeight * .5);
}
function focusImportedLyrics() {
  const note = takeLyricFocus(store.activeTrack);
  if (note) void nextTick(() => {
    if (store.selectedId === note.id) focusPhrase(note.startBeat,note.pitch,projectClock.value(note.startBeat)*1000);
  });
}
function toggleSidebar(panel: 'voices' | 'details') {
  closeToolsMenu();
  if (rollPanel.value) setRollPanel();
  sidebar.value = sidebar.value === panel ? '' : panel;
}
function toggleRollDetails() {
  if (rollPanel.value) setRollPanel();
  detailOpen.value = !detailOpen.value;
}
async function auditionPhrase() {
  if (rollPanel.value !== 'phrases') setRollPanel('phrases');
  await nextTick();
  await deck.value?.play();
}

/* ------------------------------------------------------------ 音符 */
/**
 * 交给钢琴卷帘的适配器。
 *
 * ★ 这里必须**完整实现 PianoRoll 文档里那份契约**（addNote / updateNote / moveNotes /
 *   setNotesDuration / removeNotes / setSelection / selectAll / pushUndo / undo / redo）。
 *   旧实现只给了 addNote/updateNote/removeNote/select/selectMany —— 于是箭头微调、
 *   Delete、Ctrl+A、Ctrl+Z、右键撤销这些操作在卷帘里**全部静默失效**
 *   （调用不存在的函数直接抛 TypeError，界面毫无变化）。
 *
 * 撤销语义：卷帘自己会在一次交互开始时调 `pushUndo()`，其余写入走 store；
 * 所以 store 侧的变更方法里**不**再重复入栈（拖拽一次 = 一步）。
 */
function rollApi() {
  const noteIds = () => (tr.value?.notes || []).map((n) => n.id);
  return {
    bpm: () => store.bpm,
    notes: () => tr.value?.notes || [],
    selectedId: () => store.selectedId,
    selectedIds: () => store.selectedIds,
    addNote: (b, p) => store.addNote(b, p),
    updateNote: (id, patch) => store.updateNote(id, patch),
    removeNote: (id) => store.removeNote(id),
    removeNotes: (ids) => { (ids || []).forEach((id) => store.removeNote(id)); },
    /* ★ 跨轨（M8h）：id 可能属于**别的轨**（跨轨选区里就有幽灵音符）。
       以前这里只在当前轨里找 —— 于是"跨轨选中后按方向键"什么都不动。
       现在交给 store 按 id 在哪条轨就在哪条轨上改。 */
    moveNotes: (ids, dBeat, dPitch) => store.nudgeNotes(ids || [], dBeat, dPitch),
    /** 卷帘在松手且有变化时入栈一次，按绝对位置批量写回。 */
    moveNotesById: (moves) => store.applyNoteMoves(moves || []),
    setNotesDuration: (ids, durBeat) => {
      for (const id of ids || []) store.updateNote(id, { durBeat: Math.max(0.125, durBeat) });
    },
    select: (id, add) => store.select(id, add),
    selectMany: (ids) => store.selectMany(ids),
    setSelection: (ids, primary) => {
      /* ★ 修一个真 bug（M8d 验收钩子查出来的）：原来 selectMany(ids) 之后再 select(primary)，
         而 select 是**非加选**语义 —— 它会把 selectedIds 清空，
         于是卷帘里的框选 / Shift 加选**永远只剩一个音符**，调教页那排批量工具（要求选中 ≥2 个）
         因此从来没出现过。这里改成"一次写完"，不再让 select 覆盖集合。 */
      const list = ids || [];
      store.selectMany(list);
      store.selectedId = primary ?? (list.length ? list[0] : null);
    },
    selectAll: () => store.selectMany(noteIds()),
    getPitchPoints: () => (tr.value?.pitchCurve || []).map((p) => ({ beat: p.beat, cents: p.cents })),
    setPitchPoints: (pts) => store.setPitchCurve((pts || []).map((p) => ({ beat: p.beat, cents: p.cents }))),
    pushUndo: () => store.pushUndo(),
    /* 卷帘长按转右键时把刚入栈的空步丢掉（M9 收尾：触控屏上的右键） */
    dropUndo: () => store.dropUndo(),
    undo: () => store.undo(),
    redo: () => store.redo(),
    /* 卷帘里的"轻提示"（比如剪贴板是空的）也走统一出口，别让它静默失败 */
    hint: (m: string) => say(m, 'info'),
    /* 播放头拍位：切分/粘贴以它为准（与传输栏的时间码同一个钟） */
    playheadBeat: () => playheadBeat.value,
  };
}

/* ------------------------------------------------------------ 工程级参数（P2-3） */
/* 对齐偏移（工程级参数）。
   ★ 提交模型统一成「即时生效」：数字一改，立刻按**增量**平移当前声部轨的音符，并写进 meta.alignMs。
     增量而不是"再挪一次总量"—— 5 改成 50 只补 45ms，最终累计值就是输入框里的数，语义唯一。
     以前是"填数字 + 点应用（还有独立的应用按钮）"，同一排里的 BPM/拍号却是即时生效的，
     三种提交语义混在一起，用户没法预期（本轮 UX 复核的第 7 条）。 */
const alignMs = ref(Number(store.meta.alignMs) || 0);
watch(() => store.meta.alignMs, (v) => { alignMs.value = Number(v) || 0; });
/** 拍号：只驱动卷帘的小节线，不改数据 */
const beatsPerBar = computed(() => {
  const s = String(store.meta.timeSig || '4/4');
  const m = s.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!m) return 4;
  const num = Number(m[1]);
  // 6/8 这类"以八分音符为一拍"的拍号：卷帘的时间单位是四分音符，
  // 所以一个小节 = num * 4/den 个四分音符（6/8 → 3 个四分音符），而不是 6 个。
  const den = Number(m[2]) || 4;
  const beats = num * (4 / den);
  return beats >= 1 && beats <= 16 ? Math.round(beats) : 4;
});
function onTimeSig(e: Event) {
  const v = (e.target as HTMLSelectElement).value;
  store.meta = Object.assign({}, store.meta, { timeSig: v });
  say(t('拍号已改为 ') + v + t('（只影响小节线，音符没动）'), 'info');
}
/** 对齐偏移：改了立刻按**增量**平移（不是再挪一次总量），可撤销 */
function onAlignMs(e: Event) {
  const v = Math.round(Number(nval(e, 0)) || 0);
  const prev = Math.round(Number(store.meta.alignMs) || 0);
  const d = v - prev;
  if (!d) { alignMs.value = v; return; }
  const track = tr.value;
  if (!track || track.kind !== 'voice') {
    sayErr(t('先选中一条声部轨'), t('伴奏轨是音频，挪了就对不上拍子。'));
    alignMs.value = prev;                       // 输入框回滚，别让界面和实际状态不一致
    return;
  }
  const n = store.shiftNotesByMs(d, track.id);  // 内部会写 meta.alignMs = 累计值
  alignMs.value = v;
  say(t('已把 ') + String(n) + t(' 个音符整体平移 ') + String(d) + t(' ms（累计 ') + String(v) + t(' ms）'), 'ok',
    { hint: t('Ctrl+Z 可以撤销。'), action: { label: t('撤销'), run: () => store.undo() } });
}

/* ------------------------------------------------------------ 参数车道（P2-4）
 * 表格加点保留（精确输入用），同时把它画成可拖拽车道：只在打开「自动化」页签时给车道，
 * 免得平时白占一条 70px 的高度。 */
const autoLane = computed<any>(() => {
  const t0 = tr.value;
  if (!t0 || propsTab.value !== 'auto') return null;
  const tgt: any = curTarget.value || {};
  const curve: any = curCurve.value;
  return {
    abbr: curAbbr.value,
    label: (tgt.label || curAbbr.value) + (tgt.unit ? ' (' + tgt.unit + ')' : ''),
    min: Number.isFinite(tgt.min) ? tgt.min : 0,
    max: Number.isFinite(tgt.max) ? tgt.max : 100,
    def: Number.isFinite(tgt.def) ? tgt.def : defaultFor(curAbbr.value),
    unit: tgt.unit || '',
    points: ((curve && curve.points) || []).map((p: any) => ({ beat: p.beat, value: p.value })),
  };
});
/** 车道拖拽结果落库：排序与钳制交给 store 的 normalizeCurve */
function onAutoLane(pts: any[]) {
  const t0 = tr.value;
  if (!t0) return;
  store.setCurve(t0.id, curAbbr.value, (pts || []).map((p: any) => ({ beat: p.beat, value: p.value })));
}

const selPh = ref<{ noteId: string; index: number; text: string } | null>(null);
/** 条带与卷帘共用选中的音符，避免切换后仍修改前一音符。 */
const phNote = computed<any>(() => {
  const id = store.selectedId;
  return (tr.value?.notes || []).find((n: any) => n.id === id) || null;
});
/** 该音符的音素列表（与条带同一套派生） */
const staleWave = computed(() => {
  const id = store.activeTrackId;
  return !!id && store.staleRenderIds.includes(id) && !(store.abWhich === 'A' && store.renderPrevByTrack[id]?.length);
});
const dsDevice = computed(() => {
  const id = store.activeTrackId;
  if (!isDs.value || !id || staleWave.value) return null;
  return renderedDevice(store.transportBytes[id]);
});
const selectedWave = computed(() => store.activeTrackId && !staleWave.value
  ? store.transportBytes[store.activeTrackId] : null);
const waveTimeline = computed(() => renderedTimeline(selectedWave.value));
const waveNote = computed(() => {
  const note = phNote.value;
  if (!note || !waveTimeline.value) return note;
  return waveTimeline.value.notes.get(note.id) || null;
});
const deviceNotice = computed(() => {
  switch (dsDevice.value?.reason) {
    case 'unavailable': return t('所选设备不可用，已使用 CPU');
    case 'initialization': return t('部分模型未能启用显卡，已使用 CPU');
    case 'runtime': return t('显卡推理中断，已用 CPU 重试');
    default: return '';
  }
});
const phTiming = computed(() => renderedTiming(renderedBytes()));
const phItems = computed<any[]>(() => {
  const n = phNote.value;
  return n ? (phTiming.value?.get(n.id) ?? notePhonemes(waveNote.value || n)) : [];
});
/** 当前下标；没点过条带时默认第一个音素 */
const phIndex = computed<number>(() => {
  const pick = selPh.value;
  if (pick && pick.noteId === phNote.value?.id && phItems.value[pick.index]?.text === pick.text) return pick.index;
  return phItems.value.length ? 0 : -1;
});
const phCur = computed<any>(() => (phIndex.value >= 0 ? phItems.value[phIndex.value] : null));
watch([() => store.selectedId, phTiming], () => { selPh.value = null; }, { flush: 'sync' });
const waveBuf = ref<any>(null);
let waveKey: any = null;
const waveFailed = ref(false);
const waveMsg = computed(() => {
  if (staleWave.value) return t('轨道已修改，请重新渲染后试听');
  if (!renderedBytes()?.length) return t('渲染本轨后可查看波形并试听。');
  return waveFailed.value ? t('渲染结果无法解码（文件可能损坏）') : t('正在读取波形');
});
const projectClock = computed(() => phraseClock(Number(store.bpm) || 120, store.tempoMap || []));
const waveClock = computed(() => waveTimeline.value?.clock ?? projectClock.value);
function beatAtMs(ms: number) { return projectClock.value.beatAt(Math.max(0, ms) / 1000); }
let pendingWave: {bytes:any; result:Promise<AudioBuffer|null>} | null = null;
function renderedBytes() {
  return phNote.value && !waveNote.value ? null : selectedWave.value;
}
async function ensureWave(): Promise<AudioBuffer|null> {
  const bytes = renderedBytes();
  if (waveBuf.value && waveKey === bytes) return waveBuf.value;
  if (pendingWave?.bytes === bytes && bytes) return pendingWave!.result;
  waveBuf.value = waveKey = null;
  pendingWave = null;
  phSpecCache = {key:'',spec:null};
  waveFailed.value = false;
  if (!bytes?.length) return null;
  const job = {bytes,result:null as unknown as Promise<AudioBuffer|null>};
  pendingWave = job;
  job.result = (async () => {
    try {
      const {ctx} = ensureAudio();
      const ab = await ctx.decodeAudioData(new Uint8Array(bytes).buffer);
      if (pendingWave !== job || renderedBytes() !== bytes) return null;
      waveBuf.value = ab;
      waveKey = bytes;
      return ab;
    } catch {
      if (pendingWave === job) waveFailed.value = true;
      return null;
    } finally {
      if (pendingWave === job) pendingWave = null;
    }
  })();
  return job.result;
}
const waveCv = ref<HTMLCanvasElement | null>(null);
/* ★ §4.3 收尾：频域底图（与声库页共用 core/spectrogram.js）。
   时域包络看得出"哪里有声/边界在哪"，频域才分得清辅音与元音 —— 这一格正好是音素工作区最需要的。
   一个音符通常 0.3~1 秒，STFT 只有几毫秒，直接在重绘里算；按"音符 + 渲染字节"缓存。 */
const phSpecOn = ref(localStorage.getItem('fufumidi_ph_spec') !== '0');
watch(phSpecOn, (v) => { try { localStorage.setItem('fufumidi_ph_spec', v ? '1' : '0'); } catch (e) {} });
let phSpecCache: { key: string; spec: any } = { key: '', spec: null };
function noteSpectrogram(data: Float32Array, sr: number, i0: number, i1: number, key: string) {
  if (phSpecCache.key === key) return phSpecCache.spec;
  const spec = computeSpectrogram(data.subarray(i0, i1), sr, { fft: 512, hop: 128, maxFrames: 600 });
  phSpecCache = { key, spec };
  return spec;
}
/** 画「当前音符」这一段的波形 + 音素边界（横轴就是这个音符，纵轴是包络） */
function drawWave() {
  const cv = waveCv.value, ab = waveBuf.value, n = waveNote.value;
  if (!cv) return;
  const w = cv.clientWidth || 320, h = phSpecOn.value ? 58 : 46;
  const dpr = window.devicePixelRatio || 1;
  /* ★ 宽高都要比：原来只比宽度 → 高度永远停在第一次的尺寸。
     频域底图开着时画布是 58px、关掉是 46px，只比宽度的话两者会互相挤压（实测画出来是变形的）。 */
  const needW = Math.round(w * dpr), needH = Math.round(h * dpr);
  if (cv.width !== needW || cv.height !== needH) { cv.width = needW; cv.height = needH; }
  const g = cv.getContext('2d'); if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const css = (k: string, fb: string) => (getComputedStyle(document.documentElement).getPropertyValue(k).trim() || fb);
  g.strokeStyle = css('--hairline', '#e6e6e6'); g.beginPath(); g.moveTo(0, Math.round(h / 2) + 0.5); g.lineTo(w, Math.round(h / 2) + 0.5); g.stroke();
  if (!ab || !n) return;
  const clock = waveClock.value;
  let t0 = clock(Number(n.startBeat)), t1 = clock(Number(n.startBeat)+Number(n.durBeat));
  for (const it of phItems.value) {
    t0 = Math.min(t0, it.from ?? t0);
    t1 = Math.max(t1, it.to ?? t1);
  }
  t0 = Math.max(0, t0);
  t1 = Math.min(ab.duration, t1);
  if (t1 <= t0) return;
  const data = ab.getChannelData(0), sr = ab.sampleRate || 44100;
  const i0 = Math.max(0, Math.floor(t0 * sr)), i1 = Math.min(data.length, Math.ceil(t1 * sr));
  const cols = Math.max(1, Math.round(w));
  // 频域底图（低频在下）：辅音/元音的差别在时域里看不出来，频域里一眼能分
  if (phSpecOn.value && i1 - i0 > 512) {
    const spec = noteSpectrogram(data, sr, i0, i1, (n.id || '') + '|' + i0 + '|' + i1);
    if (spec && spec.frames) drawSpectrogram(g, spec, 0, 0, w, h, { grid: false });
  }
  // 时域包络压在频谱上：不透明一点，保证"哪里有声"仍然读得出来
  g.fillStyle = css('--accent', '#ff5530'); g.globalAlpha = phSpecOn.value ? 0.85 : 0.55;
  const per = (i1 - i0) / cols;
  for (let x = 0; x < cols; x++) {
    const a = i0 + Math.floor(x * per), b = Math.min(i1, i0 + Math.ceil((x + 1) * per));
    let peak = 0;
    for (let i = a; i < b; i++) { const v = data[i] < 0 ? -data[i] : data[i]; if (v > peak) peak = v; }
    const ph = Math.max(1, peak * (h / 2 - 2));
    g.fillRect(x, h / 2 - ph, 1, ph * 2);
  }
  g.globalAlpha = 1;
  const span = Math.max(1e-6,t1-t0);
  phItems.value.forEach((it: any, i: number) => {
    const { at, len } = phoneRange(n, it, clock, ab.duration);
    const x = (at-t0)/span*w;
    if (i === phIndex.value) {
      g.fillStyle = css('--accent', '#ff5530');
      g.globalAlpha = 0.15;
      g.fillRect(x, 0, len/span*w, h);
      g.globalAlpha = 1;
    }
    g.strokeStyle = i === phIndex.value ? css('--accent', '#ff5530') : css('--stone', '#9aa0a6');
    g.lineWidth = i === phIndex.value ? 2 : 1;
    g.beginPath(); g.moveTo(Math.round(x) + 0.5, 0); g.lineTo(Math.round(x) + 0.5, h); g.stroke();
  });
}
/** 秒级试听：整音 / 当前音素。回放的是渲染结果里对应的那一段，不再走引擎 */
let auditionSrc: AudioBufferSourceNode | null = null;
let auditionId = 0;
function stopAudition() {
  auditionId++;
  if (auditionSrc) {
    try { auditionSrc.stop(); } catch { /* already stopped */ }
    auditionSrc.disconnect();
    auditionSrc = null;
  }
}
async function audition(scope: 'note' | 'phoneme') {
  stopAudition();
  const id = auditionId;
  const ab = await ensureWave();
  if (id !== auditionId || waveKey !== renderedBytes()) return;
  const n = waveNote.value;
  const it = scope === 'phoneme' ? phCur.value : null;
  if (!ab || !n || (scope === 'phoneme' && !it)) { say(waveMsg.value || t('没有可试听的音频'), 'warn'); return; }
  const { at, len } = phoneRange(n, it, waveClock.value, ab.duration);
  if (len <= 0) { say(t('没有可试听的音频'), 'warn'); return; }
  try {
    const { ctx } = ensureAudio();
    const src = ctx.createBufferSource();
    src.buffer = ab; src.connect(ctx.destination);
    src.onended = () => {
      src.disconnect();
      if (auditionSrc === src) auditionSrc = null;
    };
    src.start(0, at, len);
    auditionSrc = src;
    say((scope === 'phoneme' ? t('试听音素 ') : t('试听整音 ')) + Math.round(len * 1000) + ' ms', 'ok');
  } catch (e) { say(t('试听失败：') + (e as any).message, 'error'); }
}
onDeactivated(stopAudition);
watch(waveCv, (cv, _old, cleanup) => {
  if (!cv) return;
  const observer = new ResizeObserver(drawWave);
  observer.observe(cv);
  cleanup(() => observer.disconnect());
});
watch([waveCv, renderedBytes, phNote, phIndex], stopAudition);
watch([waveCv, renderedBytes, staleWave, phNote, phItems, phIndex, phSpecOn, waveClock,
  () => phNote.value?.startBeat, () => phNote.value?.durBeat],
  () => {
    if (!waveCv.value || !phNote.value) {
      if (waveKey !== renderedBytes()) { waveBuf.value = waveKey = pendingWave = null; }
      void nextTick(drawWave);
      return;
    }
    void ensureWave().then(() => nextTick(drawWave));
  }, { immediate: true });
function fmtBeat(v: number): string { return (Math.round(Number(v) * 1000) / 1000).toFixed(3); }
function phMs(it: any): number {
  return Math.round(phoneRange(waveNote.value || phNote.value, it, waveClock.value).len * 1000);
}
/** 条带上点选音素（组件发上来的事件；点空白发 null） */
function onPickPhoneme(p: any) {
  if (p?.noteId != null) detailOpen.value = true;
  selPh.value = p && p.noteId != null
    ? { noteId: p.noteId, index: Number(p.index) || 0, text: String(p.text || '') }
    : null;
}
function pickPhonemeIndex(i: number) {
  const n = phNote.value;
  if (!n) return;
  const it = phItems.value[i];
  store.select(n.id);
  selPh.value = { noteId: n.id, index: i, text: (it && it.text) || '' };
}

/* ------------------------------------------------------------ 多选批量操作（P2-1）
 * 卷帘负责"几何"（复制/切分/合并/拖动），这里负责"内容"：批量填词与力度斜坡。
 * 两者都要求先有多选，否则提示怎么多选 —— 不静默失败。 */
/* ------------------------------------------------------------ 多轨叠置（卷帘） */
/**
 * 卷帘里要不要同时显示其它声部（ghost notes）。
 *
 * ★ 为什么需要：和声/叠唱是「对着另一条轨写」的活。以前卷帘只画当前轨，
 *   第二条轨一选中，第一条就整条消失 —— 对不上拍、对不上字全靠耳朵记。
 *   现在默认叠置（与 FL Studio 的 ghost notes、Ableton 多片段编辑同一个思路）。
 */
/*
 * ★ 音符区默认**吃掉编辑区的剩余高度**（原来固定 320px，在 1440p 上只占一小块，
 *   用户反馈「音符视图面积太小」）。这里给两档：
 *   · 自动（默认）：flex:1 铺满剩余空间，行高由卷帘自己按可用高度自适应；
 *   · 手动：用户拖过分隔条之后按像素固定（存 localStorage），双击分隔条恢复自动。
 */
const rollManualH = ref(Number(localStorage.getItem('fufumidi_roll_h')) || 0);
const rollBoxStyle = computed(() => (detailOpen.value && rollManualH.value >= 160 ? { flex: 'none', minHeight:'160px', maxHeight:'calc(100% - 42px)', height: rollManualH.value + 'px' } : {}));
/*
 * 详情面板（歌词/音素/曲线）默认**收起**：它们加起来 350px+，全展开时会把音符区挤到
 * 只剩一条缝（实测固定高度时甚至压到 2px —— 卷帘直接看不见）。
 * 收起后音符区吃满编辑区；选中音符时下面给一条单行「已选音符」摘要，点「显示详情」再展开。
 */
const detailOpen = ref(false);
const rollActual=ref(320),rollMax=ref(800);
const rollHandle=ref<HTMLElement|null>(null);
watch(rollHandle,(handle,_old,cleanup)=>{
  if(!handle)return;
  rollMetrics(handle);
  const box=handle.previousElementSibling;
  if(!box||typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(()=>rollMetrics(handle));
  observer.observe(box);
  cleanup(()=>observer.disconnect());
},{flush:'post'});
function rollMetrics(handle:HTMLElement){
  const box=handle.previousElementSibling as HTMLElement|null;
  if(!box?.classList.contains('roll-box')||!box.offsetHeight)return false;
  rollActual.value=box.offsetHeight;
  rollMax.value=Math.max(160,(box.parentElement?.clientHeight||window.innerHeight)-42);
  return {height:box.offsetHeight,previous:rollManualH.value,scale:box.getBoundingClientRect().height/box.offsetHeight||1};
}
function setRollHeight(px:number) {
  const height=px?Math.max(160,Math.min(rollMax.value,Math.round(px))):0;
  rollManualH.value=height;
  try {
    if(height)localStorage.setItem('fufumidi_roll_h', String(height));
    else localStorage.removeItem('fufumidi_roll_h');
  } catch {}
}
const rollGrip=pointerDrag({
  start:(e:PointerEvent)=>rollMetrics(e.currentTarget as HTMLElement),
  move(e:PointerEvent,{payload,dy}:any){
    rollManualH.value=Math.round(Math.max(160,Math.min(rollMax.value,payload.height+dy/payload.scale)));
  },
  commit(){setRollHeight(rollManualH.value);},
  cancel(reason:string,s:any){rollManualH.value=s.payload.previous;},
});
function resetRollHeight(){rollGrip.cancel('reset');setRollHeight(0);}
function resizeRollKey(e:KeyboardEvent) {
  if(rollGrip.active||!['ArrowUp','ArrowDown','Enter','Home','End'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  const handle=e.currentTarget as HTMLElement;
  const m=rollMetrics(handle);
  if(!m)return;
  const step=e.shiftKey?1:8;
  setRollHeight(e.key==='Enter'?0:e.key==='Home'?160:e.key==='End'?rollMax.value:m.height+(e.key==='ArrowUp'?-step:step));
  nextTick(()=>rollMetrics(handle));
}
function cancelRollGrip(){rollGrip.cancel('closed');trackDrag.cancel('closed');}
watch([detailOpen,tr],cancelRollGrip);
onDeactivated(cancelRollGrip);
onBeforeUnmount(cancelRollGrip);
onDeactivated(closeTrackMenu);
watch(()=>store.tracks.slice(),tracks=>{
  if(trackMenu.value&&!tracks.includes(trackMenu.value.track))closeTrackMenu();
});

const rollOverlay = ref(localStorage.getItem('fufumidi_roll_overlay') !== '0');
watch(rollOverlay, (v) => { try { localStorage.setItem('fufumidi_roll_overlay', v ? '1' : '0'); } catch (e) {} });
const rollGhostLabels = ref(localStorage.getItem('fufumidi_roll_ghostlyric') !== '0');
watch(rollGhostLabels, (v) => { try { localStorage.setItem('fufumidi_roll_ghostlyric', v ? '1' : '0'); } catch (e) {} });

/** 声部轨（叠置只对声部有意义；伴奏轨没有音符） */
const voiceTracks = computed<any[]>(() => (store.tracks || []).filter(t => t.kind !== 'audio'));
// 伴奏在列表首位，也会在台词、翻唱送入工程时被选中。只在进入卷帘或
// 新增伴奏后切回歌声；用户在轨道面板里手选音频时仍能操作它。
let lastVocalId = '';
watch(tr, track => {
  if (track?.kind === 'voice') lastVocalId = track.id;
}, { immediate: true });
function focusVocalTrack() {
  if (tr.value?.kind === 'voice') return;
  const voices = voiceTracks.value;
  const target = voices.find(x => x.id === lastVocalId)
    || voices.find(x => x.notes?.length) || voices[0];
  if (target) store.selectTrack(target.id);
  else if (!tr.value && store.tracks.length) store.selectTrack(store.tracks[0].id);
}
watch(() => visibleRoute() && tab.value === 'editor', active => {
  if (active) focusVocalTrack();
});
/** 卷帘的像素高度：只有「手动档」才给具体值（自动档走 fill） */
const rollH = ref(rollManualH.value || 0);
watch(rollManualH, (v) => { rollH.value = v || 0; });

const rollTracks = computed<any[]>(() => voiceTracks.value.map((t, i) => ({
  id: t.id, name: t.name, color: trackColorOf(t, i), notes: t.notes || [],
  hidden: store.rollHidden.includes(t.id),
})));
function colorOf(t: any) {
  const i = voiceTracks.value.indexOf(t);
  return trackColorOf(t, i < 0 ? 0 : i);
}

/* ------------------------------------------------------------ 编排时间线（对齐 OpenUTAU） */

const arrangeOpen = ref(false);

/** 交给编排时间线的轨道表：声部轨 + 伴奏轨（音频块宽度由时长换拍） */
const arrangeTracks = computed<any[]>(() => (store.tracks || []).map((t: any, i: number) => ({
  id: t.id,
  name: t.name,
  kind: t.kind,
  engine: t.engine,
  color: t.kind === 'audio' ? 'var(--stone)' : colorOf(t),
  notes: t.kind === 'audio' ? [] : (t.notes || []),
  partStarts: t.kind === 'audio' ? [] : (t.partStarts || []),
  hidden: store.rollHidden.includes(t.id),
  muted: !!(t.muted || t.audio?.muted),
  locked: !!(t.locked || t.freezeOf || store.busy),
  audioStart: t.audio?.startBeat || 0,
  audioEnd: t.audio ? projectClock.value.beatAt(projectClock.value(t.audio.startBeat || 0) +
    Math.max(0,t.audio.durationMs - (t.audio.skip || 0) - (t.audio.trim || 0))/1000) : 0,
})));

function onArrPick(trackId: string) {
  if (trackId && trackId !== store.activeTrackId) store.selectTrack(trackId);
}

/** 双击 part 块：切轨 + 卷帘横向聚焦到这段（放开头留 40px 边距） */
function onArrOpen(e: any) {
  if (!e || !e.trackId) return;
  onArrPick(e.trackId);
  if (store.rollHidden.includes(e.trackId)) store.toggleRollHidden(e.trackId);
  nextTick(() => {
    const pr = prRef.value;
    if (pr && typeof pr.xOf === 'function' && pr.scrollEl) {
      pr.scrollEl.scrollLeft = Math.max(0, pr.xOf(e.part.from) - 40);
    }
  });
}

/** 拖动 part 块 = 平移区间内的音符 + 曲线点 + part 边界（一次撤销点）。
 *  ★ 跨轨（对齐 PartMoveEditState 的 deltaTrack）：toTrackId 不同于源轨时，
 *    把区间内的音符/曲线点/边界**整体迁到目标轨**（音符 id 保留，渲染缓存各自失效）。
 *  ★ 音高曲线只平移 pitchCurve（手画的音高编辑线）；PIT 镜像子轨的同步沿用
 *    setPitchCurve 的职责，这里不动 curves。 */
function onArrMove(e: any) {
  if (store.busy || !e?.trackId || !Number.isFinite(e.delta) ||
      (e.delta===0 && (!e.toTrackId || e.toTrackId===e.trackId))) return;
  const src = store.tracks.find((x: any) => x.id === e.trackId);
  if (!src || src.locked || src.kind==='audio' || !Number.isFinite(e.from) || !Number.isFinite(e.to) ||
      e.to<=e.from || e.from+e.delta< -1e-6 || !src.notes.some(n=>n.startBeat>=e.from && n.startBeat<e.to)) return;
  const sameTrack = !e.toTrackId || e.toTrackId === e.trackId;
  if (sameTrack) {
    store.pushUndo();
    store.patchTrack(e.trackId, {
      notes: shiftRange(src.notes, e.from, e.to, e.delta),
      pitchCurve: shiftCurveRange(src.pitchCurve, e.from, e.to, e.delta),
      partStarts: shiftBoundsRange(src.partStarts, e.from, e.to, e.delta),
    });
    return;
  }
  const dst = store.tracks.find((x: any) => x.id === e.toTrackId);
  if (!dst || dst.locked || dst.kind === 'audio') return;
  store.pushUndo();
  // 源轨：摘掉区间内的内容
  const movedNotes = src.notes.filter((n: any) => n && n.startBeat >= e.from && n.startBeat < e.to)
    .map((n: any) => Object.assign({}, n, { startBeat: n.startBeat + e.delta }));
  const keptNotes = src.notes.filter((n: any) => !(n && n.startBeat >= e.from && n.startBeat < e.to));
  const movedCurve = (src.pitchCurve || []).filter((p: any) => p && p.beat >= e.from && p.beat < e.to)
    .map((p: any) => Object.assign({}, p, { beat: p.beat + e.delta }));
  const keptCurve = (src.pitchCurve || []).filter((p: any) => !(p && p.beat >= e.from && p.beat < e.to));
  const movedBounds = (src.partStarts || []).filter((s: number) => s >= e.from && s < e.to)
    .map((s: number) => s + e.delta);
  const keptBounds = (src.partStarts || []).filter((s: number) => !(s >= e.from && s < e.to));
  store.patchTrack(e.trackId, {
    notes: keptNotes,
    pitchCurve: keptCurve,
    partStarts: keptBounds,
  });
  store.patchTrack(e.toTrackId, {
    notes: [...(dst.notes || []), ...movedNotes].sort((a: any, b: any) => a.startBeat - b.startBeat),
    pitchCurve: [...(dst.pitchCurve || []), ...movedCurve].sort((a: any, b: any) => a.beat - b.beat),
    partStarts: [...(dst.partStarts || []), ...movedBounds]
      .map((s: number) => Math.round(s * 1000) / 1000)
      .sort((a: number, b: number) => a - b),
  });
  store.activeTrackId = e.toTrackId;
}

/* ------------------------------------------------------------ 自动化 clip（FLAD-04） */
const selClipId = ref('');
const clipMenu = ref<{ id: string; x: number; y: number } | null>(null);
let clipDragging = false;

function onClipSelect(id: string) {
  selClipId.value = id || '';
  clipMenu.value = null;
}
/** 一次拖动只记一个撤销点：首个 move 前 pushUndo，松手结束 */
function onClipDragStart() {
  if (clipDragging) return;
  clipDragging = true;
  store.pushUndo();
}
function onClipMove(e: any) {
  if (!e || !e.id) return;
  const list = (store.automationClips || []).map((c: any) => (c.id === e.id
    ? { ...c, startBeat: Number(e.startBeat) || 0, endBeat: Math.max((Number(e.startBeat) || 0) + 0.25, Number(e.endBeat) || 0) }
    : c));
  store.replaceAutomationClips(list);
}
function onClipResize(clip: any) {
  if (!clip || !clip.id) return;
  const list = (store.automationClips || []).map((c: any) => (c.id === clip.id ? clip : c));
  store.replaceAutomationClips(list);
}
function onClipDragEnd() { clipDragging = false; }
function onClipMenu(e: any) {
  if (!e || !e.id) return;
  selClipId.value = e.id;
  clipMenu.value = { id: e.id, x: e.x, y: e.y };
}
function closeClipMenu() { clipMenu.value = null; }

/** 以活动轨当前 part 区间（否则播放头所在 4 小节）作为新 clip 的放置区间 */
function clipSpanAtPlayhead(trackId: string): { from: number; to: number } {
  const bpb = Math.max(1, beatsPerBar.value || 4);
  const pf = playheadBeat.value;
  let from = Math.max(0, Math.floor(pf / bpb) * bpb);
  let to = from + bpb * 4;
  const tr = (store.tracks || []).find((x: any) => x.id === trackId);
  if (tr) {
    try {
      const parts = partClusters(tr.notes || [], tr.partStarts || [], PART_GAP_BEATS);
      const hit = parts.find((p) => pf >= p.from && pf <= p.to) || parts[0];
      if (hit) { from = hit.from; to = hit.to; }
    } catch (e) { /* 聚类失败就退回小节区间 */ }
  }
  return { from, to: Math.max(from + 0.25, to) };
}
function createClipFromTweak() {
  const p = store.lastTweakedParam;
  if (!p) { say(t('请先调整一个参数'), 'warn'); return; }
  const trackId = p.trackId || store.activeTrackId;
  const span = clipSpanAtPlayhead(trackId);
  const c = store.createAutomationClipFromLastTweak(span.from, span.to);
  if (!c) { say(t('还没有可创建的参数'), 'warn'); return; }
  selClipId.value = c.id;
  say(t('已创建自动化片段') + ' · ' + (c.name || c.parameterId), 'ok');
}
function duplicateClip() {
  const c = store.duplicateAutomationClip(selClipId.value);
  if (!c) return;
  selClipId.value = c.id;
  closeClipMenu();
}
/** 淡化开关：默认 1 拍（短 clip 取半长），再点一次取消 */
function toggleClipFade(which: 'in' | 'out') {
  const c = (store.automationClips || []).find((x: any) => x.id === selClipId.value);
  if (!c) return;
  const key = which === 'in' ? 'fadeIn' : 'fadeOut';
  const len = Math.max(0.25, c.endBeat - c.startBeat);
  const cur = Number((c as any)[key]) || 0;
  store.updateAutomationClip(c.id, { [key]: cur > 0 ? 0 : Math.min(1, len / 2) });
  closeClipMenu();
}
function toggleClipLoop() {
  const c = (store.automationClips || []).find((x: any) => x.id === selClipId.value);
  if (!c) return;
  store.updateAutomationClip(c.id, { loop: !c.loop });
  closeClipMenu();
}
function deleteClip() {
  if (!store.removeAutomationClip(selClipId.value)) return;
  selClipId.value = '';
  closeClipMenu();
  say(t('自动化片段已删除'), 'ok');
}

/* 卷帘组件实例（只为读它暴露的 xOf / beatOf / scrollEl）。
   ★ 必须声明在任何 watch(prRef, …) 之前：const 有暂时性死区（TDZ），
     声明靠后的话 watch 建立依赖时读 prRef.value 会抛
     "Cannot access 'prRef' before initialization"，整个调教页 setup 直接挂掉（页面打不开）。 */
const prRef = ref<any>(null);

/* ---- 卷帘可视区间（拍）→ 时间线上画白色视口框（对齐 PartControl 的 PianoRollView* 联动）---- */
const rollViewport = ref<{ fromBeat: number; toBeats: number } | null>(null);
function updateRollViewport() {
  const pr = prRef.value;
  if (!pr || !pr.scrollEl || typeof pr.beatOf !== 'function') { rollViewport.value = null; return; }
  const from = Math.max(0, pr.beatOf(pr.scrollEl.scrollLeft));
  const noteW = (typeof pr.noteW === 'object' && pr.noteW !== null && 'value' in pr.noteW)
    ? pr.noteW.value : 34;
  rollViewport.value = { fromBeat: from, toBeats: from + pr.scrollEl.clientWidth / noteW };
}
watch(prRef, (pr) => {
  if (pr?.scrollEl) {
    pr.scrollEl.addEventListener('scroll', updateRollViewport, { passive: true });
    updateRollViewport();
  }
});
watch(() => store.activeTrackId, updateRollViewport);

/**
 * 卷帘里点到了别的轨的音符：把那条轨切成当前轨、并把这个音符选上。
 *
 * ★ 不在卷帘里跨轨改数据：编辑 api 是「按当前轨」注入的（`rollApi()` 只认 tr 的音符），
 *   跨轨拖动必须换轨后由新的 api 接手 —— 这样撤销栈、渲染过期标记也都跟着走对的那条轨。
 */
function onPickGhostNote(e: any) {
  if (!e || !e.trackId) return;
  /* M8d：点幽灵音符 = **把它加进选区**（跨轨选区），不再强制切轨。
     切轨有轨条那条主路径（点色块），而"选一个别的轨的音"以前根本做不到 ——
     于是批量工具（渐强/渐弱/移调…）无法跨轨。拖动仍不支持跨轨（编辑 api 按当前轨注入），
     这一点保留原设计：跨轨先选、要拖再切轨。 */
  if (e.noteId) { store.select(e.noteId, true); return; }
  if (e.trackId !== store.activeTrackId) store.selectTrack(e.trackId);
}

const selNotes = computed<any[]>(() => {
  // M8d：跨轨（用 store 的选择集合，而不是"当前轨 ∩ 选中 id"）—— 否则批量工具永远只能作用在当前轨
  const cross = store.selectedNotes as any[];
  if (cross && cross.length) return cross;
  const ids = store.selectedIds;
  return (tr.value?.notes || []).filter((n: any) => ids.includes(n.id))
    .slice().sort((a: any, b: any) => a.startBeat - b.startBeat);
});
const lockedSelection = computed(() => {
  if (trackLocked.value) return true;
  const notes = new Set(selNotes.value);
  return store.tracks.some(x=>x.locked && x.notes.some(n=>notes.has(n)));
});
function needMulti(): boolean {
  if (store.busy || lockedSelection.value) return false;
  if (selNotes.value.length >= 2) return true;
  sayErr(t('这个操作需要先选中 2 个以上音符'), t('在卷帘里框选，或按 Ctrl+A 全选。'));
  return false;
}
/** 批量填词：空格分词 → 按音符顺序依次填；只有一个词时所有音符都用它 */
async function batchLyric() {
  if (!needMulti()) return;
  const list = [...selNotes.value], track=tr.value;
  const s = await app.promptDialog({
    title: t('批量填词'),
    msg: t('用空格分词，按音符先后依次填。只填一个词时所有音符都用这个词。'),
    value: '',
    okText: t('填词'),
  });
  if (s == null || !track || track!==tr.value || lockedSelection.value || store.busy || !store.tracks.includes(track) ||
      list.length!==selNotes.value.length || list.some((n,i)=>n!==selNotes.value[i])) return;
  const words = String(s).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return;
  store.pushUndo();
  list.forEach((n: any, i: number) => {
    store.updateNote(n.id, { lyric: words.length === 1 ? words[0] : words[Math.min(i, words.length - 1)] });
  });
  if (words.length > 1 && words.length < list.length) {
    say(t('已填词，但词比音符少：后面 ') + String(list.length - words.length) + t(' 个音符沿用了最后一个词'), 'warn');
  } else {
    say(t('已批量填词：') + String(words.length) + t(' 个词 → ') + String(list.length) + t(' 个音符'), 'ok');
  }
}
/** DiffSinger dynamics are applied by the mixer's VOL automation lane. */
function rampVelocity(dir: 1 | -1) {
  const track = tr.value;
  if (!track || !needMulti()) return;
  const list = selNotes.value;
  const start = Math.min(...list.map(n => n.startBeat));
  const end = Math.max(...list.map(n => n.startBeat + n.durBeat));
  if (!(end > start)) return;
  const points = (curveOf(track, 'VOL')?.points || []).filter(p => p.beat < start || p.beat > end);
  store.pushUndo();
  store.setCurve(track.id, 'VOL', [...points,
    { beat: start, value: dir > 0 ? -14 : 0 },
    { beat: end, value: dir > 0 ? 0 : -14 },
  ]);
  curAbbr.value = 'VOL';
}

/* ------------------------------------------------------------ 播放头 / 音阶高亮（P2-1）
 * 播放头是"当前时刻在时间轴上的位置"，卷帘拿它画竖线，并以它为切分/粘贴的落点。
 * 和歌词、伴奏时长及跟随滚动共用工程变速表。 */
const playheadBeat = computed(() => beatAtMs(tpos.value));

/**
 * 音阶高亮（P2-1）：只做视觉分区，不改数据。
 * 默认按工程调（store.meta.key 若有），没有就关闭 —— 不做"猜调"这种事。
 */
const scale = ref<{ root: number; type: string } | null>(null);
try {
  const raw = localStorage.getItem('fufumidi_sing_scale');
  if (raw && raw !== 'off') scale.value = JSON.parse(raw);
} catch (_) { /* 脏值忽略 */ }
function onRollScale(type: string) {
  if (!type || type === 'off') scale.value = null;
  else scale.value = { root: scale.value ? scale.value.root : 0, type };
  try { localStorage.setItem('fufumidi_sing_scale', scale.value ? JSON.stringify(scale.value) : 'off'); } catch (_) {}
}
function onRollScaleRoot(root: number) {
  if (!scale.value) return;
  scale.value = { root: Number(root) || 0, type: scale.value.type };
  try { localStorage.setItem('fufumidi_sing_scale', JSON.stringify(scale.value)); } catch (_) {}
}

/** 选中相邻音符（按 startBeat 排序）：键盘流里 ←→ / Tab 用它（M7a） */
function stepNote(dir: number) {
  const t0 = store.activeTrack; if (!t0 || !t0.notes.length) return;
  const arr = [...t0.notes].sort((a: any, b: any) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  const i = arr.findIndex((x: any) => x.id === store.selectedId);
  const j = Math.max(0, Math.min(arr.length - 1, (i < 0 ? 0 : i + dir)));
  const n = arr[j]; if (n) store.select(n.id);
}

/* ---------------- 和声组（M8a，计划书 §4.5） ----------------
   组 = 「一组轨 + 组名」，成员轨的数据一个字段都不动（渲染/导出/撤销都不用改）。
   点组 → 切到首成员并把其余成员作为幽灵音符叠出来（复用既有的多轨叠置）。 */
const groups = computed<any[]>(() => (store.meta && (store.meta as any).groups) || []);
/** 色盲友好配色开关（M9c）：读的是模块级状态，改完让它参与响应式（下面的 rev 会带动重绘） */
const cbOn = computed(() => colorblindMode());
const cbRev = ref(0);
watch(cbOn, () => { cbRev.value += 1; });
function makeGroup() {
  const pick = voiceTracks.value.filter((x: any) => x.kind === 'voice').map((x: any) => x.id);
  const ids = store.activeTrackId && pick.includes(store.activeTrackId) ? [store.activeTrackId] : (pick.slice(0, 1));
  const id = store.addGroup(ids);
  if (!id) { say(t('先选中一条声部轨再成组'), 'warn'); return; }
  say(t('已建组；在组名上点一下可改名，点 ⊕ 把当前轨加进去'), 'ok');
}
function renameGroup(g: any, e: Event) { store.renameGroup(g.id, (e.target as HTMLInputElement).value); }
function addCurrentToGroup(g: any) {
  if (!store.activeTrackId) return;
  if (g.trackIds.includes(store.activeTrackId)) { say(t('当前轨已经在这个组里'), 'warn'); return; }
  store.setGroupMembers(g.id, [...g.trackIds, store.activeTrackId]);
  if (g.solo) reloadCurrentMix();
  say(t('已加入该组'), 'ok');
}
function useGroup(g: any) {
  const first = g.trackIds.find((id: string) => store.tracks.some((x: any) => x.id === id));
  if (first) store.selectTrack(first);
  rollOverlay.value = true;
  say(t('已切到组内首轨，其余成员以幽灵音符显示'), 'ok');
}
function dropGroup(g: any) {
  const solo=g.solo;
  store.removeGroup(g.id);
  if (solo) reloadCurrentMix();
}
/** 组级静音 / 只听本组（M8b）：批量写回成员轨，用户能在每条轨上直接看到结果 */
function groupMute(g: any) {
  const n = store.applyGroup(g.id, { muted: !g.muted });
  reloadCurrentMix();
  say((g.muted ? t('已取消本组静音（') : t('已静音本组（')) + n + t(' 条轨）'), 'ok');
}
/** 组内统一音量（M8b）：一次把增益写到每条成员轨 —— 和声组平衡靠这一个旋钮 */
function groupGain(g: any, e: Event) {
  const field = e.target as HTMLInputElement;
  const v = Math.max(-24,Math.min(24,Number(field.value)||0));
  field.value = String(v);
  const n = store.applyGroup(g.id, { gainDb:v });
  // The gain watcher updates the active mixer without restarting playback.
  say(t('本组音量已设为 ') + v + t(' dB（') + n + t(' 条轨）'), 'ok');
}
/** 组内统一编辑 v1（M8c）：整组移调（一次撤销点） */
function groupTranspose(g: any, d: number) {
  const n = store.transposeGroup(g.id, d);
  if (!n) { say(t('这个组里还没有音符'), 'warn'); return; }
  say(t('本组 ') + n + t(' 个音符已移调 ') + (d > 0 ? '+' : '') + d + t(' 半音'), 'ok');
}
/** 组内统一量化（M8c 续）：把整组音符的起点吸到 1/16 网格 */
function groupQuantize(g: any) {
  const n = store.quantizeGroup(g.id, 0.25);
  say(n ? (t('本组已量化 ') + n + t(' 个音符到 1/16 网格')) : t('本组音符已经都在网格上'), n ? 'ok' : 'warn');
}
/* 色盲友好配色（M9c）：整体换板 + 让所有用到轨道色的地方重算（靠 trackRev 触发重绘） */
function toggleColorblind() {
  const on = setColorblindMode(!colorblindMode());
  say(on ? t('已切换到色盲友好配色（Okabe–Ito 八色）') : t('已切回默认配色'), 'ok');
}
function groupSolo(g: any) {
  const n = store.applyGroup(g.id, { solo: !g.solo });
  reloadCurrentMix();
  say((g.solo ? t('独奏') + ' · ' + t('关闭') : t('只听本组：') + n + t(' 条轨发声')), 'ok');
}

/** 页面级快捷键：卷帘有焦点时它自己处理，这里负责"没点进卷帘也能用"的那部分 */
function onSingKey(e: KeyboardEvent) {
  if (!visibleRoute() || tab.value !== 'editor' || e.defaultPrevented || e.isComposing) return;
  const el = e.target as HTMLElement | null;
  if (toolsOpen.value || trackMenu.value || trackDrag.active || el?.closest?.('select, [role="dialog"]')) return;
  if (el?.closest?.('button') && (e.key === ' ' || e.key === 'Tab' || e.key === 'Enter')) return;
  const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
  const mod = e.ctrlKey || e.metaKey;
  /* ★ 卷帘自己也监听 window.keydown（PianoRoll.onKey），撤销/重做两边都会响应 →
     一次 Ctrl+Z 走两步历史：实测「导入 713 音符 → 批量填词 → Ctrl+Z」直接变成 0 音符。
     这里让出这几组键：焦点在卷帘里时归卷帘管，其余情况归本页管。 */
  const inRoll = !!el && typeof (el as any).closest === 'function' && !!(el as any).closest('.pr');
  if (mod && !typing && !inRoll && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) store.redo(); else store.undo();
    return;
  }
  if (mod && !typing && !inRoll && e.key.toLowerCase() === 'y') { e.preventDefault(); store.redo(); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void saveProject(false); return; }
  if (typing) return;
  /* ---- 音符属性键盘流（M7a，计划书 §4.4）：选中一个音之后手不离键 ----
     ↑↓ 半音、Ctrl+↑↓ 八度、←→ 上一个/下一个音、Tab 切换、数字键 1-6 改时值。
     卷帘里让给卷帘自己（那里有自己的方向键语义），这里只处理"焦点不在卷帘"的情况。 */
  const cur = store.activeNote;
  if (cur && !inRoll) {
    /* ★ 只补卷帘**没有**的那几组：普通 ↑↓ 与 ←→ 归卷帘（它是 window 级监听，
       而且 ←→ 在那边是"按吸附步长移动"，语义不同，重复处理会一次动两下）。 */
    if (mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const step = 12 * (e.key === 'ArrowUp' ? 1 : -1);
      store.updateNote(cur.id, { pitch: Math.max(0, Math.min(127, cur.pitch + step)) });
      return;
    }
    if (!mod && e.key === 'Tab') { e.preventDefault(); stepNote(e.shiftKey ? -1 : 1); return; }
    if (!mod) {
      const dur: Record<string, number> = { '1': 0.125, '2': 0.25, '3': 0.5, '4': 1, '5': 2, '6': 4 };
      if (dur[e.key]) { e.preventDefault(); store.updateNote(cur.id, { durBeat: dur[e.key] }); return; }
    }
  }
  if (e.key === ' ') { e.preventDefault(); void tplay(); return; }
  if (e.key === 'Enter') { e.preventDefault(); if (!renderBlocked.value) void doRender(); return; }
  if (e.key === '[') { setTab('editor'); return; }
  if (e.key === ']') { setTab('banks'); return; }
  /* P1-6：循环区间与跟随播放也要能用键盘 —— 一边听一边标点位时手不离键 */
  if (e.key.toLowerCase() === 'l') { e.preventDefault(); toggleLoop(); return; }
  if (e.key === ',') { e.preventDefault(); markLoop('a'); return; }
  if (e.key === '.') { e.preventDefault(); markLoop('b'); return; }
  if (e.key.toLowerCase() === 'f') { e.preventDefault(); toggleFollow(); return; }
}

const canContinue=computed(()=>isDs.value&&canExtendLyric(tr.value?.notes,sel.value));
function setSingingMark(lyric) {
  if(!isDs.value||!sel.value||(lyric==='+'&&!canContinue.value))return;
  cands.value=[];candFor.value='';
  store.updateNote(sel.value.id,{lyric,phonemeOverrides:[]});
}
function onLyric(note, e) {
  const text = e.target.value;
  store.updateNote(note.id, { lyric: text });
  void askCands(note.id, text);
}

function leaveLyric(e:FocusEvent) {
  if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node|null)) {
    cands.value = [];
    candFor.value = '';
  }
}
async function askCands(noteId, text) {
  cands.value = [];
  candFor.value = '';
  if (!text || !tr.value || (isDs.value && singingMark(text))) return;
  candFor.value = noteId;
  try {
    const b = window.fuBridge;
    if (!b || typeof b.diffsingerSuggestLyric !== 'function') return;
    const r = await b.diffsingerSuggestLyric({
      text,
      language: tr.value.language,
      voicebank: tr.value.singer,
      limit: 10,
    });
    if (candFor.value !== noteId || sel.value?.id !== noteId || sel.value.lyric !== text) return;
    cands.value = r?.ok && Array.isArray(r.items) ? r.items.filter(c=>c.text!==text) : [];
  } catch (_) { /* 无 bridge 时静默 —— 候选是增强功能，不该挡住编辑 */ }
}

function pickCand(id, text) {
  store.updateNote(id, { lyric: text });
  cands.value = [];
}

/* ------------------------------------------------------------ 空态 / 渲染门禁 */

/**
 * 渲染按钮为什么点不动 —— 直接把原因写在按钮上。
 * 旧界面在"没选歌手 / 没音符"时按钮是灰的，但**不说为什么**，用户只能猜。
 */
const renderReason = computed<string>(() => {
  if (store.busy) return t('正在渲染…');
  const t0 = tr.value;
  if (!t0) return t('先在左侧新建或选中一条轨道');
  if (t0.kind === 'audio') return t('伴奏轨不需要渲染');
  if (!t0.notes.length) return t('请先添加音符');
  if (brokenBank(t0, store.bankLinks)) return t('请先重新关联声库');
  if (!t0.singer) return t('请先选择歌手');
  return '';
});
const renderBlocked = computed(() => !!renderReason.value);
/* §4.6 增量渲染统计：只显示**当前轨**的，别的轨的数字挂在这里没有意义 */
const renderStats = computed(() => {
  const s = store._phraseStats;
  return s && s.trackId === (store.activeTrackId || '') ? s : null;
});

/**
 * 编辑器空态。**判据只有一个入口**（以前横幅的条件是 isEmptyProject，文案却写"还没有轨道"，
 * 而新建工程本来就预置一条空轨 —— 于是"还没有轨道"和左边的「DS 未命名轨」卡片同屏出现，
 * 自相矛盾。本轮 UX 复核第 1 条）。
 *   no-track   ：真的一条轨都没有（极少见）
 *   empty-track：有一条空声部轨、什么都还没做（新建工程的常态）
 */
const emptyKind = computed<'no-track' | 'empty-track' | ''>(() => {
  if (store.busy) return '';
  if (!store.tracks.length) return 'no-track';
  if (store.tracks.length === 1
    && store.tracks[0].kind === 'voice'
    && store.tracks[0].notes.length === 0
    && Object.keys(store.renderByTrack).length === 0
    && !store.projectPath) return 'empty-track';
  return '';
});
const isEmptyProject = computed(() => !!emptyKind.value);
/* 音高曲线面板：**默认收起**。
   ★ 以前它跟着「详情」一起展开，一屏里卷帘只剩两个八度，而 0 个点的曲线还占着一大块空白
     （本轮 UX 复核第 2 条）。现在折叠状态独立记忆，轨上已经有曲线点时默认展开（别把用户的数据藏起来）。 */
const curveOpen = ref(true);
watch([() => store.activeTrackId, () => ((tr.value && tr.value.pitchCurve) || []).length], () => {
  const pts = ((tr.value && tr.value.pitchCurve) || []).length;
  if (pts > 0) curveOpen.value = true;
}, { immediate: true });

/* ------------------------------------------------------------ 导入 */

const busyImport = ref(false);
const midiPick = ref<{ tracks: any[]; tpb: number; bpm: number; forceNew?: boolean } | null>(null);
// Manual pickers are tied to the visible track. Incoming project transfers
// own a separate queue and must not be unlocked by a late picker response.
let manualRead: symbol | null = null;
let readOwner: object | null = null;
function beginRead(owner: object | null = null) {
  busyImport.value = true;
  manualRead = Symbol();
  readOwner = owner;
  return manualRead;
}
function finishRead(ticket: symbol | null) {
  if (!ticket || ticket !== manualRead) return;
  manualRead = null;
  readOwner = null;
  busyImport.value = false;
}

/** 用 <audio> 探音频时长（Chromium 支持 mp3/wav/flac/m4a/ogg…） */
function probeDuration(path: string): Promise<number> {
  return new Promise((resolve) => {
    const a = new Audio();
    const url = localAudioURL(path);
    if (!url) return resolve(0);
    const done = (ms: number) => {
      clearTimeout(timer);
      a.onloadedmetadata = a.onerror = null;
      a.removeAttribute('src');
      a.load();
      resolve(ms);
    };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration * 1000 : 0);
    a.onerror = () => done(0);
    const timer = setTimeout(() => done(0), 8000);
    a.src = url;
  });
}

/** 导入音频 → 新建一条**伴奏轨**（对应上游 `UWavePart`） */
async function importAudio(targetId?: string) {
  if (busyImport.value || projectBusy.value) return;
  const target = targetId ? store.tracks.find(track => track.id === targetId) : null;
  const b = window.fuBridge;
  if (!b || typeof b.pickAudio !== 'function') { sayErr(t('桌面版才能导入音频'), t('这是浏览器预览环境；请用 FuFumidi 桌面版打开。')); return; }
  const ticket = beginRead();
  try {
    const path = await b.pickAudio();
    if (!path || ticket !== manualRead) return;
    const fileName = String(path).split(/[\\/]/).pop() || 'audio';
    const durMs = await probeDuration(path);
    if (ticket !== manualRead) return;
    if (targetId) {
      if (!target || !store.tracks.includes(target) || !store.bindAudioToTrack(targetId, path, fileName, durMs)) {
        say(t('目标轨道已更改，请重新选择'), 'warn');
        return;
      }
      say(t('音频已添加到当前轨道'), 'ok');
      return;
    }
    store.addAudioTrack(path, fileName, durMs);
    focusVocalTrack();
    if (durMs > 0) say(t('已导入伴奏：') + fileName, 'ok');
    else say(t('已导入伴奏（时长未探到，可能是浏览器不支持的编码）：') + fileName, 'warn',
      { hint: t('能播放，但进度条总长不准；换成 wav/mp3 再导一次即可。') });
  } catch (e) {
    if (ticket === manualRead) sayErr(String((e as any)?.message || e), t('检查这个音频文件能否被系统播放器打开。'));
  } finally {
    finishRead(ticket);
  }
}

/** 导入 MIDI → 选轨 → 落进当前（或新建的）声部轨 */
async function importMidi() {
  if (busyImport.value || projectBusy.value) return;
  const b = window.fuBridge;
  if (!b || typeof b.pickFile !== 'function') { sayErr(t('桌面版才能导入 MIDI'), t('这是浏览器预览环境；请用 FuFumidi 桌面版打开。')); return; }
  const ticket = beginRead();
  try {
    const path = await b.pickFile({
      title: t('选择 MIDI'),
      filters: [{ name: 'MIDI', extensions: ['mid', 'midi', 'kar', 'rmi'] }],
    });
    if (!path || ticket !== manualRead) return;
    const bytes = await b.readBinary(path);
    if (ticket !== manualRead) return;
    if (!bytes) { sayErr(t('读取文件失败'), t('文件可能被占用或没有读取权限，换一个位置再试。')); return; }
    await openMidiBytes(bytes, {ticket});
  } catch (e) {
    if (ticket === manualRead) sayErr(String((e as any)?.message || e), t('确认它是标准 MIDI（.mid）；损坏或纯音频文件解析不了。'));
  } finally {
    finishRead(ticket);
  }
}

/**
 * MIDI 字节 → 解析 → 选轨（导入 MIDI 与「从曲库选」共用这一段）。
 *
 * 抽出来的原因：曲库里的 115 首本来就已经在数据目录里了，却只能走系统文件对话框
 * 重新找一遍文件 —— 实测时为了导入一首库里的歌，得先把它复制成 ASCII 路径再驱动对话框。
 */
async function openMidiBytes(bytes: any, opts: any = {}) {
  const { parseMidi, buildSong } = await import('../core/midi.js');
  if (opts.ticket && (opts.ticket !== manualRead || (opts.dialog && opts.dialog !== libDlg.value))) return false;
  const r = store.parseMidiTracks(
    bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
    buildSong, parseMidi);
  if (r.error) { sayErr(r.error, t('确认它是标准 MIDI（.mid）；损坏或纯音频文件解析不了。')); return; }
  const list = r.tracks || [];
  if (list.length === 1) {                       // 只有一条就不弹窗了
    applyPicked(list[0], r.tpb || 480, r.bpm || 120, opts.forceNew === true);
    return true;
  }
  midiPick.value = { tracks: list, tpb: r.tpb || 480, bpm: r.bpm || 120, forceNew: opts.forceNew === true };
  return true;
}

/* ------------------------------------------------------------ 从曲库选 MIDI（P1-12） */

const libDlg = ref<{ q: string } | null>(null);
/** 曲库里的 MIDI 曲目（app.songs 是唯一来源；每首都有 meta.path 指向真实 .mid 文件） */
const libSongs = computed<any[]>(() => {
  const q = (libDlg.value?.q || '').trim().toLowerCase();
  return ((app as any).songs || [])
    .filter((s: any) => (s.kind || 'midi') === 'midi')
    .filter((s: any) => !q || String(s.name || '').toLowerCase().includes(q))
    .slice(0, 400);
});

function openLibraryDialog() {
  libDlg.value = { q: '' };
}

async function importFromLibrary(song: any) {
  if (!libDlg.value || busyImport.value || projectBusy.value) return;
  const dialog = libDlg.value;
  const b = window.fuBridge as any;
  const path = song && song.meta && song.meta.path;
  if (!path) { sayErr(t('这首曲目没有对应的 MIDI 文件'), t('可以在「资源管理」里跑一次曲库自检重建。')); return; }
  if (!b || typeof b.readBinary !== 'function') { sayErr(t('桌面版才能导入 MIDI')); return; }
  const ticket = beginRead(dialog);
  try {
    const bytes = await b.readBinary(path);
    if (ticket !== manualRead || dialog !== libDlg.value) return;
    if (!bytes) { sayErr(t('读取文件失败') + '：' + path); return; }
    if (!await openMidiBytes(bytes, {ticket,dialog})) return;
    libDlg.value = null;
    say(t('已从曲库载入「') + String(song.name || '') + t('」'), 'ok', { hint: t('下一步：选一条轨 → 选歌手 → 渲染。') });
  } catch (e: any) {
    if (ticket === manualRead && dialog === libDlg.value) sayErr(String((e && e.message) || e));
  } finally {
    finishRead(ticket);
  }
}

/** 落到当前声部轨；当前是音频轨/无轨时自动新建一条 DiffSinger 轨 */
function applyPicked(midiTrack: any, tpb: number, bpm: number, forceNew = false) {
  const forceNewTrack = forceNew || midiPick.value?.forceNew === true || trackLocked.value;
  let target = forceNewTrack ? null : tr.value;
  const createdTrack = forceNewTrack || !target || target.kind !== 'voice';
  if (!target || target.kind !== 'voice') {
    const id = store.addTrack('diffsinger');
    target = store.tracks.find(x => x.id === id) || null;
  }
  if (!target) { sayErr(t('无法创建轨道'), t('先去左侧「新建轨」建一条声部轨，再导入 MIDI。')); return; }
  const useTrack = monoPick.value && overlapCount(midiTrack) > 0
    ? { ...midiTrack, notes: monophonic(midiTrack.notes) }
    : midiTrack;
  // addTrack already pushed the undo snapshot for a brand-new track; adding a
  // second snapshot here would make one logical import require two undos.
  const n = store.applyMidiTrack(target.id, useTrack, tpb, bpm, true, !createdTrack);
  store.patchTrack(target.id, { name: forceNewTrack ? (midiTrack.name || target.name || '') : (target.name || midiTrack.name || '') });
  midiPick.value = null;
  say(t('已导入 ') + String(n) + t(' 个音符'), 'ok', { hint: t('下一步：选歌手 → 渲染。') });
  fitRollSoon();
}

/** 从转录/翻唱页交接：在新轨道加入当前工程；音频保持同步，MIDI 走已有解析/选轨流程。 */
async function consumeProjectImport() {
  if (!visibleRoute() || tab.value !== 'editor' || busyImport.value || midiPick.value) return;
  const job = takeProjectImport();
  if (!job) return;
  if (job.kind === 'midi') {
    busyImport.value = true;
    try {
      const bytes = job.bytes instanceof Uint8Array ? job.bytes : new Uint8Array(job.bytes || []);
      await openMidiBytes(bytes, { forceNew: true });
    } catch (e) { sayErr(String((e && e.message) || e)); }
    finally { busyImport.value = false; }
    return;
  }
  if (job.kind === 'audio') {
    busyImport.value = true;
    try {
      let ms = Number(job.durationMs) || 0;
      if (!Number.isFinite(ms) || ms < 0) ms = 0;
      const b = window.fuBridge as any;
      if (b && typeof b.audioDuration === 'function') {
        try {
          const r = await b.audioDuration(String(job.path));
          if (r?.ok && Number.isFinite(r.seconds) && r.seconds > 0) ms = Math.round(r.seconds * 1000);
        } catch (error) {
          if (!ms) throw error;
        }
      }
      store.addAudioTrack(String(job.path), String(job.fileName || 'audio.wav'), ms);
      focusVocalTrack();
      say(t('已把结果加入当前工程'), 'ok');
    } catch (e) { sayErr(String((e && e.message) || e)); }
    finally { busyImport.value = false; }
  }
}
// 同一轮内置忙再复位时，默认 watch 会合并掉这次变化。
watch(busyImport, (busy) => { if (!busy) queueMicrotask(consumeProjectImport); }, { flush: 'sync' });
watch(midiPick, (pick) => { if (!pick) void consumeProjectImport(); });

/* ------------------------------------------------------------ 单音化（P1-6） */

/**
 * MIDI 导入时「只取最高音」。
 *
 * ★ 实测教训：`烦恼歌.mid` 里名为 voice 的轨其实是柱式和弦（713 音符、465 处同时发声），
 *   原样导入后每个 tick 上有 3~4 个音同时唱一个歌词 —— 必然糊。旋律线通常在最高声部，
 *   所以给一个一键单音化；默认开（复音轨本来就不该直接拿去唱）。
 */
const monoPick = ref(true);

/** 同一 tick 同时响的"多余"音符数（>0 即说明这是复音轨） */
function overlapCount(mt: any): number {
  const seen = new Set<number>();
  let dup = 0;
  for (const n of (mt && mt.notes) || []) {
    if (seen.has(n.start)) dup++; else seen.add(n.start);
  }
  return dup;
}

/** 单音化：同一 start 只留最高音，再按时间排序 */
function monophonic(notes: any[]): any[] {
  const best = new Map<number, any>();
  for (const n of notes || []) {
    const cur = best.get(n.start);
    if (!cur || n.midi > cur.midi) best.set(n.start, n);
  }
  return [...best.values()].sort((a, b) => a.start - b.start);
}

/** 导入后把卷帘缩放到"全曲入画"，否则 4 分钟的歌要横向滚十几屏（用户报的"音符显示不全"） */
function fitRollSoon() {
  setTimeout(() => {
    try { prRef.value?.fitView?.(); } catch (_) { /* 卷帘还没挂载就算了 */ }
  }, 120);
}

/* ------------------------------------------------------------ 批量填词对话框（P1-7/8） */

type LyricMode = 'auto' | 'char' | 'space' | 'line';
type FillMode = 'seq' | 'loop' | 'trim';
/** 对齐方式：seq=顺序（老行为）；spread=整首按比例；phrases=按乐句（P1：字数≠音符数时的正解） */
type AlignMode = 'seq' | 'spread' | 'phrases' | 'split';
const lyricDlg = ref<{ text: string; mode: LyricMode; fill: FillMode; align: AlignMode; gap: number;
                            alts?: string[][]; altsFrom?: string[] } | null>(null);

/** 多音字候选：与转换后的音节一一对应（长度 >1 的才是多音字） */
const heteroList = computed(() => {
  const d = lyricDlg.value;
  if (!d || !d.alts || !d.alts.length) return [];
  const toks = d.text.split(/\s+/).filter(Boolean);
  const out: { index: number; ch: string; current: string; options: string[] }[] = [];
  d.alts.forEach((opts, i) => {
    if (!opts || opts.length < 2) return;
    out.push({ index: i, ch: (d.altsFrom && d.altsFrom[i]) || '', current: toks[i] || '', options: opts.slice(0, 4) });
  });
  return out.slice(0, 16);
});
/** 点候选：替换第 index 个音节（不动其它字，用户可反复换） */
function pickPinyin(index: number, syl: string) {
  const d = lyricDlg.value;
  if (!d) return;
  const toks = d.text.split(/\s+/).filter(Boolean);
  if (index < 0 || index >= toks.length) return;
  toks[index] = syl;
  d.text = toks.join(' ');
  d.mode = 'space';
}
const pinyinBusy = ref(false);
const midiButton = ref<HTMLButtonElement | null>(null);
// These are inline panels, so move focus to their first useful field without
// trapping Tab. Only return focus if the closing panel still owned it.
function editorPanel(state: { value: object | null }, selector: string) {
  const root = ref<HTMLElement | null>(null);
  let opener: HTMLElement | null = null;
  watch(() => state.value, (next, previous) => {
    if (previous && previous === readOwner) finishRead(manualRead);
    if (!visibleRoute() || tab.value !== 'editor') return;
    const active = document.activeElement as HTMLElement | null;
    if (next) {
      if (!previous) opener = active;
      nextTick(() => {
        if (root.value?.isConnected && state.value === next && visibleRoute()) root.value.querySelector<HTMLElement>(selector)?.focus();
      });
    } else if (root.value?.contains(active)) {
      const trigger = opener;
      nextTick(() => {
        if (!visibleRoute() || document.activeElement !== document.body) return;
        if (trigger?.isConnected && trigger.getClientRects().length && trigger !== document.body && !trigger.matches(':disabled'))
          trigger.focus({preventScroll:true});
        else if (state === midiPick && midiButton.value?.getClientRects().length && !midiButton.value.disabled)
          midiButton.value.focus({preventScroll:true});
        else prRef.value?.scrollEl?.focus({preventScroll:true});
      });
    }
    if (!next) opener = null;
  });
  return root;
}
const midiPanel = editorPanel(midiPick,'.pick-list button:enabled');
const libraryPanel = editorPanel(libDlg,'.singdlg-q');
const lyricsPanel = editorPanel(lyricDlg,'.singdlg-ta');
const focusChoice = (e: KeyboardEvent) => focusMenuButton(e,':scope > li > button:enabled');
let pinyinRequest = 0;
function cancelPinyin() {
  ++pinyinRequest;
  pinyinBusy.value = false;
}
function cancelManualReads() {
  finishRead(manualRead);
  cancelPinyin();
}
watch(lyricDlg, cancelPinyin);
watch([tr, () => store.studio], () => {
  cancelManualReads();
  if (!midiPick.value?.forceNew) midiPick.value = null;
}, { flush:'sync' });
watch(tab, value => {
  cancelManualReads();
  if (value === 'editor') void consumeProjectImport();
});
onDeactivated(cancelManualReads);
onBeforeUnmount(cancelManualReads);

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const isWordChar = (c: string) => /[0-9A-Za-z\u00C0-\u024F\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(c);

/**
 * 歌词分词。
 *
 * ★ 旧实现只有 `split(/\\s+/)` 一条规则：把中文歌词整段粘进去 = **一个词**，
 *   于是 713 个音符每个都被填上整段歌词（实测提示「已批量填词：1 个词 → 713 个音符」）；
 *   粘整首（带换行）则是每行一个词。中文歌词必须能逐字切。
 */
function tokenizeLyrics(text: string, mode: LyricMode): string[] {
  const s = String(text || '');
  if (mode === 'space') return s.trim().split(/\s+/).filter(Boolean);
  if (mode === 'line') return s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (isDs.value) return splitSingingMarks(s).flatMap(c => singingMark(c) ? [c.trim()] : tokenizePlainLyrics(c,mode));
  return tokenizePlainLyrics(s,mode);
}
function tokenizePlainLyrics(s: string, mode: LyricMode): string[] {
  if (mode === 'char') return [...s].filter((c) => !/\s/.test(c) && isWordChar(c));
  // auto：中日韩逐字、拉丁按词、标点与空白当分隔符
  const out: string[] = [];
  let buf = '';
  const flush = () => { if (buf) { out.push(buf); buf = ''; } };
  for (const ch of s) {
    if (CJK_RE.test(ch)) { flush(); out.push(ch); }
    else if (isWordChar(ch)) buf += ch;
    else flush();
  }
  flush();
  return out;
}
const lyricTokens = computed(() => tokenizeLyrics(lyricDlg.value?.text || '', lyricDlg.value?.mode || 'auto'));

async function startNote() {
  const track = tr.value;
  if (!track?.singer || track.locked || track.kind !== 'voice' || track.notes.length || store.busy) return;
  const note = { ...makeNote(track, 0, 62), lyric: diagnosticLyric(track.language), durBeat: 1.5 };
  store.pushUndo();
  store.patchTrack(track.id, { notes: [note] });
  store.select(note.id);
  await openVocalEditor(true);
}
function fillPhrase(ids: string[]) {
  if (!ids.length || store.busy) return;
  deck.value?.stop();
  transport.pause();
  store.selectMany(ids);
  openLyricDialog();
}
let lyricSelection: {track: typeof tr.value, notes: any[]} | null = null;
watch(lyricDlg, dialog => { if (!dialog) lyricSelection = null; },{flush:'sync'});
function openLyricDialog(prefill = '') {
  if(lockedSelection.value){say(t('轨道已锁定，请先解锁'),'warn');return;}
  if (!selNotes.value.length) {
    sayErr(t('先选中音符再填词'), t('在卷帘里框选，或先按 Ctrl+A 全选。'));
    return;
  }
  lyricSelection = {track:tr.value, notes:[...selNotes.value]};
  lyricDlg.value = { text: prefill, mode: 'auto', fill: 'seq', align: 'seq', gap: 1 };
}

function applyLyricDialog() {
  if(store.busy || busyImport.value) return;
  if(lockedSelection.value){say(t('轨道已锁定，请先解锁'),'warn');return;}
  const d = lyricDlg.value;
  if (!d) return;
  const list = selNotes.value, initial = lyricSelection;
  if (!initial || !tr.value || tr.value!==initial.track || !list.length ||
      initial.notes.length!==list.length || initial.notes.some((n,i)=>n!==list[i])) {
    say(t('选区已变化，请重新选择音符后填词'),'warn');
    return;
  }
  const words = lyricTokens.value;
  if (!words.length) { sayErr(t('没有可用的词'), t('换个分词方式，或先把歌词粘进来。')); return; }
  let blank = 0;
  /* ★ 对齐方式（P1-8）：
     顺序填在「字数 ≠ 音符数」时一定错位 —— 实测烦恼歌 441 字 / 275 音符，顺序填只能唱到
     第 166 个字（副歌整段没词）。spread / phrases 把字按比例铺满全曲，首尾永远对得上。 */
  /* ★ 切开长音符：字比音符多时把长音对半切开，**一个字都不丢**（会改变音符个数）。
     实测《烦恼歌》441 字 / 275 音符：按乐句铺开会丢 166 个字且丢在句中
     （「不爱的不断打扰」→「不 的 断 打 你」），唱出来直接错词。 */
  if (d.align === 'split') {
    const ordered = [...list].sort((a: any, b: any) => (a.startBeat - b.startBeat));
    const r = splitNotesToFit(ordered, words, Math.max(0.125, Number(d.gap) || 1));
    const n = store.replaceNotes(tr.value.id, r.pieces, ordered.map(note=>note.id));
    if (!n) { say(t('切分填词请只选择当前声部的音符'),'warn'); return; }
    say(t('按乐句切开长音符：') + String(r.phrases) + t(' 个乐句')
      + String(words.length) + t(' 个字 → ') + String(n) + t(' 个音符')
      + (r.added ? t('（切开 ') + String(r.added) + t(' 处）') : '')
      + (r.dropped ? t('（有 ') + String(r.dropped) + t(' 个字实在放不下，已跳过）') : ''),
      r.dropped ? 'warn' : 'ok',
      { hint: t('旋律节奏会因切分略有变化；想还原就按 Ctrl+Z。') });
    lyricDlg.value = null;
    return;
  }
  store.pushUndo();
  if (d.align !== 'seq') {
    const ordered = [...list].sort((a: any, b: any) => (a.startBeat - b.startBeat));
    const r = alignLyrics(ordered, words, d.align, Math.max(0.125, Number(d.gap) || 1));
    ordered.forEach((n: any, i: number) => {
      const w = r.lyrics[i] || '';
      if (!w) blank++;
      store.updateNote(n.id, { lyric: w });
    });
    const how = d.align === 'phrases'
      ? t('按乐句对齐：') + String(r.phrases) + t(' 个乐句')
      : t('整首按比例铺开：');
    say(how + String(words.length) + t(' 个字 → ') + String(ordered.length) + t(' 个音符')
        + (r.skipped ? t('（字数多，跳过 ') + String(r.skipped) + t(' 个字）') : '')
        + (r.repeated ? t('（音符多，重复 ') + String(r.repeated) + t(' 个字）') : ''),
        'ok', { hint: t('首尾已对齐；个别字想改，双击音符直接编辑。') });
    lyricDlg.value = null;
    return;
  }
  list.forEach((n: any, i: number) => {
    let w = '';
    if (i < words.length) w = words[i];
    else if (d.fill === 'loop') w = words[i % words.length];
    else if (d.fill === 'seq') w = words[words.length - 1];
    if (!w) blank++;
    store.updateNote(n.id, { lyric: w });
  });
  const extra = words.length > list.length ? words.length - list.length : 0;
  if (d.fill === 'seq' && words.length < list.length) {
    say(t('已填词，但词比音符少：后面 ') + String(list.length - words.length) + t(' 个音符沿用了最后一个词'),
        'warn', { hint: t('想让歌词循环填满就选「循环填」，想留空就选「只填到用完」。') });
  } else if (blank) {
    say(t('已填词：') + String(list.length - blank) + t(' 个音符有词，') + String(blank) + t(' 个留空'), 'ok');
  } else {
    say(t('已填词：') + String(words.length) + t(' 个词 → ') + String(list.length) + t(' 个音符')
        + (extra ? t('（多出的 ') + String(extra) + t(' 个词没用上）') : ''), 'ok');
  }
  lyricDlg.value = null;
}

async function toPinyin() {
  const d = lyricDlg.value;
  if (!d || pinyinBusy.value) return;
  const b = window.fuBridge as any;
  if (!b || typeof b.singToPinyin !== 'function') { sayErr(t('当前环境不支持转拼音'), t('请使用桌面版。')); return; }
  const ticket = ++pinyinRequest;
  const original = d.text, mode = d.mode;
  const current = () => ticket === pinyinRequest && d === lyricDlg.value && d.text === original && d.mode === mode;
  pinyinBusy.value = true;
  try {
    const from = lyricTokens.value.slice();
    // alternatives：pypinyin 的 heteronym 结果 —— 多音字给「换成…」候选，不用手打拼音
    const r = await b.singToPinyin({ tokens: lyricTokens.value, alternatives: true });
    if (!current()) return;
    if (!r || !r.ok) { sayErr(t('转拼音失败：') + ((r && r.error) || t('未知原因'))); return; }
    const syls: string[] = (r.syllables || []).filter(Boolean);
    d.text = syls.join(' ');
    d.mode = 'space';
    d.alts = Array.isArray(r.alternatives) ? r.alternatives : [];
    d.altsFrom = from;
    const nHetero = d.alts.filter((a: string[]) => a && a.length > 1).length;
    say(t('已转拼音：') + String(syls.length) + t(' 个音节')
        + (nHetero ? t('（其中 ') + String(nHetero) + t(' 个多音字可用下面的候选改）') : ''),
        'ok', { hint: nHetero ? t('多音字默认取最常见读音；不对就点候选。') : t('再点「填入」把拼音填给音符。') });
  } catch (err: any) {
    if (current()) sayErr(t('转拼音失败：') + String(err?.message || err));
  } finally { if (ticket === pinyinRequest) pinyinBusy.value = false; }
}

/* ------------------------------------------------------------ 歌词文件导入（P1-9） */

async function importLyricsFile() {
  if (busyImport.value || projectBusy.value || store.busy) return;
  const b = window.fuBridge as any;
  if (!b || typeof b.pickFile !== 'function') { sayErr(t('桌面版才能导入歌词文件'), t('这是浏览器预览环境。')); return; }
  const dialog = lyricDlg.value, original = dialog?.text, owner = tr.value;
  if (!owner || owner.locked || owner.kind!=='voice') return;
  const ticket = beginRead(dialog);
  const current = () => ticket === manualRead && owner===tr.value && !owner.locked && !store.busy && dialog === lyricDlg.value && dialog?.text === original;
  let bytes;
  try {
    const path = await b.pickFile({
      title: t('选择歌词文件'),
      filters: [{ name: '歌词', extensions: ['txt', 'lrc'] }],
    });
    if (!path || !current()) return;
    bytes = await b.readBinary(path);
    if (!current()) return;
    if (!bytes) { sayErr(t('读取文件失败'), t('文件可能被占用或没有读取权限。')); return; }
  } catch (err: any) {
    if (current()) sayErr(t('读取文件失败'), String(err?.message || err));
    return;
  } finally { finishRead(ticket); }
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = '';
  for (const enc of ['utf-8', 'gbk', 'shift_jis']) {
    try { text = new TextDecoder(enc, { fatal: true }).decode(buf); break; } catch (_) { /* 换下一种编码 */ }
  }
  if (!text) text = new TextDecoder('utf-8').decode(buf);
  if (/\[\d{1,2}:\d{2}([.:]\d{1,3})?\]/.test(text)) { fillFromLrc(text); return; }
  openLyricDialog(text);
  say(t('已读入歌词文件') + '：' + t('确认分词与填充方式后点「填入」'), 'ok');
}

/** LRC：按时间戳把每一行分给该时间窗内的音符（自动对轴，省掉整首手填） */
function fillFromLrc(text: string) {
  const cur = tr.value;
  if (store.busy || cur?.locked) return;
  if (!cur || cur.kind !== 'voice') { sayErr(t('当前不是声部轨')); return; }
  const entries: { sec: number; line: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const body = raw.replace(/\[[^\]]*\]/g, '').trim();
    if (!body) continue;
    for (const m of stamps) {
      const frac = m[3] ? Number(('0.' + m[3])) : 0;
      entries.push({ sec: Number(m[1]) * 60 + Number(m[2]) + frac, line: body });
    }
  }
  if (!entries.length) { sayErr(t('没解析出 LRC 时间戳'), t('确认是 [mm:ss.xx] 开头的歌词文件。')); return; }
  entries.sort((a, b) => a.sec - b.sec);
  const clock = projectClock.value;
  const notes = [...(cur.notes || [])].sort((a, b) => a.startBeat - b.startBeat);
  let cursor = 0, filled = 0;
  let edited = false;
  for (let i = 0; i < entries.length; i++) {
    // Inclusive start, exclusive end. Apply the tolerance to the same boundary
    // from both sides so a note can never be assigned to two consecutive lines.
    const from = clock.beatAt(entries[i].sec) - .01;
    const to = i + 1 < entries.length ? clock.beatAt(entries[i + 1].sec) - .01 : Infinity;
    const words = tokenizeLyrics(entries[i].line, 'auto');
    while (cursor < notes.length && notes[cursor].startBeat < from) cursor++;
    let k = 0;
    while (cursor < notes.length && notes[cursor].startBeat < to) {
      const note = notes[cursor++];
      const lyric = words[k++] || '';
      if (lyric) filled++;
      if (note.lyric === lyric) continue;
      if (!edited) { store.pushUndo(); edited = true; }
      note.lyric = lyric;
    }
  }
  say(t('已按 LRC 时间轴填词：') + String(filled) + t(' 个音符'), 'ok',
      { hint: t('对不齐的话，用「对齐偏移」整体平移，或手动改个别音符。') });
}

/* ------------------------------------------------------------ 播放 */

/**
 * 同步播放：伴奏与渲染结果**同时起播**。
 *
 * ★ 用 Web Audio 而不是两个 `<audio>`：两条 `AudioBufferSourceNode` 共用一个
 *   `AudioContext` 时钟、同一个 `start(when, offset)` → **采样级同步**。
 *   （两个 <audio> 各自 play() 会有几十毫秒偏差且随时间漂移，对齐歌词时很难受。）
 */
const tpos = ref(0);                 // 播放位置 ms
const rate = ref(1);                 // 变速试听倍率（不改工程 BPM）
const tplaying = ref(false);
const tpending = ref(false);         // 正在解码

const transport = getTransport();
/* 循环区间 / 跟随播放 / 时间码跳转 —— P1-6 传输栏补的常用件 */
const loopOn = ref(false);
const loopA = ref(0);
const loopB = ref(0);
const follow = ref(localStorage.getItem('fufumidi_sing_follow') !== '0');

transport.onTick = (ms, playing) => {
  tpos.value = ms;
  tplaying.value = playing;
  followTick(ms);                    // 跟随播放：把播放头留在可视区
};

/** 循环区间在进度条上的位置（百分比），没设区间就不画 */
const loopStyle = computed(() => {
  void tpos.value;   // 时长要装载后才知道；装载后必然开始推 tick，借它触发重算
  const d = transport.durationMs || 0;
  if (!d || loopB.value - loopA.value < 20) return null;
  const l = Math.max(0, Math.min(100, (loopA.value / d) * 100));
  const r = Math.max(0, Math.min(100, (loopB.value / d) * 100));
  return { left: l + '%', width: Math.max(0.4, r - l) + '%' };
});

function pushLoop() {
  transport.setLoop(loopA.value, loopB.value, loopOn.value);
  // 夹回真实时长后的值同步回 UI（拖动过长度、或时长为 0 时尤其重要）
  const l = transport.loop;
  loopA.value = l.a; loopB.value = l.b; loopOn.value = l.on;
}
/** A/B 取**当前播放位置** —— 一边听一边标，是设循环最省事的做法 */
function markLoop(which: 'a' | 'b') {
  const at = Math.round(tpos.value);
  if (which === 'a') loopA.value = at; else loopB.value = at;
  if (loopB.value - loopA.value >= 20) loopOn.value = true;
  pushLoop();
  if (which === 'a' && loopB.value <= loopA.value) say(t('A 点已设在 ') + fmtMs(loopA.value) + t('，再点「B」设终点'), 'info');
  else say(t('循环区间：') + fmtMs(loopA.value) + ' ~ ' + fmtMs(loopB.value), 'ok');
}
function toggleLoop() {
  if (loopB.value - loopA.value < 20) {
    sayErr(t('还没有可循环的区间'), t('先播到起点按「A」，再播到终点按「B」。'));
    return;
  }
  loopOn.value = !loopOn.value;
  pushLoop();
}
function clearLoopRegion() { loopA.value = 0; loopB.value = 0; loopOn.value = false; pushLoop(); }

function toggleFollow() {
  follow.value = !follow.value;
  try { localStorage.setItem('fufumidi_sing_follow', follow.value ? '1' : '0'); } catch (_) { /* 隐私模式忽略 */ }
  if (follow.value) followTick(tpos.value, true);
}
/**
 * 跟随播放：播放头靠近视口边缘时把卷帘滚过去。
 * ★ 像素换算交给卷帘自己（它暴露 `xOf(beat)`），这里只负责"什么时候滚"，
 *   免得两处各算一套小时宽然后对不上。
 */
function followTick(ms: number, force = false) {
  if (!follow.value && !force) return;
  if (!transport.playing && !force) return;
  const pr = prRef.value;
  const el = pr && pr.scrollEl;
  if (!el || typeof pr.xOf !== 'function') return;
  const beat = beatAtMs(ms);
  const x = pr.xOf(beat);
  const pad = Math.max(60, el.clientWidth * 0.18);
  if (x < el.scrollLeft + pad || x > el.scrollLeft + el.clientWidth - pad) {
    el.scrollLeft = Math.max(0, x - el.clientWidth * 0.35);
  }
}

/** 时间码跳转：点时间显示 → 输入 m:ss.s */
function parseTimecode(s: string): number | null {
  const v = String(s || '').trim();
  if (!v) return null;
  const m = v.match(/^(\d+):([0-5]?\d(?:\.\d+)?)$/);
  if (m) return (Number(m[1]) * 60 + Number(m[2])) * 1000;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, n * 1000) : null;
}
async function jumpToTime() {
  const s = await app.promptDialog({
    title: t('跳转到时间'),
    msg: t('格式 m:ss.s（例如 1:23.4），也可以直接填秒数。'),
    value: fmtMs(tpos.value),
    okText: t('跳转'),
  });
  if (s == null) return;
  const ms = parseTimecode(s);
  if (ms == null) { sayErr(t('时间格式看不懂：') + s, t('用 m:ss.s，例如 1:23.4；或直接填 83.4 表示 83.4 秒。')); return; }
  transport.seek(ms);
  tpos.value = transport.positionMs;
}

/**
 * 一条轨要交给传输器的东西。
 *
 * ★ 效果链和自动化在这里落地：它们都是**播放时**才生效的东西，
 *   渲染管线不认识 `fx`（渲染出来的是干声），所以漏了这一步就会出现
 *   "面板上加了混响、听起来没变化"。
 */
function laneOf(t0: any): any { return studioLane(store,t0); }

/** 把所有音频轨 + 渲染结果装进传输器 */
let transportRevision = 0;
const studioSong = computed(() => store.studio?.song);
const hasMidi = computed(() => studioSong.value?.tracks.some((track:any) => track.notes.length));
const includeMidi = computed({
  get: () => !!hasMidi.value && studioSong.value?.includeMidi !== false,
  set: (v:boolean) => {
    if (!studioSong.value) return;
    studioSong.value.includeMidi = v;
    studioSong.value.studioRev++;
  }
});
const midiKey = computed(() => [studioSong.value?.studioId,studioSong.value?.studioRev,store.sampleRate].join('/'));
let loadedMidi = '';
watch(() => store.meta.mix, () => { loadedMidi = ''; }, { deep:true });
watch(studioSong, () => { clearStudioMix(); transport.clear(); transportRevision++; tpending.value = false; loadedMidi = ''; });

async function reloadTransport(strict: unknown = false): Promise<string> {
  const revision = ++transportRevision;
  const key = midiKey.value;
  const items: any[] = studioLanes(store);
  if (includeMidi.value) {
    tpending.value = true;
    try {
      const lane = await studioMidiLane(studioSong.value, store.sampleRate || transport.ctx?.sampleRate || 44100,
        () => revision === transportRevision && key === midiKey.value);
      if (lane) items.push(lane);
    } catch (e:any) {
      if (revision === transportRevision) tpending.value = false;
      if (e?.message === 'MIDI_MIX_TOO_LONG') return t('离线混音时长超出当前采样率的上限。');
      return e?.message === 'MIDI_RENDER_CHANGED' ? t('音轨正在重新装载，请稍后重试。') : String(e?.message || e);
    }
    if (revision !== transportRevision) return t('音轨正在重新装载，请稍后重试。');
  }
  if (!items.length) {
    // 撤销删轨/清空渲染后没有可播内容：必须把旧 lane 也清掉，否则仍会放出已删轨的声音。
    transport.clear();
    tpending.value = false;
    tplaying.value = false;
    tpos.value = 0;
    return t('没有可播放的音频（先导入伴奏或渲染一次）');
  }
  tpending.value = true;
  try {
    const n = await transport.load(items, { sampleRate: store.sampleRate, mix:store.meta.mix });
    if (n < 0 || revision !== transportRevision) return t('音轨正在重新装载，请稍后重试。');
    loadedMidi = key;
    if (transport.failedTracks.length) {
      const message = t('无法读取或解码音轨，请检查文件、格式和大小（上限 256 MiB）。') + ' ' + transport.failedTracks.join('、');
      if (strict === true) return message;
      say(message, 'warn');
    }
    // 装载后把当前倍率带回：新解出的 lane 还没起播，setRate 只改状态不会重起
    transport.setRate(rate.value);
    tpos.value = 0;
    tplaying.value = transport.playing;
    return n ? '' : t('音频解码失败（可能是浏览器不支持的编码）');
  } finally {
    if (revision === transportRevision) tpending.value = false;
  }
}

let playRequest = 0;
async function tplay() {
  const request = ++playRequest;
  deck.value?.stop();
  if (transport.playing) { transport.pause(); return; }
  // ★ OpenUTAU 语义：播放 = **全轨一起响**。没渲过 / 渲完又改过音符的声部轨
  //   先自动补渲染（store.renderAll 串行执行、带进度；失败不阻塞已渲染的轨），
  //   不再要求"先手动点渲染全部轨"。没绑声库的轨 renderAll 会自动跳过。
  // A 是试听快照。renderAll(true) 会重新收集所有待渲染轨，连已选 A 的轨也会
  // 被覆盖并自动切回 B。只在 B 上自动重算，A 上忽略未参与试听的 B 的过期标记。
  const previous = store.abWhich === 'A';
  const stale = previous ? [] : store.pendingRenderIds;
  const needReload = (store.studio && midiKey.value !== loadedMidi) || stale.length > 0 || !transport.lanes.length ||
    store.staleRenderIds.some(id => !(previous && store.renderPrevByTrack[id]?.length));
  if (stale.length) {
    const err = await store.renderAll(true);
    if (request !== playRequest) return;
    if (err) {
      sayErr(t('部分轨未能渲染，这次先播已渲染的轨。'), err, store.renderWarnings.join('\n'));
    }
    const noSinger = store.tracks.filter((t0: any) => t0.kind === 'voice'
      && (!t0.singer || brokenBank(t0, store.bankLinks)) && t0.notes.length > 0 && !store.renderByTrack[t0.id]).length;
    if (noSinger) {
      say(t('还有 ' + noSinger + ' 条轨没绑声库，本次不会发声（选中轨道后在右侧选择歌手）。'));
    }
  }
  if (needReload) {
    const err2 = await reloadTransport();   // 重装 = 拿到最新渲染结果
    if (request !== playRequest) return;
    if (err2) { sayErr(err2, t('先渲染一次，或导入一个伴奏；也可以点传输栏的「重新装载」。')); return; }
  }
  if (request !== playRequest) return;
  refreshMix();
  transport.play();
  tplaying.value = transport.playing;
}
/** 重装后从头播（音频轨上的 ▶ 用） */
async function reloadThenPlay() {
  const request = ++playRequest;
  const err = await reloadTransport();
  if (request !== playRequest) return;
  if (err) { sayErr(err, t('先渲染一次，或导入一个伴奏；也可以点传输栏的「重新装载」。')); return; }
  transport.seek(0);
  transport.play();
  tplaying.value = transport.playing;
}


/** 变速：装载中的 lane 需要按新倍率重起（源节点的 playbackRate 是起播时定死的） */
async function setPlayRate(v: number) {
  const r = Math.max(0.25, Math.min(2, Number(v) || 1));
  rate.value = r;
  if (!transport.lanes.length) return;
  transport.setRate(r);
  tplaying.value = transport.playing;
}

function tstop() {
  playRequest++;
  deck.value?.stop();
  resumeTake = null;
  transport.stop();
  tpos.value = 0;
}
function tseek(e: Event) {
  const ms = Number((e.target as HTMLInputElement).value);
  transport.seek(ms);
  tpos.value = ms;
}

// 调节混音不必重读整条伴奏。播放中更新节点时保持工程位置。
function refreshMix() {
  const tracks = new Map(store.tracks.map(x => [x.id, x]));
  for (const lane of transport.lanes) {
    const x = tracks.get(lane.trackId);
    if (x) Object.assign(lane, laneOf(x));
  }
}
watch(() => [
  store.tracks.map(x => [x.gainDb, x.audio?.gainDb, x.fx, curveOf(x, 'VOL'), curveOf(x, 'PAN')]),
  store.automationClips,
], () => {
  if (!transport.playing || tpending.value) return;
  refreshMix();
  transport.play(transport.positionMs);
}, { deep: true });

// 渲染完成（renderUrl）、A/B 切换（abWhich）与撤销/重做（restoreRev）都可能改变
// 传输器要装的音源或本轨 FX/增益；同一轮里的多个变化合并成一次重装。
let resumeTake: { at: number; playing: boolean } | null = null;
function switchTake(which: 'A' | 'B') {
  if (which === store.abWhich || tpending.value || mixBusy.value || store.busy) return;
  resumeTake = { at: transport.positionMs, playing: transport.playing };
  store.toggleAB(which);
  if (store.abWhich !== which) resumeTake = null;
}
function pauseVoiceEditor() {
  playRequest++;
  resumeTake = null;
  if (transport.playing) transport.pause();
  tplaying.value = false;
  deck.value?.stop();
}
onDeactivated(pauseVoiceEditor);
watch(tab, value => { if (value !== 'editor') pauseVoiceEditor(); });
let reloadQueued = false;
function reloadCurrentMix() {
  if (!resumeTake && (transport.playing || transport.positionMs)) {
    resumeTake = {at:transport.positionMs, playing:transport.playing};
  }
  scheduleTransportReload();
}
function scheduleTransportReload() {
  if (reloadQueued) return;
  reloadQueued = true;
  queueMicrotask(async () => {
    reloadQueued = false;
    const resume = resumeTake;
    const error = await reloadTransport();
    if (!resume || resume !== resumeTake) return;
    resumeTake = null;
    if (error) return;
    transport.seek(resume.at);
    if (resume.playing && resume.at < transport.durationMs) transport.play();
    tpos.value = transport.positionMs;
    tplaying.value = transport.playing;
  });
}
watch(() => store.restoreRev, reloadCurrentMix);
watch([() => store.renderUrl, () => store.abWhich, () => store.sampleRate,
  () => JSON.stringify(store.tracks.filter(x => x.kind === 'audio' && !x.emptyAudio).map(x => [x.id, x.audio?.path, x.audio?.startBeat, x.audio?.skip, x.audio?.trim, x.audio?.fadeIn, x.audio?.fadeOut]))], () => {
  scheduleTransportReload();
});

/* 页面级快捷键只在「调教」页挂载期间生效（切走即摘掉） */
onMounted(() => {
  window.addEventListener('keydown', onSingKey);
  window.addEventListener('focus', onRenderEnvFocus);
  window.addEventListener('storage', onRenderEnvStorage);
  syncRenderEnvFromLocal();
  /* 一条轨都没选中时自动选第一条：新建工程的预置轨就在那儿，但 activeTrackId 是空的 ——
     于是整页自相矛盾（左边有轨卡片、空态说"这条声部轨还是空的"、渲染按钮却说"先新建或选中一条轨道"）。
     选中它之后，"还不能渲染"的原因才会落到真正缺的那件事上（没音符 / 没选歌手）。 */
  if (tab.value === 'editor') focusVocalTrack();
  focusImportedLyrics();
  /* 验收桥（M8d 前置）：生产包里拿不到组件实例，所以像音乐编辑器那样留一个显式开关
     （localStorage.fufumidi_debug = '1'），把卷帘实例与 store 挂到 window 供 CDP 验收使用。
     正常用户不会命中这条分支。 */
  try {
    if (localStorage.getItem('fufumidi_debug') === '1') {
      /* ★ 把卷帘用的**同一个 api 对象**也挂出来：验收时调 api().moveNotes(...) 走的就是
         方向键/批量微调那条真实路径，不用再另写一份等价逻辑。 */
      window.__singDebug = {
        roll: () => prRef.value, singer: store, api: () => rollApi(),
        transport: () => transport, reloadTransport: () => reloadTransport(),
        // 音素工作区（频谱底图验收用）
        phWave: () => waveCv.value, phSpecOn, drawWave, phItems, phIndex, phNote, waveBuf,
        // M6c：参数行（折叠/Solo）+ 叠加参考轨
        autoTargets, curAbbr, rowOpen, soloAbbr, rowExpanded, toggleRow, toggleSolo,
        refTrackId, refTrack, ghostFor, ghostPitch, ghostLabel,
        curveCanvasAuto, curveOf,
        noteSpectrogram: (i0: number, i1: number, key: string) => {
          const ab = waveBuf.value;
          if (!ab) return null;
          return noteSpectrogram(ab.getChannelData(0), ab.sampleRate || 44100, i0, i1, key);
        },
      };
    }
  } catch (e) {}
  // 进页即拉声库列表：歌手选择器是**点选**的，列表为空就等于没法选歌手
  void store.loadBanks();
  void consumeProjectImport();
});
onActivated(() => {
  if (tab.value === 'editor') focusVocalTrack();
  focusImportedLyrics();
  void store.loadBanks();
  void consumeProjectImport();
  syncRenderEnvFromLocal();
});
onBeforeUnmount(() => {
  pauseVoiceEditor();
  stopAudition();
  pendingWave = null;
  window.removeEventListener('keydown', onSingKey);
  window.removeEventListener('focus', onRenderEnvFocus);
  window.removeEventListener('storage', onRenderEnvStorage);
});

const fmtMs = (ms: number) => {
  const s0 = Math.max(0, ms) / 1000;
  return Math.floor(s0 / 60) + ':' + String(Math.floor(s0 % 60)).padStart(2, '0')
    + '.' + String(Math.floor((s0 * 10) % 10));
};

/* ------------------------------------------------------------ 音高曲线 */
function curveAdd() {
  const t0 = tr.value;
  if (!t0) return;
  const last = t0.notes[t0.notes.length - 1];
  const beat = last ? Math.round((last.startBeat + last.durBeat / 2) * 4) / 4 : 0;
  const pts = t0.pitchCurve.slice();
  pts.push({ beat, cents: 0 });
  store.setPitchCurve(pts);
}
function curveClear() { store.clearPitchCurve(); }
/* ---------------- 音高曲线画布（M6，计划书 4.1 的头号项） ----------------
   以前只能「加点 + 敲两个数字」，现在可以在网格上直接画。
   落库走 store.setPitchCurve（它会镜像 PIT 子轨并 pushUndo），所以：
   拖动期间只 emit preview 更新本地副本，**抬手才 commit** —— 一次拖拽 = 一个撤销点。 */
/* ★ 工具名不能和主工具栏的「画笔」同名：一个是画音符、一个是画曲线，同名不同作用域最容易误操作
   （本轮 UX 复核第 10 条）。这里统一成「画曲线 / 直线 / 擦点」。 */
const CURVE_TOOLS: [string, string][] = [['draw', '画曲线'], ['line', '直线'], ['erase', '擦点']];
/** 工具按钮的统一标题：把作用域说清楚（参数曲线 / 音高曲线，不是画音符） */
const CURVE_TOOL_TIP = '曲线工具：在曲线上画点/拉直线/擦点；这里的曲线作用于整条轨，与主工具栏的「画笔」（画音符）不是一回事';
const curveTool = ref('draw');
const curveCanvas = ref<any>(null);
/** 画布横轴的总拍数：跟着内容走，末尾留 4 拍余量 */
const curveBeats = computed(() => {
  const t0 = tr.value; if (!t0) return 16;
  let m = 16;
  for (const n of (t0.notes || [])) m = Math.max(m, (Number(n.startBeat) || 0) + (Number(n.durBeat) || 1));
  for (const p of (t0.pitchCurve || [])) m = Math.max(m, (Number(p.beat) || 0) + 2);
  return Math.ceil(m + 4);
});
const curveCents = computed(() => (tr.value && tr.value.pitchCurve ? tr.value.pitchCurve.length : 0));
function onCurveCommit(pts: { beat: number; value: number }[]) {
  if (curveLocked.value || store.busy) return;
  store.setPitchCurve(pts.map((p) => ({ beat: p.beat, cents: p.value })));
}
/* ---- 自动化子轨也用同一块画布（M6b）：于是每条引擎参数都能直接画，不再只能敲数字 ---- */
const curveCanvasAuto = ref<any>(null);
function onAutoCurveCommit(pts: { beat: number; value: number }[], abbr: string) {
  const t0 = tr.value; if (!t0 || curveLocked.value || store.busy) return;
  store.setCurve(t0.id, abbr, pts.map((p) => ({ beat: p.beat, value: p.value })));
}
/* ---------------- 颤音包络预览（M6b，计划书 §4.2） ----------------
   画的是这个音的颤音包络：振幅按 淡入(vibFade) 渐入、中间保持、末尾同样渐出，
   vibFreq 单位为 Hz，时长按变速表换算为秒。 */
const vibCv = ref<HTMLCanvasElement | null>(null);
function vibVal(k: 'vibDepth' | 'vibFreq' | 'vibFade'): number {
  const n = sel.value ? Number((sel.value as any)[k]) : NaN;
  if (Number.isFinite(n)) return k === 'vibFade' && n > 1 ? n / 100 : n;
  return k === 'vibDepth' ? 35 : (k === 'vibFreq' ? 5.5 : 0);
}
function drawVib() {
  const cv = vibCv.value; if (!cv) return;
  const w = cv.clientWidth || 320, h = 46;
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d'); if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const css = (n: string, fb: string) => (getComputedStyle(document.documentElement).getPropertyValue(n).trim() || fb);
  g.strokeStyle = css('--hairline', '#e6e6e6'); g.beginPath();
  g.moveTo(0, Math.round(h / 2) + 0.5); g.lineTo(w, Math.round(h / 2) + 0.5); g.stroke();
  if (!sel.value || !sel.value.vibrato) {
    g.fillStyle = css('--stone', '#9aa0a6'); g.font = '11px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(t('颤音已关闭（勾上「颤音」即按下面的深度/速率/淡入生效）'), w / 2, h / 2);
    return;
  }
  const depth = Math.max(0, Math.min(100, vibVal('vibDepth'))) / 100;
  const freq = Math.max(0, vibVal('vibFreq'));
  const fade = Math.max(0, Math.min(0.9, vibVal('vibFade')));
  const note = sel.value;
  const start = Number(note.startBeat) || 0;
  const dur = Number(note.durBeat) || 1;
  const clock = projectClock.value;
  const seconds = clock(start + dur) - clock(start);
  const fadeIn = note.vibIn == null ? fade : note.vibIn / 100;
  const fadeOut = note.vibOut == null ? fade : note.vibOut / 100;
  const shift = (note.vibShift || 0) / 100;
  const drift = (note.vibDrift || 0) / 100;
  const amp = (h / 2 - 4) * depth;
  g.strokeStyle = css('--accent', '#ff5530'); g.lineWidth = 1.6; g.beginPath();
  for (let i = 0; i <= 200; i++) {
    const x = (i / 200) * w;
    // 淡入 / 淡出（两端各按 fade 比例）
    const elapsed = clock(start + i / 200 * dur) - clock(start);
    const k = elapsed / Math.max(.0001, seconds);
    const env = Math.min(1, fadeIn > 0 ? k / fadeIn : 1, fadeOut > 0 ? (1 - k) / fadeOut : 1);
    const value = freq ? Math.sin((elapsed * freq + shift) * Math.PI * 2) + drift : 0;
    const y = h / 2 - value * amp * Math.max(0, env);
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();
}
watch([projectClock, () => sel.value?.startBeat, () => sel.value?.durBeat, () => sel.value?.vibIn, () => sel.value?.vibOut,
  () => sel.value?.vibShift, () => sel.value?.vibDrift, () => sel.value?.id, () => vibVal('vibDepth'), () => vibVal('vibFreq'), () => vibVal('vibFade'), () => sel.value?.vibrato],
  () => { nextTick(drawVib); }, { immediate: true });
function curveSet(i, e) {
  const t0 = tr.value;
  if (!t0) return;
  const pts = t0.pitchCurve.slice();
  const f = e.target.dataset.f;
  const v = parseFloat(e.target.value);
  if (!Number.isFinite(v)) return;
  if (f === 'beat') pts[i].beat = v; else pts[i].cents = v;
  store.setPitchCurve(pts);
}

/* ------------------------------------------------------------ 渲染 */
/**
 * 渲染 → **自动装载并试听**。
 *
 * 旧流程渲完只丢出一句话，用户还要自己找播放键、再等一次解码 ——
 * 一次"渲一下听听"要三步。现在渲完直接把传输器装满并起播（失败才只报错）。
 */
async function playAfterRender() {
  const err = await reloadTransport();
  if (err) { sayErr(err, t('渲染出的音频装载失败；点传输栏的「重新装载」再试。')); return; }
  transport.seek(0);
  transport.play();
  tplaying.value = transport.playing;
}

/**
 * 渲染当前轨。**按住 Shift 点** = 整轨重渲（丢掉乐句缓存）——
 * 默认是 §4.6 增量渲染：只把改动过的乐句送引擎。
 */
async function doRender(e) {
  const full = !!(e && e.shiftKey);
  const err = await store.renderTrack(undefined, { full });
  if (err) { sayErr(err, t('看下面的渲染日志；常见原因是没选歌手、声库缺文件或引擎组件未装。'), store.renderWarnings.join('\n')); return; }
  // 渲完就能听：给「导出 WAV」一个动作按钮，省掉再找按钮这一步（P1-2）
  say(t('渲染完成，正在试听'), 'ok', { action: { label: t('导出 WAV'), run: () => doSave() } });
  await playAfterRender();
}

/**
 * 渲染所有声部轨。
 *
 * 渲染是串行的（两条 DiffSinger 同时跑会打满显存），一条几十秒，
 * 所以这里全程显示"正在渲染 i/n"（进度与分条文案都在 store 里），别让用户以为卡死了。
 */
async function doRenderAll(changedOnly = false) {
  const err = await store.renderAll(changedOnly);
  if (err) { sayErr(err, t('看下面的渲染日志；常见原因是没选歌手、声库缺文件或引擎组件未装。'), store.renderWarnings.join('\n')); return; }
  say(store.msg || t('全部轨渲染完成，正在试听'), 'ok', { action: { label: t('导出 WAV'), run: () => doSave() } });
  await playAfterRender();   // 全部渲完一次性装进传输器并起播
}

/** 静音要立刻听得见：改的是 lane 上的状态，而 lane 是 load() 时生成的 → 必须重装 */
async function onMuteVoice(x: any, e: Event) {
  store.pushUndo();
  store.patchTrack(x.id, { muted: !!(e.target as HTMLInputElement).checked });
  await reloadTransport();
}
async function onMuteAudio(x: any, e: Event) {
  store.patchAudio(x.id, { muted: !!(e.target as HTMLInputElement).checked });
  await reloadTransport();
}

async function doSaveStems() {
  try {
    const r = await store.exportStems();
    if (!r) return;
    const status = (r.stopped ? t('已停止导出') : t('原始分轨')) + ' · ' + r.saved.length + '/' + r.total;
    if (r.failed.length) {
      sayErr(status, t('部分分轨导出失败，请检查声库、伴奏和目标目录。'), r.failed.join('\n'));
    } else if (r.stopped) {
      say(status, 'warn');
    } else {
      say(status + ' · ' + r.dir, 'ok', { detail: r.saved.join('\n') });
    }
  } catch (e: any) {
    sayErr(t('分轨导出失败'), String(e?.message || e));
  }
}

const mixBusy = ref(false);
const mixProgress = ref(0);

async function exportMaster() {
  if (tpending.value || mixBusy.value || store.busy || projectBusy.value) return;
  const missing = store.tracks.filter(x => x.kind === 'voice' && !x.muted && x.notes.length &&
    (!x.singer || brokenBank(x, store.bankLinks)));
  if (missing.length) {
    sayErr(t('请先选择歌手'), missing.map(x => x.name || x.id).join('、'));
    return;
  }
  deck.value?.stop();
  transport.pause();
  const err = await store.renderAll(false, { full: true, audibleOnly: true });
  if (err) { sayErr(err); return; }
  await doSave();
}

async function doSave() {
  if (mixBusy.value || store.busy || projectBusy.value) return;
  const voices = store.tracks.filter(x => x.kind === 'voice' && !x.muted && x.notes.length);
  const audibleBacking = includeMidi.value || store.tracks.some(x => x.kind === 'audio' && !x.emptyAudio && !x.muted && !x.audio?.muted);
  const selected = store.transportBytes;
  if (!voices.length && !audibleBacking) {
    sayErr(t('没有可导出的未静音音轨。'));
    return;
  }
  const stale = new Set(store.staleRenderIds);
  if (voices.some(x => stale.has(x.id) && !(store.abWhich === 'A' && store.renderPrevByTrack[x.id]?.length))) {
    sayErr(t('声部已变化，请先只渲染改动再导出。'));
    return;
  }
  const missing = voices.filter(x => !selected[x.id]?.length);
  if (missing.length) {
    sayErr(t('有声部未渲染，请先渲染或静音后再导出。'), missing.map(x => x.name || x.id).join('、'));
    return;
  }
  const only = !audibleBacking && voices.length === 1 ? voices[0] : null;
  const direct = only && !store.meta.mix && !store.sampleRate && !needsMix(laneOf(only)) ? only : null;
  const name = direct ? (direct.name || 'render') + '.wav' : (store.meta?.title || tr.value?.name || 'render') + '_mix.wav';
  mixBusy.value = true;
  mixProgress.value = 0;
  try {
    let audio: Uint8Array | AudioBuffer;
    if (direct) {
      audio = selected[direct.id]!;
    } else {
      const err = await reloadTransport(true);
      if (err) { sayErr(err); return; }
      const rendered = await transport.renderOffline({ sampleRate: store.sampleRate });
      if (!rendered) { sayErr(t('混音失败'), t('先渲染一次，或导入一个伴奏。')); return; }
      if (store.protectOutput) protectMix(rendered);
      audio = rendered;
    }
    const source = wavSource(audio);
    const bridge = window.fuBridge;
    if (bridge?.saveWavBlock || bridge?.saveBinary) {
      const result = bridge.saveWavBlock
        ? await saveWavBlocks(bridge.saveWavBlock, name, source, (fraction: number) => {
          mixProgress.value = Math.floor(fraction * 100);
        })
        : await bridge.saveBinary({ name, data: new Uint8Array(await new Blob([...source.blocks()]).arrayBuffer()) });
      if (result?.ok) {
        say(t('已保存到：') + String(result.path || name), 'ok');
        recordExport({ kind: 'Singing WAV', name, path: result.path || '' });
      } else if (!result?.canceled) sayErr(t('保存失败：') + t(result?.error || '未知原因'));
      return;
    }
    const url = URL.createObjectURL(new Blob([...source.blocks()], { type: 'audio/wav' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    recordExport({ kind: 'Singing WAV', name, path: '' });
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (e: any) {
    sayErr(t('保存失败：') + t(String(e?.message || e)));
  } finally {
    mixBusy.value = false;
  }
}

/* ------------------------------------------------------------ 工程文件 */
/**
 * `.fufu` 自包含工程包。
 *
 * 编辑器状态原本只在内存里，关掉就没了；伴奏轨存的又是本机绝对路径，
 * 换台机器必然断链。工程包把伴奏一起打进 `files/`，轨道上只留 asset id。
 */
/* 工程状态徽标（未保存 / 文件名的单一来源）。
   ★ 脏标记用**撤销栈深度**当指纹：store 的约定是"任何修改前先 pushUndo"，
     所以栈深度变了 = 有改动；保存/打开/新建时记一次基准。
     比每次渲染都算一遍全量 JSON 便宜得多（工程动辄几千个音符）。 */
// ★ 撤销栈在 store 里是 createHistory 实例（_hist，非响应式），对外只暴露 histRev 计数器。
//   这里以前读 store.history.length —— 那个数组字段在合并中已删除，会在 setup 阶段直接抛异常。
const projectBusy = ref(false);
watch([tab,trackOrderLocked],()=>{closeTrackMenu();trackDrag.cancel('changed');});
const savedHistoryAt = ref(store.histRev);
const metadata = computed(() => JSON.stringify([store.meta, store.bpm, store.keySf, store.tempoMap, store.sigMap, store.sampleRate]));
const savedMeta = ref(metadata.value);
// The editor and the singing workspace can both save the shared project.
// Use the captured revision so edits made during a save stay marked dirty.
watch(() => store.projectSaved, saved => {
  if (!saved) return;
  savedHistoryAt.value = saved.rev;
  savedMeta.value = saved.meta;
}, { immediate: true, flush: 'sync' });
const dirty = computed(() => store.histRev !== savedHistoryAt.value || metadata.value !== savedMeta.value ||
  store.studio?.song?.studioRev !== store.studio?.savedRev);
useUpdateGuard(() => projectBusy.value || mixBusy.value || store.busy || busyImport.value || pinyinBusy.value
  ? 'WORK_ACTIVE' : dirty.value ? 'UNSAVED' : null);
const { enabled: idleEnabled, phase: idlePhase, error: idleError, retry: retryIdle } =
  useIdleRender(() => tab.value !== 'editor' || tplaying.value || tpending.value || app.playing ||
    mixBusy.value || projectBusy.value || busyImport.value || pinyinBusy.value || !!midiPick.value);
const projectFile = computed(() => store.projectPath.split(/[\\/]/).pop() || '');
const projectState = computed(() => {
  const label = projectFile.value || t('未保存到文件');
  if (dirty.value) return { text: label + t(' · 有未保存改动'), kind: 'dirty' };
  return { text: label, kind: store.projectPath ? 'saved' : 'none' };
});
function markSaved() {
  savedHistoryAt.value = store.histRev;
  savedMeta.value = metadata.value;
  // The empty project has no file yet, but it is a clean starting point.
  if (store.studio) store.studio.savedRev = store.studio.song.studioRev;
  store.projectSaved = { rev:savedHistoryAt.value, meta:savedMeta.value };
}

async function projectAction(action: () => Promise<void>) {
  if (projectBusy.value || busyImport.value || store.busy) {
    say(t('工程正在保存或打开，请稍后再试。'), 'warn');
    return;
  }
  projectBusy.value = true;
  try { await protectWrite(action); }
  catch (error) { sayErr(String(error)); }
  finally { projectBusy.value = false; }
}

function saveProject(saveAs: boolean) {
  return projectAction(async () => {
    const err = await store.saveProject(saveAs);
    if (err === null) return;
    if (err) { sayErr(err); return; }
    if (dirty.value) say(t('工程保存期间内容已变更，请再次保存。'), 'warn');
    else say(t('工程已保存：') + projectFile.value, 'ok');
  });
}

async function canReplaceProject() {
  return !dirty.value || app.confirmDialog({ msg: t('当前工程有未保存的修改，继续将放弃这些修改。') });
}

function openProject() {
  return projectAction(async () => {
    if (!(await canReplaceProject())) return;
    const err = await store.openProject();
    if (err === null) return;
    if (err) { sayErr(err); return; }
    focusVocalTrack();
    resetRollPanels();
    await reloadTransport();
  });
}
function newProject() {
  return projectAction(async () => {
    if (!(await canReplaceProject())) return;
    store.newProject();
    resetRollPanels();
    store.studio = createStudio(t('未命名工程'),t('音轨 1'));
    syncVocalClock(store,store.studio.song);
    markSaved();
  });
}

const missingTracks = computed(() => store.tracks.filter(track => track.kind === 'audio' && track.audio &&
  (!track.audio.path || store.missingAudio.some(m => m.trackId === track.id && m.sourcePath === track.audio?.path))));
function relinkAudio(id: string) {
  return projectAction(async () => {
    const path = await window.fuBridge?.pickAudio?.();
    if (!path) return;
    const durationMs = await probeDuration(path);
    store.patchAudio(id, { path, asset: '', fileName: path.split(/[\\/]/).pop() || 'audio', durationMs });
    store.missingAudio = store.missingAudio.filter(m => m.trackId !== id);
    await reloadTransport();
  });
}
function onTitle(e: Event) {
  store.meta = Object.assign({}, store.meta, { title: sval(e) });
}

// The workbench toolbar delegates to these handlers so opening and saving keep
// dirty-state protection, migration reports and the voice transport in sync.
const vocalEditor = computed(() => ({
  newProject, openProject, saveProject, dirty: dirty.value,
  busy: projectBusy.value || busyImport.value || mixBusy.value,
}));
defineExpose({ vocalEditor, focusRoll, projectTools });

/* ------------------------------------------------------------ 小工具 */
const sval = (e) => (e && e.target ? e.target.value : e);
const nval = (e, d) => { const v = parseFloat(e && e.target ? e.target.value : e); return Number.isFinite(v) ? v : d; };
</script>

<template>
  <div class="sing-page vocal-editor" @keydown.esc="dismissVoiceDrawer" :class="{ 'sing-embedded':embedded, 'roll-session':focusRoll }">
    <header v-if="!embedded" class="sing-head">
      <div class="sing-head-emblem"><Icon name="mic" :size="22" /></div>
      <div class="sing-head-copy">
        <div class="sing-kicker">{{ t('工作台') }} · {{ t('调教') }}</div>
        <div class="sing-title-row"><h1>{{ t('调教') }}</h1><span class="sing-badge">{{ t('歌声合成') }}</span></div>
        <p>{{ t('选歌手、画音符、填词，渲染成人声。') }}</p>
      </div>
    </header>
    <!-- ==================== 页签：编辑器 / 声库 ====================
         两页合并后入口只有一个（顶栏「调教」），这里切工作台的两半。
         用 v-show 保留编辑器状态（卷帘滚动位置、选中音符）；声库面板按需挂载，进页即拉列表。 -->
    <div v-show="!focusRoll || toolsOpen" ref="toolsMenu" class="sing-nav" v-slide-tabs="{ selector: '.sn-tab.on' }" :class="{ 'voice-menu':focusRoll }"
         :style="focusRoll ? toolsPosition : undefined" :aria-label="t('工具')" role="group" @keydown="focusMenuButton">
      <template v-if="focusRoll">
        <button class="sn-tab" data-guide="roll-project" :aria-pressed="projectTools" @click="setRollPanel('project')">
          <Icon name="folder" :size="15"/>{{ t('工程') }}
        </button>
        <button class="sn-tab" data-guide="roll-voices" :aria-pressed="sidebar === 'voices'" @click="toggleSidebar('voices')">
          <Icon name="layers" :size="15"/>{{ t('轨道') }}
        </button>
        <button class="sn-tab" data-guide="roll-singers" :aria-pressed="paletteOpen" @click="setRollPanel('singer')">
          <Icon name="mic" :size="15"/>{{ t('换歌手') }}
        </button>
        <button class="sn-tab" data-guide="roll-properties" :aria-pressed="propsOpen" @click="setRollPanel('properties')">
          <Icon name="sliders" :size="15"/>{{ t('轨道属性') }}
        </button>
        <button class="sn-tab" data-guide="roll-phrases" :aria-pressed="rollPanel === 'phrases'" @click="setRollPanel('phrases')">
          <Icon name="edit" :size="15"/>{{ t('乐句助手') }}
        </button>
        <button class="sn-tab" data-guide="roll-layers" :aria-pressed="rollPanel === 'layers'" @click="setRollPanel('layers')">
          <Icon name="viz" :size="15"/>{{ t('多轨叠置') }}
        </button>
        <button class="sn-tab" data-guide="roll-transport" :aria-pressed="rollPanel === 'transport'" @click="setRollPanel('transport')">
          <Icon name="play2" :size="15"/>{{ t('播放') }} · {{ t('循环') }}
        </button>
        <button class="sn-tab" data-guide="roll-render" :aria-pressed="rollPanel === 'render'" @click="setRollPanel('render')">
          <Icon name="zap" :size="15"/>{{ t('渲染') }} · {{ t('导出') }}
        </button>
        <span class="voice-menu-line"></span>
      </template>
      <button v-show="!focusRoll" class="sn-tab" :class="{ on: tab === 'editor' }" :aria-pressed="tab === 'editor'" data-guide="sing-tab-editor"
              :title="t('编辑器：给音符选歌手、填词、画音高/参数曲线，然后“渲染”成人声')" @click="setTab('editor')">
        <Icon name="edit" :size="13" /> {{ t('编辑器') }}
        <i>{{ t('选歌手 · 画音符 · 渲染') }}</i>
      </button>
      <button class="sn-tab" :class="{ on: tab === 'training' }" :aria-pressed="tab === 'training'" data-guide="sing-tab-training" @click="setTab('training')">
        <Icon name="spark" :size="13" /> {{ t('歌手与训练') }}
      </button>
      <button class="sn-tab" :class="{ on: tab === 'banks' }" :aria-pressed="tab === 'banks'" data-guide="sing-tab-banks"
              title="DiffSinger" @click="setTab('banks')">
        <Icon name="box" :size="13" /> {{ t('声库') }}
        <i>DiffSinger</i>
      </button>
      <SingerChoices v-if="tab==='banks'" import-only :label-for="bankLabel" :locked="projectBusy || tpending || mixBusy"/>
    </div>

    <!-- 轨列表右键菜单（复制 / 清空 / 删除） -->
    <div v-if="trackMenu" class="tk-menu-mask" @click="closeTrackMenu" @contextmenu.prevent="closeTrackMenu"></div>
    <Transition name="mnu">
    <div v-if="trackMenu" ref="trackMenuEl" class="tk-menu" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="trackMenu.track.name || t('未命名轨')" :style="trackMenuStyle()" @click.stop @keydown="focusMenuButton" @keydown.esc.prevent.stop="closeTrackMenu">
      <b>{{ trackMenu.track.name || t('未命名轨') }}</b>
      <button @click="toggleTrackLock(trackMenu.track);closeTrackMenu()"><Icon :name="trackMenu.track.locked?'unlock':'lock'" :size="13"/>{{ t(trackMenu.track.locked?'解锁轨道':'锁定轨道') }}</button>
      <button :disabled="!nextVoiceTrack(trackMenu.track.id,-1)" @click="menuMoveTrack(trackMenu.track.id,-1)">↑ {{ t('上移') }}</button>
      <button :disabled="!nextVoiceTrack(trackMenu.track.id,1)" @click="menuMoveTrack(trackMenu.track.id,1)">↓ {{ t('下移') }}</button>
      <button :disabled="trackMenu.track.locked" @click="renameTrack(trackMenu.track); closeTrackMenu()"><Icon name="edit" :size="13" /> {{ t('重命名') }}</button>
      <button @click="menuDuplicate(trackMenu.track)"><Icon name="copy" :size="13" /> {{ t('复制这条轨') }}</button>
      <button v-if="trackMenu.track.kind === 'voice'" :disabled="trackMenu.track.locked" @click="store.clearTrack(trackMenu.track.id); closeTrackMenu()"><Icon name="erase" :size="13" /> {{ t('清空音符') }}</button>
      <button class="danger" :disabled="trackMenu.track.locked" @click="store.removeTrack(trackMenu.track.id); closeTrackMenu()"><Icon name="trash" :size="13" /> {{ t('删除这条轨') }}</button>
    </div>
    </Transition>

    <SingerTraining ref="trainingPage" v-if="trainingLoaded" v-show="tab === 'training'" :visible="tab === 'training'"
      @banks="setTab('banks')" @editor="openVocalEditor" />
    <div v-show="tab === 'editor' && (!focusRoll || rollPanel === 'transport' || rollPanel === 'render')" class="vocal-dock">
      <div v-show="!focusRoll || rollPanel === 'transport'" class="xport voice-xport" data-guide="sing-transport">
        <button class="btn sm voice-side" :class="{ on: sidebar === 'voices' }" @click="toggleSidebar('voices')"><Icon name="layers" :size="13"/> {{ t('声部') }}</button>
        <button v-if="tr && !isAudio" class="btn sm inspector-switch" :aria-pressed="sidebar === 'details'" :class="{ on: sidebar === 'details' }" @click="toggleSidebar('details')">{{ t('音符属性') }}</button>
        <button class="btn sm" :class="{ on: showProject }" @click="focusRoll ? setRollPanel('project') : showProject = !showProject"><Icon name="sliders" :size="12"/> {{ t('工程') }}</button>
        <!-- 撤销 / 重做：覆盖音符、轨道、效果链、自动化、轨名（页面级；栈在 store._hist，计数器 histRev） -->
        <button class="ib" :disabled="!store.canUndo" :title="t('撤销 Ctrl+Z')" @click="store.undo()">
          <Icon name="undo" :size="13" />
        </button>
        <button class="ib" :disabled="!store.canRedo" :title="t('重做 Ctrl+Shift+Z')" @click="store.redo()">
          <Icon name="redo" :size="13" />
        </button>

        <button class="btn" :disabled="tpending" :title="t('播放 / 暂停')" @click="tplay">
          <Icon :name="tplaying ? 'pause' : 'play'" :size="13" />
        </button>
        <button class="btn" :title="t('停止（回到 0）')" @click="tstop">
          <Icon name="stop" :size="12" />
        </button>
        <!-- 进度条上叠一层循环区间色块：A/B 设在哪一眼可见 -->
        <div class="xbar-wrap">
          <i v-if="loopStyle" class="xbar-loop" :style="loopStyle" :class="{ on: loopOn }" />
          <input
            class="xbar" type="range" min="0" :max="Math.max(1, transport.durationMs)"
            :value="tpos" @input="tseek" :disabled="tpending"
          />
        </div>
        <!-- 时间码点一下就能跳（长曲里拖进度条很难对准） -->
        <button class="xtime small" :title="t('点击输入时间跳转')" @click="jumpToTime">
          {{ fmtMs(tpos) }} / {{ fmtMs(transport.durationMs) }}
        </button>
        <!-- 循环区间：A/B 都取当前播放位置；开着循环时到 B 自动回 A -->
        <button class="btn sm" :class="{ on: loopOn }" :title="t('循环区间开关（A/B 之间反复听）')" @click="toggleLoop">
          <Icon name="loop" :size="12" /> {{ t('循环') }}
        </button>
        <button class="btn sm" :title="t('把当前播放位置设为循环起点 A')" @click="markLoop('a')">A</button>
        <button class="btn sm" :title="t('把当前播放位置设为循环终点 B')" @click="markLoop('b')">B</button>
        <button v-if="loopB - loopA >= 20" class="btn sm ghost" :title="t('清除循环区间')" @click="clearLoopRegion">{{ t('清区间') }}</button>
        <!-- 跟随播放：播放头跑出可视区就自动滚过去 -->
        <!-- 图标按钮一律带文字：静态截图里 ◎ / ↻ 这种符号认不出来（本轮 UX 复核第 13 条） -->
        <button class="btn sm" :class="{ on: follow }" :title="t('跟随播放滚动卷帘')" @click="toggleFollow">
          <Icon name="target" :size="12" /> {{ t('跟随') }}
        </button>
        <button class="btn" :disabled="tpending" :title="t('重新装载伴奏与渲染结果')"
                @click="reloadTransport">
          <Icon name="refresh" :size="12" /> {{ t('重载') }}
        </button>
        <button v-if="store.tracks.some(x => x.kind === 'audio' ? !x.emptyAudio : x.notes.length)" class="ib" type="button"
                data-guide="sing-quick-stems" :disabled="tpending || store.busy || mixBusy || projectBusy"
                :title="t('导出原始分轨')" @click="doSaveStems">{{t('导出分轨')}}</button>
        <button class="ib" type="button" @click="showExtras = !showExtras" :class="{ on: showExtras }" :title="t('导出与变速')"><Icon name="save" :size="13" /> {{ t('导出与变速') }}</button>
      </div>
      <div v-if="showExtras" class="xport more-xport">
        <!-- 变速试听：慢放核对咬字、快放通听全曲（与播放器里的变速互不影响） -->
        <select class="dev select-input" :value="rate" :title="t('变速试听（不改工程 BPM）')"
                @change="setPlayRate(nval($event, 1))">
          <option :value="0.5">0.5×</option>
          <option :value="0.75">0.75×</option>
          <option :value="1">1.0×</option>
          <option :value="1.25">1.25×</option>
          <option :value="1.5">1.5×</option>
          <option :value="2">2.0×</option>
        </select>
        <label v-if="hasMidi" class="small"><input type="checkbox" v-model="includeMidi" :disabled="tpending || mixBusy || tplaying" /> {{ t('混入工程 MIDI') }}</label>
        <span v-if="transport.lanes.length" class="muted small">
          {{ transport.lanes.length }} {{ t('条同时播放') }}
        </span>
        <div v-if="includeMidi || store.renderUrl || store.tracks.some(x => x.kind === 'audio' ? !x.emptyAudio : x.notes.length)" class="xport-exports">
          <button v-if="includeMidi || store.renderUrl || store.tracks.some(x => x.kind === 'audio' && !x.emptyAudio)" class="btn" data-guide="sing-mix" :disabled="tpending || store.busy || mixBusy || projectBusy" @click="doSave">
            <Icon name="save" :size="12" /> {{ mixBusy ? (mixProgress ? mixProgress + '%' : t('正在准备 WAV…')) : t('导出 WAV') }}
          </button>
          <button v-if="store.tracks.some(x => x.kind === 'audio' ? !x.emptyAudio : x.notes.length)" class="btn"
                  data-guide="sing-stems" :disabled="tpending || store.busy || mixBusy || projectBusy"
                  :title="t('每个非空声部重新合成，伴奏从源文件起点导出。包括静音轨，不含混音效果和剪辑。重名自动编号。')"
                  @click="doSaveStems">
            <Icon name="save" :size="12" /> {{ t('导出原始分轨') }}
          </button>
        </div>
      </div>
    </div>
    <div class="sing" :class="{ voicesShown: sidebar === 'voices', detailsShown: sidebar === 'details' }" v-show="tab === 'editor'">
    <!-- ==================== 左：轨道列表 ==================== -->
      <aside v-show="!focusRoll || sidebar === 'voices'" class="trk">
      <div class="trk-head">
        <Icon name="layers" :size="14" />
        <b :title="t('声部轨 = 一条人声轨，用声库唱出来；伴奏轨是音频，只跟着播放不参与合成')">{{ t('轨道') }}</b>
        <span class="sp" />
          <button v-if="focusRoll" type="button" class="ib" :aria-label="t('关闭')" @click="sidebar = ''">×</button>
        <button class="ib" data-guide="sing-new-track" :title="t('新建 DiffSinger 轨')" @click="addTrack('diffsinger')">
          <Icon name="plus" :size="12" /> DS
        </button>
      </div>

      <!-- 导入：音频（伴奏轨，对应上游 UWavePart）与 MIDI -->
      <button type="button" class="btn sm bank-start" @click="setTab('training')"><Icon name="mic" :size="13" /> {{ t('试唱与安装') }}</button>
      <div class="trk-import">
        <div v-if="!embedded" class="trk-new-audio">
          <button class="ib wide" data-guide="sing-add-audio" :disabled="projectBusy || busyImport"
                  @click="store.addEmptyAudioTrack('audio')"><Icon name="plus" :size="12" />{{ t('空白音频轨') }}</button>
          <button class="ib wide" data-guide="sing-add-backing" :disabled="projectBusy || busyImport"
                  @click="store.addEmptyAudioTrack('backing')"><Icon name="plus" :size="12" />{{ t('空白伴奏轨') }}</button>
        </div>
        <button class="ib wide" data-guide="sing-import-audio" :disabled="busyImport"
                :title="t('伴奏轨：导入一段音频（伴奏 / 干声），只跟着播放，不参与声库合成')" @click="importAudio()">
          <Icon name="music" :size="12" /> {{ t('导入音频（伴奏）') }}
        </button>
        <button class="ib wide" data-guide="sing-import-midi" :disabled="busyImport" @click="importMidi">
          <Icon name="import" :size="12" /> {{ t('导入 MIDI') }}
        </button>
        <!-- 曲库里的 MIDI 本来就在数据目录里，没必要再走一次系统文件对话框 -->
        <button class="ib wide" data-guide="sing-import-library" :disabled="busyImport"
                :title="t('曲库 = 在「音乐」页导入的 MIDI 资料库（这里选一首直接建轨）')" @click="openLibraryDialog">
          <Icon name="folder" :size="12" /> {{ t('从曲库选') }}
        </button>
      </div>

      <div class="trk-list" data-guide="sing-tracks">
        <div
          v-for="(x, xi) in store.tracks" :key="x.id"
          class="trk-item" :data-vocal-track="x.id"
          :class="{ on:x.id===store.activeTrackId, dragging:dragId===x.id,
            'insert-before':dragOver===x.id&&xi<dragIndex,'insert-after':dragOver===x.id&&xi>dragIndex }"
          @click="store.selectTrack(x.id)" @pointerdown="trackDrag.down"
          @contextmenu="openTrackMenu($event,x)" @dblclick="renameTrack(x,$event)"
        >
          <div class="trk-row1">
            <button type="button" class="tk-drag" :title="t('拖动排序')" :aria-label="t('拖动排序')+' · '+x.name"
                    aria-keyshortcuts="ArrowUp ArrowDown F2 Shift+F10" @click.stop="store.selectTrack(x.id)"
                    @keydown.f2.prevent.stop="renameTrack(x)" @keydown.shift.f10.stop.prevent="openTrackMenu($event,x)"
                    @keydown.up.stop.prevent="stepTrack($event,x.id,-1)" @keydown.down.stop.prevent="stepTrack($event,x.id,1)">
              <Icon name="drag" :size="11" />
            </button>
            <span v-if="x.kind === 'audio'" class="eng audio-kind">{{ x.audioRole === 'audio' ? t('音频') : t('伴奏') }}</span>
            <span v-else class="eng e-diffsinger" title="DiffSinger">DS</span>
            <input class="nm" :readonly="!!x.locked" :value="x.name" :placeholder="t('未命名轨')" :title="t('双击改名')" :aria-label="t('轨道名称')"
                   @click.stop @dblclick.stop @change="inlineTrackName($event,x)"
                   @keydown.enter.stop="!$event.isComposing&&($event.currentTarget as HTMLInputElement).blur()"
                   @keydown.esc.stop="!$event.isComposing&&inlineTrackName($event,x,true)" />
            <button class="ib" :class="{ on: !!(x.muted || x.audio?.muted) }" :title="t('静音（M）')" @click.stop="toggleMute(x)">
              <Icon name="volume" :size="11" />
            </button>
            <button class="ib" :title="t('独奏：只留这一条出声（再点恢复）')" @click.stop="store.toggleSolo(x.id); reloadCurrentMix()">
              S
            </button>
            <button type="button" class="ib" :disabled="trackOrderLocked" :aria-pressed="!!x.locked"
                    :title="t(x.locked?'解锁轨道':'锁定轨道')" :aria-label="t(x.locked?'解锁轨道':'锁定轨道')+' · '+x.name"
                    @click.stop="toggleTrackLock(x)"><Icon :name="x.locked?'lock':'unlock'" :size="13"/></button>
            <button class="ib del" :disabled="x.locked" :title="t('删除轨')" @click.stop="store.removeTrack(x.id)">
              <Icon name="trash" :size="11" />
            </button>
          </div>
          <!-- 声部轨：选歌手 + 语言；音频轨：文件信息 + 静音 -->
          <template v-if="x.kind === 'voice'">
            <select class="pth" :value="selectedBank(x)?.dir || x.singer || ''" :title="x.singerName || x.singer || t('该轨使用哪个声库')"
                    :aria-label="t('该轨使用哪个声库')" :disabled="x.locked || store.busy || pickingSinger"
                    @click.stop @change="onSingerPick(x.id, $event)">
              <option value="">{{ t('（未选歌手）') }}</option>
              <option v-if="x.singer && !selectedBank(x)" :value="x.singer">
                {{ shortBankName(x.singerName || bankFolder(x.singer)) }}
              </option>
              <option v-for="b in bankMenu" :key="b.dir" :value="b.dir" :title="b.label">{{ bankLabel(b) }}</option>
            </select>
            <button class="ib" :title="t('刷新声库列表')" @click.stop="store.loadBanks()">
              <Icon name="refresh" :size="11" />
            </button>
            <div class="trk-row2" @click.stop>
              <select class="lang" :disabled="x.locked" :value="x.language" :aria-label="t('音素器')" @click.stop
                      @change="store.pushUndo(); store.patchTrack(x.id, { language: sval($event) })">
                <option v-for="L in LANGUAGES" :key="L.code" :value="L.code">{{ L.code === 'zh' ? 'DIFFS ZH · ' : '' }}{{ L.label }}</option>
              </select>
              <!-- 渲染状态：已渲染 ● / 已过期 ⚠（音符改过，听到的还是上一版） -->
              <span v-if="store.renderByTrack[x.id] && store.staleRenderIds.includes(x.id)" class="rdy stale"
                    :title="t('音符改过，渲染结果已过期 —— 点「渲染本轨」重渲才听得到')">⚠</span>
              <span v-else-if="store.renderByTrack[x.id]" class="rdy"
                    :title="t('已渲染，播放时会一起响')">●</span>
              <label class="ck" :title="t('静音')">
                <input type="checkbox" :checked="!!x.muted" @change="onMuteVoice(x, $event)" />
                <span>{{ t('静音') }}</span>
              </label>
              <span class="cnt">{{ x.notes.length }} {{ t('音符') }}</span>
            </div>
          </template>
          <div v-else-if="x.emptyAudio" class="trk-row2">
            <span class="muted small">{{ t('空轨') }}</span>
            <button class="btn sm" data-guide="sing-bind-audio" :disabled="x.locked || projectBusy || busyImport"
                    @click.stop="store.selectTrack(x.id); importAudio(x.id)">
              <Icon name="folder" :size="12" /> {{ t('选择音频') }}
            </button>
          </div>
          <template v-else>
            <div class="trk-row2" @click.stop>
              <span class="muted small" :title="x.audio?.path">
                {{ ((x.audio?.durationMs || 0) / 1000).toFixed(1) }}s
              </span>
              <label class="ck" :title="t('静音')">
                <input type="checkbox" :checked="!!(x.audio?.muted || x.muted)"
                       @change="onMuteAudio(x, $event)" />
                <span>{{ t('静音') }}</span>
              </label>
              <button class="ib" :title="t('从头播放')" @click="reloadThenPlay">
                <Icon name="play" :size="11" />
              </button>
            </div>
          </template>
        </div>
      </div>
    </aside>

    <!-- ==================== 右：共用编辑器 ==================== -->
    <section class="edt">
      <!-- 工程文件：新建 / 打开 / 保存 / 另存为 -->
      <div v-show="showProject || !embedded" class="proj" data-guide="sing-project">
        <input class="ptitle text-input" :value="store.meta.title" :placeholder="t('工程标题')"
               @change="onTitle" />
        <button v-if="!embedded" class="btn" :title="t('新建一个空工程')" @click="newProject">
          <Icon name="plus" :size="12" /> {{ t('新建') }}
        </button>
        <button v-if="!embedded" class="btn" :title="t('打开工程（.fufu / OpenUTAU .ustx / .ust）')" @click="openProject">
          <Icon name="folder" :size="12" /> {{ t('打开') }}
        </button>
        <!-- 工程级参数（P2-3）：BPM / 拍号 / 对齐偏移。三个都是**整个工程**的属性，
             所以放在工程条上，而不是藏在某条轨的属性里。 -->
        <label class="proj-field" :title="t('工程 BPM：音符位置存的是拍，改 BPM 时音符相对小节不动，只有时间长度变')">
          {{ t('BPM') }}
          <input type="number" min="1" max="400" :value="store.bpm" @change="store.bpm = nval($event, 120)" />
        </label>
        <label class="proj-field">
          {{ t('采样率') }}
          <select v-model.number="store.sampleRate" :disabled="projectBusy || mixBusy || tpending || tplaying"
                  data-guide="sing-sample-rate">
            <option :value="0">{{ t('自动') }}</option>
            <option v-for="rate in [44100, 48000, 96000, 192000]" :key="rate" :value="rate">{{ rate / 1000 }} kHz</option>
          </select>
        </label>
        <label class="proj-field" :title="t('拍号：只改卷帘的小节线与编号，不动任何音符')">
          {{ t('拍号') }}
          <select :value="store.meta.timeSig || '4/4'" @change="onTimeSig($event)">
            <option value="2/4">2/4</option>
            <option value="3/4">3/4</option>
            <option value="4/4">4/4</option>
            <option value="6/8">6/8</option>
          </select>
        </label>
        <!-- 对齐偏移：**即时生效**（改了立刻按增量平移，可撤销）。
             以前是"填数字 + 点应用"，而同一排的 BPM / 拍号却是即时生效 —— 三种提交语义混着，
             用户没法预期（UX 复核第 7 条）。现在参数一律即时，动作只有"保存到文件"这一种显式提交。 -->
        <label class="proj-field" :title="t('对齐偏移：改了立刻把当前声部轨的音符整体平移这么多毫秒（负数=提前），可撤销；伴奏轨不动')">
          {{ t('对齐偏移') }}
          <input class="al-ms" type="number" step="5" data-guide="sing-align" :value="alignMs" @change="onAlignMs" />
          <span class="muted">ms</span>
        </label>
        <span class="sp" />
        <span class="pstate" :class="projectState.kind" data-guide="sing-project-state"
              :title="store.projectPath || t('还没有保存过（保存后会生成 .fufu 工程包）')">
          <Icon :name="projectState.kind === 'dirty' ? 'edit' : (projectState.kind === 'saved' ? 'check' : 'info')" :size="11" />
          {{ projectState.text }}
        </span>
        <button v-if="!embedded" class="btn" :class="{ primary: dirty }" data-guide="sing-save" :disabled="projectBusy" :title="t('保存到当前工程文件（Ctrl+S）')" @click="saveProject(false)">
          <Icon name="save" :size="12" /> {{ t('保存') }}
        </button>
        <button v-if="!embedded" class="btn" :title="t('换一个文件保存')" :disabled="projectBusy" @click="saveProject(true)">
          <Icon name="copy" :size="12" /> {{ t('另存为') }}
        </button>
      </div>
      <!-- ★ 编排时间线（对齐 OpenUTAU 的「轨道行 → part 块」）：每轨一行铺 part 块，
           拖动块 = 平移整段音符，双击块 = 切到该轨并让卷帘聚焦到这段。可折叠。 -->
      <div class="arr-head" v-if="showProject || arrangeOpen">
        <button class="btn" :title="t('多轨时间线：每条轨一行，part 块铺在时间轴上（对齐 OpenUTAU）')"
                @click="arrangeOpen = !arrangeOpen">
          <Icon :name="arrangeOpen ? 'chevron' : 'chevron'" :size="12"
                :style="{ transform: arrangeOpen ? 'rotate(180deg)' : 'none' }" /> {{ t('时间线') }}
        </button>
        <span class="sp" />
        <!-- FLAD-04：参数 → 自动化 clip 的入口（取 store.lastTweakedParam） -->
        <button class="btn" :disabled="!store.lastTweakedParam"
                :title="t('从最后调整创建') + ' · ' + (store.lastTweakedParam ? (store.lastTweakedParam.parameterId) : t('请先调整一个参数'))"
                @click="createClipFromTweak">
          <Icon name="spark" :size="12" /> {{ t('从最后调整创建') }}
        </button>
        <template v-if="selClipId">
          <button class="btn sm" @click="duplicateClip">{{ t('复制自动化') }}</button>
          <button class="btn sm" @click="toggleClipFade('in')">{{ t('淡入') }}</button>
          <button class="btn sm" @click="toggleClipFade('out')">{{ t('淡出') }}</button>
          <button class="btn sm" @click="toggleClipLoop">{{ t('循环') }}</button>
          <button class="btn sm" @click="deleteClip">{{ t('删除自动化') }}</button>
        </template>
      </div>
      <ArrangeView v-if="arrangeOpen" class="arrv" data-guide="sing-arrange" :tracks="arrangeTracks"
                   :bpm="store.bpm" :beats-per-bar="beatsPerBar"
                   :playhead-beat="playheadBeat"
                   :active-track-id="store.activeTrackId"
                   :roll-viewport="rollViewport"
                   :clips="store.automationClips"
                   :selected-clip-id="selClipId"
                   @pick-track="onArrPick" @open-part="onArrOpen" @move-part="onArrMove"
                   @select-clip="onClipSelect" @clip-drag-start="onClipDragStart"
                   @move-clip="onClipMove" @resize-clip="onClipResize" @clip-drag-end="onClipDragEnd"
                   @clip-menu="onClipMenu" />
      <VoicebankRecovery :disabled="projectBusy || store.busy" @manage="setTab('banks')" />
      <ul v-if="missingTracks.length" class="warn small">
        <li v-for="track in missingTracks" :key="track.id">
          {{ t('缺失的伴奏') }} · {{ track.audio?.fileName || track.name }}
          <button class="btn sm" :disabled="projectBusy" @click="relinkAudio(track.id)">{{ t('重新关联伴奏') }}</button>
        </li>
      </ul>

      <div v-show="!focusRoll || rollPanel === 'render'" class="edt-bar">
        <button v-if="!isAudio" class="ib" :disabled="trackLocked" @click="focusRoll ? setRollPanel('singer') : paletteOpen = !paletteOpen" :title="t('试唱与安装')"><Icon name="mic" :size="13" /> {{ t('换歌手') }}</button>
        <template v-if="tr">
          <span class="tag" :class="isAudio ? 'e-audio' : 'e-' + tr.engine">
            {{ isAudio ? (tr.audioRole === 'audio' ? t('音频') : t('伴奏')) : 'DiffSinger' }}
          </span>
          <button v-if="trackLocked" type="button" class="btn sm" :disabled="trackOrderLocked" @click="toggleTrackLock(tr)"><Icon name="lock" :size="13"/>{{t('解锁轨道')}}</button>
          <span class="who" :title="isAudio ? tr.audio?.path : tr.singer">{{ isAudio ? (tr.audio?.fileName || tr.name) : (shortBankName(singerTitle) || t('未选歌手')) }}</span>
          <span v-if="!isAudio" class="muted small" :title="t('语言：决定歌词怎么转发音')">{{ langLabel(tr.language) }} · {{ tr.notes.length }} {{ t('音符') }}</span>
        </template>
        <span v-else class="muted small">{{ t('左侧选一条轨道') }}</span>

        <span class="sp" />
        <button class="btn" data-guide="sing-track-props" :disabled="!tr || trackLocked"
                :title="t('这条轨怎么唱：引擎参数 / 效果链 / 自动化（后两块只作用于本轨）')" @click="focusRoll ? setRollPanel('properties') : propsOpen = !propsOpen">
          <Icon name="sliders" :size="13" /> {{ t('轨道属性') }}
        </button>
        <!-- 轨道渲染器：放在渲染按钮旁边 —— 它是「点下去会发生什么」的一部分。 -->
        <!-- 主动作：渲染本轨。前置条件不满足时**按钮本身就变样并说明为什么**（不只是变淡），
             原因同时挂 title 与下方那行提示，不让用户猜（UX 复核第 4 条）。 -->
        <button v-if="!isAudio" class="btn primary" :class="{ blocked: renderBlocked }" data-guide="sing-render"
                :disabled="renderBlocked"
                :title="renderReason || t('渲染 = 用声库把音符唱成音频（不是实时合成）。只重渲改动过的乐句；按住 Shift 点 = 整轨重渲')"
                @click="doRender">
          <Icon :name="renderBlocked ? 'info' : 'play'" :size="13" />
          {{ t('渲染本轨') }}
        </button>
        <button v-if="showExtras" class="btn" data-guide="sing-render-changed" :disabled="store.busy || !store.pendingRenderIds.length"
                @click="doRenderAll(true)">{{ t('只渲染改动') }} · {{ store.pendingRenderIds.length }}</button>
        <button class="btn" data-guide="sing-render-all" :disabled="store.busy || !store.renderableTracks.length" @click="doRenderAll()"
                :title="t('渲染全部声部轨（同样用声库合成成音频），渲完一起播放')">
          <Icon name="zap" :size="13" /> {{ t('渲染全部轨') }}
        </button>

        <span v-if="isDesktop && showExtras" class="idle-render small" data-guide="sing-idle-render">
          <label :title="t('首次手动渲染后，在本机自动更新改动过的声部。关闭后，正在处理的结果将丢弃。')">
            <input type="checkbox" v-model="idleEnabled"> {{ t('空闲自动渲染') }}
          </label>
          <span class="muted" role="status">
            <template v-if="idlePhase === 'waiting'">{{ t('等待空闲') }}</template>
            <template v-else-if="idlePhase === 'paused'">{{ t('自动渲染已暂停') }}</template>
            <template v-else-if="idlePhase === 'running'">{{ t('自动渲染中') }}</template>
          </span>
        </span>

        <!-- §4.6 增量渲染：只把改动过的乐句送引擎。这里如实显示"复用了几句"，别让人以为每次都在重算 -->
        <span v-if="renderStats" class="rs-badge" data-guide="sing-render-stats"
              :title="t('只有改动过的乐句会重新送引擎；一点没改就一次都不发')">
          {{ t('本轨 ') }}{{ renderStats.phrases }}{{ t(' 句：复用 ') }}{{ renderStats.reused }}{{ t(' / 新渲 ') }}{{ renderStats.rendered }}
          <span class="muted">· {{ renderStats.ms }} ms</span>
        </span>

        <!-- §4.6 A/B 对比：A = 上一版，B = 最新一版。换的是声源，播放头不动 -->
        <span v-if="store.renderUrlA && store.renderUrlB" class="ab-group" data-guide="sing-ab">
          <span class="muted small">{{ t('对比') }}</span>
          <button class="btn sm" :class="{ primary: store.abWhich === 'A' }"
                  :title="t('听上一版渲染结果')" :disabled="tpending || store.busy || mixBusy" @click="switchTake('A')">A {{ t('上一版') }}</button>
          <button class="btn sm" :class="{ primary: store.abWhich === 'B' }"
                  :title="t('听最新一版渲染结果')" :disabled="tpending || store.busy || mixBusy" @click="switchTake('B')">B {{ t('最新') }}</button>
          <button v-if="store.abWhich === 'A' && store.renderPrevByTrack[store.activeTrackId]?.length" class="btn sm" :title="t('把上一版作为当前结果（乐句缓存随之作废）')"
                  :disabled="tpending || store.busy || mixBusy" @click="store.adoptA()">{{ t('采用 A') }}</button>
        </span>
      </div>

      <p v-if="idlePhase === 'failed'" role="status" class="edt-msg small bad">
        <Icon name="info" :size="12" /> {{ t('自动渲染失败') }} · {{ t(idleError) }}
        <button class="btn sm" @click="retryIdle">{{ t('重试') }}</button>
      </p>
      <div v-if="tab === 'editor' && !isAudio && (paletteOpen || (!focusRoll && emptyKind && !tr?.singer))" class="choose-voice" data-guide="sing-empty">
        <SingerChoices compact :label-for="bankLabel" :locked="trackLocked || pickingSinger || projectBusy || tpending || mixBusy"
          @pick="assignBank(tr, $event, true)" @manage="setTab('training')" />
      </div>
      <div v-if="isAudio && tr" class="audio-return" data-guide="sing-audio-return">
        <Icon name="music" :size="28" />
        <strong :title="tr.audio?.path">{{ tr.audio?.fileName || tr.name }}</strong>
        <span v-if="tr.audio?.durationMs" class="muted small">{{ fmtMs(tr.audio.durationMs) }}</span>
        <div class="audio-actions">
          <button v-if="tr.emptyAudio" class="btn" :disabled="trackLocked || projectBusy || busyImport" @click="importAudio(tr.id)">
            <Icon name="folder" :size="13" /> {{ t('选择音频') }}
          </button>
          <button v-else-if="tr.audio?.path" class="btn" :disabled="projectBusy || tpending" @click="reloadThenPlay">
            <Icon name="play" :size="13" /> {{ t('从头播放') }}
          </button>
          <button v-if="voiceTracks.length" class="btn primary" @click="focusVocalTrack">{{ t('返回卷帘') }}</button>
          <button v-else class="btn primary" :disabled="projectBusy || store.busy" @click="addTrack('diffsinger')">
            <Icon name="plus" :size="13" /> {{ t('新建歌声轨') }}
          </button>
        </div>
      </div>
      <div v-show="!isAudio && (!focusRoll || rollPanel === 'phrases')" class="voice-phrases">
        <PhraseAssistant v-if="!isAudio && !trackLocked" />
        <PhraseDeck ref="deck" :visible="tab === 'editor'" :playing="tplaying" :locked="trackLocked || tpending || mixBusy || projectBusy"
          @jump="focusPhrase" @before-play="transport.pause()" @lyrics="fillPhrase" @export="exportMaster" />
      </div>
      <!-- 渲染进行中：进度条 + 分条文案 + 取消入口（不然长曲只能干等） -->
      <div v-if="store.busy" class="edt-prog-wrap">
        <div class="edt-prog"><i :style="{ transform: 'scaleX(' + ((store.progress) / 100) + ')' }" /></div>
        <span class="muted small">{{ store.msg || t('正在渲染…') }}</span>
        <button v-if="idlePhase !== 'running'" class="btn sm" :title="t('正在渲染的这一条不会被打断，它跑完即停')" @click="store.cancelRender">
          <Icon name="stop" :size="12" /> {{ t('停止后续渲染') }}
        </button>
      </div>
      <!-- 渲染门禁原因：只在"想渲但渲不了"时显示，平时不占位（提示本身走 app.toast，见 P1-4） -->
      <p v-if="(!focusRoll || rollPanel === 'render') && renderReason && !store.busy && !isAudio" class="edt-msg small hint" data-guide="sing-render-why">
        <Icon name="info" :size="12" /> {{ renderReason }}
      </p>
      <!-- 传输栏：伴奏与渲染结果**同时播放**（Web Audio 单时钟，采样级同步） -->
      <ul v-if="store.renderWarnings.length" class="warn small">
        <li v-for="(w, i) in store.renderWarnings" :key="i">{{ w }}</li>
      </ul>

      <!-- 轨道属性：参数 / 效果链 / 自动化（后两者都是**本轨独享**的） -->
      <div v-if="propsOpen && tr && !trackLocked" class="tprops">
        <div class="tabs small">
          <button class="tab" :class="{ on: propsTab === 'params' }"
                  :title="t('参数 = 这条轨怎么发声：推理后端、采样音，以及 PIT（音高）/ VOL（音量）/ PAN（声像）等引擎参数')" @click="propsTab = 'params'">
            <Icon name="gear" :size="12" /> {{ t('参数') }}
          </button>
          <button class="tab" :class="{ on: propsTab === 'fx' }"
                  :title="t('效果链 = 按顺序挂在这条轨音频上的处理（EQ / 压缩 / 混响…），只影响本轨的播放')" @click="propsTab = 'fx'">
            <Icon name="spark" :size="12" /> {{ t('效果链') }}<span v-if="fxList.length" class="cnt">{{ fxList.length }}</span>
          </button>
          <button class="tab" :class="{ on: propsTab === 'auto' }"
                  :title="t('自动化 = 随时间变化的参数曲线（音量 / 声像 / 颤音…）；写进工程，播放时按曲线走')" @click="propsTab = 'auto'">
            <Icon name="cclane" :size="12" /> {{ t('自动化') }}<span v-if="tr.curves && tr.curves.length" class="cnt">{{ tr.curves.length }}</span>
          </button>
          <span class="sp" />
          <button class="ib" :title="t('收起')" @click="propsOpen = false">×</button>
        </div>

        <!-- ── 参数 ── -->
        <div v-if="propsTab === 'params'" class="props small">
          <!-- 推理后端 / 采样音属于"这条轨怎么渲"，从顶栏下沉到这里 -->
          <label :title="t('推理后端：优先用哪个计算设备')">{{ t('推理后端') }}
            <select :value="store.device" @change="store.device = sval($event)">
              <option value="auto">{{ t('自动') }}</option>
              <option value="cpu">CPU</option>
              <option value="cuda">CUDA</option>
              <option value="dml">DirectML</option>
            </select>
          </label>
          <span v-if="dsDevice" class="ds-device muted" role="status">
            {{ t('本次渲染') }} <strong>{{ dsDevice.label }}</strong>
            <span v-if="deviceNotice"> · {{ deviceNotice }}</span>
          </span>
          <template v-if="isDs">
            <label>{{ t('深度') }}<input type="number" step="0.05" min="0" max="1" :value="tr.depth ?? 1"
              @change="store.pushUndo(); store.patchTrack(tr.id, { depth: nval($event, 1) })" /></label>
            <label>{{ t('采样步数') }}<input type="number" min="1" :value="tr.steps ?? RENDER_STEPS"
              @change="store.pushUndo(); store.patchTrack(tr.id, { steps: Math.max(1, Math.round(nval($event, RENDER_STEPS))) })" /></label>
            <label><input type="checkbox" v-model="store.levelAuditions" /> {{ t('试听均衡') }}</label>
            <label :title="t('保护首尾与过载，原始分轨除外')">
              <input type="checkbox" v-model="store.protectOutput" :disabled="store.busy || mixBusy" /> {{ t('防爆音') }}
            </label>
          </template>
          <label>{{ t('BPM') }}<input type="number" min="1" :value="store.bpm"
            @change="store.bpm = nval($event, 120)" /></label>
          <label :title="t('整条轨的增益（dB）：0 = 原样，负值衰减')">{{ t('轨增益') }}
            <input type="number" step="0.5" min="-60" max="6"
              :value="tr.audio?.gainDb ?? tr.gainDb ?? 0"
              @change="onGainDb($event)" /><span class="muted">dB</span></label>
          <label>{{ t('参数预设') }}
            <select v-model="singPresetSel" :disabled="isAudio">
              <option value="" disabled>{{ t('选择已保存预设') }}</option>
              <option v-for="p in singPresets" :key="p.id" :value="p.name">{{ p.name }}</option>
            </select>
          </label>
          <button class="btn sm" :disabled="isAudio || !singPresetSel" @click="applySingPreset">{{ t('应用') }}</button>
          <button class="btn sm" :disabled="isAudio" @click="saveSingPreset">{{ t('保存预设') }}</button>
          <button v-if="singPresetSel" class="btn sm" :disabled="isAudio" @click="deleteSingPreset">{{ t('删除预设') }}</button>
        </div>

        <!-- ── 效果链（本轨独享，顺序 = 信号流） ── -->
        <div v-else-if="propsTab === 'fx'" class="fxpane small">
          <div class="fx-bar">
            <select class="fx-new" @change="onAddFx">
              <option value="">{{ t('添加效果…') }}</option>
              <option v-for="k in FX_ORDER" :key="k" :value="k">{{ t(fxType(k).label) }}</option>
            </select>
            <span class="muted">{{ t('从上到下就是信号流顺序') }}</span>
            <span class="sp" />
            <button class="btn" :title="t('重新装载后播放才带新效果')" @click="reloadTransport">
              <Icon name="refresh" :size="12" /> {{ t('应用') }}
            </button>
          </div>
          <p v-if="!fxList.length" class="muted">{{ t('这条轨还没有效果。') }}</p>
          <div v-for="(f, i) in fxList" :key="f.id" class="fx-item" :class="{ off: f.enabled === false }">
            <div class="fx-head">
              <label class="ck">
                <input type="checkbox" :checked="f.enabled !== false" @change="toggleFx(f, $event)" />
                <b>{{ t(fxType(f.type).label) || f.type }}</b>
              </label>
              <span class="sp" />
              <button class="ib" :disabled="i === 0" :title="t('上移')"
                      @click="store.moveFx(tr.id, f.id, -1)">↑</button>
              <button class="ib" :disabled="i === fxList.length - 1" :title="t('下移')"
                      @click="store.moveFx(tr.id, f.id, 1)">↓</button>
              <button class="ib del" :title="t('删除')" @click="store.removeFx(tr.id, f.id)">×</button>
            </div>
            <div class="fx-params">
              <label v-for="p in fxParams(f)" :key="p.k">
                <span>{{ t(p.label) }}</span>
                <select v-if="p.kind === 'enum'" :value="f.params[p.k]" @change="setFxParam(f, p, $event)">
                  <option v-for="o in p.options" :key="o" :value="o">{{ o }}</option>
                </select>
                <input v-else type="number" :min="p.min" :max="p.max" :step="p.step"
                       :value="f.params[p.k]" @change="setFxParam(f, p, $event)" />
                <span v-if="p.unit" class="muted">{{ p.unit }}</span>
              </label>
            </div>
          </div>
        </div>

        <!-- ── 自动化子轨 ── -->
        <div v-else class="autopane small">
          <!-- 参数行（M6c）：每行 = 一条参数曲线，可折叠、可 Solo；聚焦行才是工具条的目标 -->
          <div class="auto-rows">
            <div v-for="a in autoTargets" :key="a" class="auto-row" :class="{ on: a === curAbbr, solo: soloAbbr === a }">
              <div class="auto-row-head" :title="t(curTgt(a).label)">
                <button class="ib" :title="rowExpanded(a) ? t('折叠这一行') : t('展开这一行')"
                        @click.stop="toggleRow(a)"><Icon name="chevron" :size="11"
                        :style="{ transform: rowExpanded(a) ? 'none' : 'rotate(-90deg)' }" /></button>
                <button type="button" class="auto-select" :aria-pressed="a===curAbbr" @click="curAbbr=a">
                  <b>{{ a }}</b>
                  <span class="muted small">{{ t(curTgt(a).label) }}</span>
                  <span class="muted small">{{ (ghostFor(a, tr).length ? t('本轨 ') : '') }}{{ ((curveOf(tr, a) || {}).points || []).length }}{{ t(' 点') }}</span>
                </button>
                <button class="chip-s" :class="{ on: soloAbbr === a }" :title="t('只看这一条（再点一次取消）')"
                        @click.stop="toggleSolo(a)">S</button>
              </div>
              <div v-if="rowExpanded(a)" class="auto-row-body">
                <CurveCanvas :ref="(el: any) => setRowCanvas(a, el)"
                             :points="((curveOf(tr, a) || {}).points) || []"
                             :min="curTgt(a).min ?? -1200" :max="curTgt(a).max ?? 1200"
                             :beats="curveBeats" :beats-per-bar="beatsPerBar" :tool="curveTool"
                             :unit="curTgt(a).unit || ''" :owner="tr.id + ':' + a" :locked="trackLocked || curveLocked || store.busy"
                             :ghost-points="ghostFor(a)" :ghost-label="a === curAbbr ? ghostLabel : ''"
                             @commit="onAutoCurveCommit($event,a)" />
              </div>
            </div>
          </div>
          <div v-if="curTarget" class="auto-head">
            <b>{{ curAbbr }}</b>
            <span class="muted">{{ t(curTarget.label) }} {{ curTarget.unit || '' }}
              （{{ curTarget.min }} ~ {{ curTarget.max }}）</span>
            <span v-if="curTarget.mode === 'render'" class="tag-m re">{{ t('改了要重渲本轨') }}</span>
            <span v-else class="tag-m pb">{{ t('播放时实时生效') }}</span>
            <span class="sp" />
            <button class="btn" @click="autoAddPoint"><Icon name="plus" :size="12" /> {{ t('加点') }}</button>
            <button class="btn" @click="store.clearCurve(tr.id, curAbbr)"><Icon name="erase" :size="12" /> {{ t('清空') }}</button>
            <button class="btn" :class="{ primary: curveLocked }" :title="t('锁定后画布只读，避免「只是想看看」时误改')"
                    @click="curveLocked = !curveLocked"><Icon :name="curveLocked ? 'lock' : 'unlock'" :size="12" /> {{ curveLocked ? t('已锁定') : t('锁定') }}</button>
            <select v-model="copyToId" class="select-input" style="width:auto;max-width:140px" :title="t('把这条曲线复制到哪条轨')">
              <option value="">{{ t('复制到…') }}</option>
              <option v-for="x in copyTargets" :key="x.id" :value="x.id">{{ x.name || t('未命名轨') }}</option>
            </select>
            <button class="btn" :disabled="!copyToId" @click="copyCurveTo(copyToId)">{{ t('复制') }}</button>
            <button class="btn" :disabled="!copyTargets.length" @click="copyCurveToAll">{{ t('复制到全部轨') }}</button>
            <!-- 叠加参考轨（M6c）：把另一条轨的同名曲线画成灰线，看着别人的调自己的 -->
            <select v-model="refTrackId" class="select-input" style="width:auto;max-width:140px"
                    :title="t('叠加参考轨：把这条轨的同名曲线画成灰线做对照')">
              <option value="">{{ t('参考轨…') }}</option>
              <option v-for="x in copyTargets" :key="x.id" :value="x.id">{{ x.name || t('未命名轨') }}</option>
            </select>
          </div>
          <!-- P2-4：表格用于精确输入，车道用于"凭耳朵拖" —— 两条路都留着 -->
          <p class="muted auto-hint">
            {{ t('下面的车道可以直接拖：空白处按下加点并拖动，Alt+点或右键点删除。表格用于精确输入。') }}
          </p>
          <!-- M6b：这条参数也能直接画了（画笔/直线/橡皮/平滑/量化），落库走 store.setCurve -->
          <div class="curves-head small">
            <span class="curve-tools">
              <span class="curve-tools-label">{{ t('曲线工具') }}</span>
              <button v-for="tl in CURVE_TOOLS" :key="tl[0]" class="chip-btn" :class="{ on: curveTool === tl[0] }"
                      :title="t(CURVE_TOOL_TIP)" @click="curveTool = tl[0]">{{ t(tl[1]) }}</button>
            </span>
            <button class="btn" :disabled="curveLocked || store.busy" @click="curveCanvasAuto?.smooth()">{{ t('平滑') }}</button>
            <button class="btn" :disabled="curveLocked || store.busy" @click="curveCanvasAuto?.quantize(0.25)">{{ t('量化 1/16') }}</button>
            <span class="muted">{{ (curCurve && curCurve.points.length) || 0 }}{{ t(' 个点') }}</span>
          </div>
          <!-- ★ 单张画布已由上面的「参数行」取代（每行一张，可折叠/Solo）——
               工具条通过动态 ref 作用在**聚焦行**的画布上（见 setRowCanvas）。 -->
          <details v-if="curCurve && curCurve.points.length" class="curve-nums">
            <summary class="muted small">{{ t('数值表（精确输入）') }}</summary>
          <div class="auto-grid">
            <div v-for="(p, i) in curCurve.points" :key="i" class="curve-row">
              <span class="ci">{{ i + 1 }}</span>
              <input type="number" step="0.25" :value="p.beat"
                     @change="autoSetPoint(curCurve.points, i, 'beat', $event)" />
              <input type="number" :step="curTarget.step || 1" :value="p.value"
                     @change="autoSetPoint(curCurve.points, i, 'value', $event)" />
              <span class="muted">beat / {{ curTarget.unit || '' }}</span>
              <button class="ib del" :title="t('删除')" @click="autoDelPoint(curCurve.points, i)">×</button>
            </div>
          </div>
          </details>
          <p v-else class="muted">{{ t('还没有点，整条轨用默认值。') }}</p>
        </div>
      </div>

      <!-- MIDI 多轨时选一条 -->
      <div v-if="midiPick" ref="midiPanel" class="pick small" role="group" :aria-label="t('导入 MIDI')">
        <div class="pick-head">
          <b>{{ t('这个 MIDI 有 ') }}{{ midiPick.tracks.length }}{{ t(' 条旋律轨，选一条：') }}</b>
          <label class="mono-chk" :title="t('同一时刻只留最高音（旋律线）；复音轨直接唱会每拍叠好几个音节') ">
            <input type="checkbox" v-model="monoPick" /> {{ t('只取最高音（单音化）') }}
          </label>
          <span class="sp" />
          <button class="btn" @click="midiPick = null">{{ t('取消') }}</button>
        </div>
        <ul class="pick-list" @keydown="focusChoice">
          <li v-for="mt in midiPick.tracks" :key="mt.index">
            <span class="nm">{{ mt.name }}</span>
            <span class="muted">{{ mt.noteCount }} {{ t('音符') }} · {{ mt.minPitch }}–{{ mt.maxPitch }}</span>
            <span v-if="overlapCount(mt)" class="ovl" :title="t('同一时刻有多个音在响（复音轨）')">
              {{ t('复音 ') }}{{ overlapCount(mt) }}
            </span>
            <button class="btn" @click="applyPicked(mt, midiPick?.tpb || 480, midiPick?.bpm || 120)">
              <Icon name="check" :size="12" /> {{ t('用这条') }}
            </button>
          </li>
        </ul>
      </div>

      <!-- 从曲库选 MIDI（P1-12）：曲目已经在 <数据目录>/midi 里，直接读字节，不弹系统对话框 -->
      <div v-if="libDlg" ref="libraryPanel" class="singdlg small" role="group" :aria-label="t('从曲库选 MIDI')">
        <div class="singdlg-head">
          <b>{{ t('从曲库选 MIDI') }}</b>
          <span class="muted">{{ t('曲库里的曲目（数据目录 midi/）') }}</span>
          <span class="sp" />
          <button class="btn" @click="libDlg = null">{{ t('取消') }}</button>
        </div>
        <div class="singdlg-row">
          <input class="singdlg-q" v-model="libDlg.q" :aria-label="t('搜索曲名')" :placeholder="t('搜索曲名')" />
          <span class="muted">{{ libSongs.length }}</span>
        </div>
        <ul class="lib-list" @keydown="focusChoice">
          <li v-for="s in libSongs" :key="s.id">
            <button class="lib-item" :disabled="busyImport" @click="importFromLibrary(s)">
              <span class="nm">{{ s.name }}</span>
              <span class="muted small">
                {{ s.meta && s.meta.tracks ? s.meta.tracks + t(' 轨 · ') : '' }}{{ s.meta && s.meta.dur ? Math.round(s.meta.dur) + 's' : '' }}
              </span>
            </button>
          </li>
        </ul>
      </div>

      <!-- 批量填词（P1-7/8）：中文逐字分词 + 填充模式 + 预览 + 转拼音 + 读歌词文件 -->
      <div v-if="lyricDlg" ref="lyricsPanel" class="singdlg small" role="group" :aria-label="t('批量填词')">
        <div class="singdlg-head">
          <b>{{ t('批量填词') }}</b>
          <span class="muted">{{ t('作用于选中的 ') }}{{ selNotes.length }}{{ t(' 个音符') }}</span>
          <span class="sp" />
          <button class="btn" @click="lyricDlg = null">{{ t('取消') }}</button>
        </div>
        <textarea class="singdlg-ta" v-model="lyricDlg.text" :aria-label="t('批量填词')"
                  :placeholder="t('把歌词粘进来：中文会自动逐字切分，也可以写成空格分隔的音节。')"></textarea>
        <div class="singdlg-row">
          <label>{{ t('分词') }}
            <select v-model="lyricDlg.mode">
              <option value="auto">{{ t('自动（中文逐字）') }}</option>
              <option value="char">{{ t('逐字') }}</option>
              <option value="space">{{ t('按空白') }}</option>
              <option value="line">{{ t('按行') }}</option>
            </select>
          </label>
          <label v-if="lyricDlg.align === 'seq'">{{ t('填充') }}
            <select v-model="lyricDlg.fill">
              <option value="seq">{{ t('顺序（不够时沿用最后一个）') }}</option>
              <option value="loop">{{ t('循环（从头重复）') }}</option>
              <option value="trim">{{ t('只填到用完（其余留空）') }}</option>
            </select>
          </label>
          <!-- ★ 对齐方式：字数与音符数不一致时（实测 441 字 / 275 音符），顺序填一定会错位 -->
          <label :title="t('顺序=一个字一个音符；按比例/按乐句会把字铺满全曲（字多时跳过一些字）；切开长音符=把长音切开，一个字都不丢')">{{ t('对齐') }}
            <select v-model="lyricDlg.align">
              <option value="seq">{{ t('顺序') }}</option>
              <option value="spread">{{ t('整首按比例') }}</option>
              <option value="phrases">{{ t('按乐句') }}</option>
              <option value="split">{{ t('切开长音符（一字不丢）') }}</option>
            </select>
          </label>
          <label v-if="lyricDlg.align === 'phrases' || lyricDlg.align === 'split'" :title="t('两个音符之间空多久算换句')">
            {{ t('换句休止') }}
            <input type="number" min="0.125" step="0.25" style="width:64px" v-model.number="lyricDlg.gap" /> {{ t('拍') }}
          </label>
          <button class="btn sm" :disabled="pinyinBusy" @click="toPinyin">
            <Icon name="convert" :size="12" /> {{ pinyinBusy ? t('转换中…') : t('汉字→拼音') }}
          </button>
          <button class="btn sm" :disabled="busyImport || projectBusy || store.busy" @click="importLyricsFile"><Icon name="import" :size="12" /> {{ t('读歌词文件') }}</button>
        </div>
        <div class="singdlg-prev">
          <span class="muted">{{ t('识别到 ') }}{{ lyricTokens.length }}{{ t(' 个词 → ') }}{{ selNotes.length }}{{ t(' 个音符') }}</span>
          <span v-if="lyricDlg.align === 'seq' && Math.abs(lyricTokens.length - selNotes.length) > Math.max(4, selNotes.length * 0.25)"
                class="mismatch">
            {{ t('字数与音符数差得多：顺序填会从中间开始错位；想一个字都不丢就选「切开长音符」。') }}
          </span>
          <span class="chips">
            <i v-for="(w, i) in lyricTokens.slice(0, 24)" :key="i">{{ w }}</i>
            <em v-if="lyricTokens.length > 24">…</em>
          </span>
        </div>
        <!-- 多音字候选：不/了/着/得… 自动转换必然有一半是错的，给个一键换 -->
        <div v-if="heteroList.length" class="singdlg-py">
          <span class="muted">{{ t('多音字：') }}</span>
          <span v-for="h in heteroList" :key="h.index" class="py-item">
            <b>{{ h.ch }}</b>
            <button v-for="o in h.options" :key="o" class="chip-btn"
                    :class="{ on: o === h.current }" @click="pickPinyin(h.index, o)">{{ o }}</button>
          </span>
          <span v-if="heteroList.length >= 16" class="muted small">{{ t('（只列出前 16 个）') }}</span>
        </div>
        <div class="singdlg-foot">
          <span class="sp" />
          <button class="btn primary" :disabled="lockedSelection || store.busy || busyImport" @click="applyLyricDialog"><Icon name="check" :size="12" /> {{ t('填入') }}</button>
        </div>
      </div>

      <!-- 多轨叠置条：一眼看清有哪几条声部、各自什么颜色、现在在编辑哪条 -->
      <!-- ★ 以前没有这一条：卷帘只画当前轨，用户在第二条轨上工作时看不到第一条，
           和声/对词只能靠记。点色块＝切轨，点眼睛＝临时藏起来，点圆点＝换色。 -->
      <div v-if="tr && !isAudio && voiceTracks.length" v-show="!focusRoll || rollPanel === 'layers'" class="roll-strip">
        <select v-if="autoTargets.length" class="lane-choice" :value="propsTab === 'auto' ? curAbbr : ''" :aria-label="t('参数曲线')" @change="curAbbr = sval($event) || 'PIT'; propsTab = sval($event) ? 'auto' : 'params'">
          <option value="">{{ t('参数曲线') }}</option>
          <option v-for="a in autoTargets" :key="a" :value="a">{{ t(curTgt(a).label) }} · {{ a }}</option>
        </select>
        <button class="chip-btn" :class="{ on: rollOverlay }" :title="t('把其它声部的音符画成半透明幽灵，方便对拍对词')"
                @click="rollOverlay = !rollOverlay"><Icon name="layers" :size="12" />{{ t('多轨叠置') }}</button>
        <button v-if="rollOverlay" class="chip-btn" :class="{ on: rollGhostLabels }" :title="t('幽灵音符上也显示歌词，便于对齐字位')"
                @click="rollGhostLabels = !rollGhostLabels"><Icon name="edit" :size="12" />{{ t('显示歌词') }}</button>
        <span class="rs-sep" />
        <div v-for="tk in voiceTracks" :key="tk.id" class="rs-track" role="group"
             :aria-label="tk.name || tk.singerName || t('未命名轨')" :class="{ on:tk.id===store.activeTrackId, off:store.rollHidden.includes(tk.id) }">
          <button type="button" class="rs-color" :title="t('轨道颜色')" :aria-label="t('轨道颜色')" @click="store.cycleTrackColor(tk.id)">
            <i class="rs-dot" :style="{ background: colorOf(tk) }" />
          </button>
          <button type="button" class="rs-choose" :aria-pressed="tk.id===store.activeTrackId" @click="store.selectTrack(tk.id)">
            <span class="rs-name">{{ tk.name || tk.singerName || t('未命名轨') }}</span>
            <span class="rs-cnt">{{ (tk.notes || []).length }}</span>
            <span :title="t('渲染结果')" v-if="store.renderByTrack[tk.id]">●</span>
          </button>
          <button type="button" class="rs-ib" :aria-pressed="!!tk.muted" :aria-label="t('静音')" :title="t('静音')" @click="toggleMute(tk)">M</button>
          <button type="button" class="rs-ib" :aria-pressed="!!store._soloMuted.length && !tk.muted" :aria-label="t('独奏')" :title="t('独奏')" @click="store.toggleSolo(tk.id); reloadCurrentMix()">S</button>
          <button type="button" class="rs-ib" :aria-pressed="!store.rollHidden.includes(tk.id)" :aria-label="t('在卷帘里显示/隐藏')" :title="t('在卷帘里显示/隐藏')" @click="store.toggleRollHidden(tk.id)">
            <Icon :name="store.rollHidden.includes(tk.id) ? 'eye-off' : 'eye'" :size="12" />
          </button>
        </div>
        <!-- 这是一**个状态开关**（详情面板开/关），不是两个不同的命令：
             以前同一位置随状态改文案（显示详情 ↔ 放大音符区），看上去像两个动作、也没有开合指示。
             现在标签固定 + 箭头随状态翻转 + aria-pressed，悬停说清"点下去会发生什么"。 -->
        <button class="chip-btn" :class="{ on: detailOpen }" :aria-pressed="detailOpen ? 'true' : 'false'"
                data-guide="sing-detail-toggle"
                :title="detailOpen ? t('收起下方的歌词 / 音素 / 曲线面板，把高度全给音符区') : t('展开下方的歌词 / 音素 / 曲线面板（选中音符才有内容）')"
                @click="detailOpen = !detailOpen">
          <Icon name="chevron" :size="12" :style="{ transform: detailOpen ? 'rotate(180deg)' : '' }" />
          {{ t('详情面板') }}</button>
        <span class="rs-hint muted small" :title="t('点别的轨的音符即可切过去编辑')" v-if="rollOverlay && voiceTracks.length > 1">ⓘ</span>
        <span class="rs-sep" />
        <!-- 和声组（M8a）：成组 / 改名 / 加成员 / 切到组 -->
        <button class="chip-btn" :title="t('色盲友好配色：整体换成 Okabe–Ito 八色，红绿色盲下也能分辨轨道')"
                @click="toggleColorblind" :class="{ on: cbOn }"><Icon name="eye" :size="12" />{{ t('配色') }}</button>
        <button class="chip-btn" :title="t('把当前声部轨建成一个和声组')" @click="makeGroup"><Icon name="plus" :size="12" />{{ t('成组') }}</button>
        <span v-for="g in groups" :key="g.id" class="rs-group" role="group" :aria-label="g.name">
          <input class="rs-group-name" :aria-label="t('重命名')" :value="g.name" @change="renameGroup(g, $event)" />
          <span class="rs-group-n">{{ g.trackIds.length }}</span>
          <input class="rs-group-gain" type="number" step="1" min="-24" max="24" :value="g.gainDb || 0"
                 :title="t('组内统一音量（dB）：改一次，所有成员轨一起改')" @click.stop @change="groupGain(g, $event)" />
          <button type="button" class="rs-ib" :aria-pressed="!!g.muted" :class="{ on: g.muted }" :title="t('静音/取消静音本组全部成员（批量写回成员轨）')" :aria-label="t('静音/取消静音本组全部成员（批量写回成员轨）')" @click.stop="groupMute(g)">M</button>
          <button type="button" class="rs-ib" :aria-pressed="!!g.solo" :class="{ on: g.solo }" :title="t('只听本组：其余轨道全部静音')" :aria-label="t('只听本组：其余轨道全部静音')" @click.stop="groupSolo(g)">S</button>
          <button type="button" class="rs-ib" :title="t('组内统一编辑：整组降半音（一次撤销点）')" :aria-label="t('组内统一编辑：整组降半音（一次撤销点）')" @click.stop="groupTranspose(g, -1)">♭</button>
          <button type="button" class="rs-ib" :title="t('组内统一编辑：整组升半音（一次撤销点）')" :aria-label="t('组内统一编辑：整组升半音（一次撤销点）')" @click.stop="groupTranspose(g, 1)">♯</button>
          <button type="button" class="rs-ib" :title="t('组内统一编辑：整组量化到 1/16 网格（一次撤销点）')" :aria-label="t('组内统一编辑：整组量化到 1/16 网格（一次撤销点）')" @click.stop="groupQuantize(g)">量</button>
          <button type="button" class="rs-ib" :title="t('把当前轨加进这个组')" :aria-label="t('把当前轨加进这个组')" @click.stop="addCurrentToGroup(g)">+</button>
          <button type="button" class="rs-ib" :title="t('切到这个组')" :aria-label="t('切到这个组')" @click.stop="useGroup(g)">→</button>
          <button type="button" class="rs-ib" :title="t('解散这个组（不动成员轨）')" :aria-label="t('解散这个组（不动成员轨）')" @click.stop="dropGroup(g)">✕</button>
        </span>
      </div>

      <!-- 共用钢琴卷帘 -->
      <!-- ★ 卷帘放在吃满剩余高度的盒子里（fill）：原来固定 320px，大屏上只占一小块。
           拖动下面的分隔条可手动定高，双击恢复「自动铺满」。 -->
      <div v-if="tr && !isAudio" class="roll-box" :lang="getLang()" data-guide="sing-roll" :style="rollBoxStyle">
      <PianoRoll
        ref="prRef"
        class="edt-roll"
        fill vocal :beat-width="58" :left="52" :top="23"
        :height="rollH || 320"
        :notes="tr.notes"
        :selected-id="store.selectedId"
        :selected-ids="store.selectedIds"
        :bpm="store.bpm"
        :api="rollApi()"
        :can-edit="!store.busy && !trackLocked"
        :playhead-beat="playheadBeat"
        :beats-per-bar="beatsPerBar"
        :scale="scale"
        :sel-phoneme="selPh"
        :phoneme-timing="phTiming"
        :automation="autoLane"
        :tracks="rollTracks"
        :active-track-id="store.activeTrackId"
        :overlay="rollOverlay"
        :ghost-labels="rollGhostLabels"
        @edit-lyric="onEditNoteFromRoll"
        @set-automation="onAutoLane"
        @set-scale="onRollScale"
        @set-scale-root="onRollScaleRoot"
        @edit-phoneme="onPickPhoneme"
        @pick-note="onPickGhostNote"
      >
        <template v-if="focusRoll" #leading>
          <div class="v-tools">
            <select v-if="workMode?.active.value" class="jump-workspace" data-guide="voice-switch" :aria-label="t('工作台')" value="singer" @change="goWorkspace">
              <option v-for="item in WORKSPACE_TABS" :key="item.id" :value="item.id" :selected="item.id === 'singer'">{{ t(item.label) }}</option>
              <option value="leave">{{ t('退出工作模式') }}</option>
            </select>
            <button ref="toolsTrigger" data-guide="sing-tools" :class="{on:toolsOpen}" :aria-expanded="toolsOpen" @click="switchRollTools">
              <Icon name="sliders" :size="14"/>{{ t('工具') }}<Icon name="chevron" :size="11"/>
            </button>
            <button v-if="rollPanel" class="on" data-guide="roll-close" :title="t('关闭') + ' · Esc'" @click="setRollPanel()">× {{ t('收起') }}</button>
            <button data-guide="roll-track-list" :class="{ on:sidebar === 'voices' }" :aria-pressed="sidebar === 'voices'" @click="toggleSidebar('voices')" :title="t('轨道')" :aria-label="t('轨道')">
              <Icon name="layers" :size="15"/>
            </button>
            <button v-if="trackLocked" type="button" data-guide="roll-unlock" :disabled="trackOrderLocked" @click="toggleTrackLock(tr)" :title="t('轨道已锁定，请先解锁')"><Icon name="lock" :size="14"/>{{ t('解锁轨道') }}</button>
            <button v-else class="voice-picker" data-guide="roll-choose" :aria-expanded="paletteOpen" @click="setRollPanel('singer')" :title="singerTitle || t('选择歌手')">
              <Icon name="mic" :size="14"/><span class="voice-title">{{ shortBankName(singerTitle) || t('选择歌手') }}</span>
            </button>
            <button v-if="bridge?.dsStudio" type="button" data-guide="roll-maker" @click="openVoiceMaker"><Icon name="spark" :size="14"/>{{ t('声库制作') }}</button>
            <button ref="midiButton" data-guide="roll-midi" :disabled="projectBusy || busyImport" :aria-label="t('导入 MIDI')" :title="t('导入 MIDI')" @click="importMidi">
              <Icon name="import" :size="15"/><span v-if="!tr.notes.length">MIDI</span>
            </button>
            <button :title="t('保存工程')" :aria-label="t('保存工程')" :class="{ unsaved:dirty }" :disabled="vocalEditor.busy || store.busy" @click="saveProject(false)"><Icon name="save" :size="14"/></button>
            <button :title="t('撤销 Ctrl+Z')" :aria-label="t('撤销')" :disabled="!store.canUndo" @click="store.undo()"><Icon name="undo" :size="14"/></button>
            <button :title="t('重做 Ctrl+Shift+Z')" :aria-label="t('重做')" :disabled="!store.canRedo" @click="store.redo()"><Icon name="redo" :size="14"/></button>
            <span class="voice-rule"></span>
            <button class="listen" :disabled="tpending" :title="t('播放 / 暂停')" :aria-label="t('播放 / 暂停')" @click="tplay"><Icon :name="tplaying ? 'pause' : 'play'" :size="14"/></button>
            <button :title="t('停止（回到 0）')" :aria-label="t('停止')" @click="tstop"><Icon name="stop" :size="13"/></button>
            <button v-if="tr.singer && !tr.notes.length" :disabled="trackLocked || store.busy || projectBusy || busyImport" data-guide="sing-check-note" @click="startNote">{{ t('添加单音并试唱') }}</button>
            <button v-else :disabled="trackLocked || store.busy || projectBusy || !tr.notes.length" @click="openLyricDialog()">{{ t('批量填词') }}</button>
            <button data-guide="roll-inspector" :class="{ on:sidebar === 'details' }" :aria-pressed="sidebar === 'details'" @click="toggleSidebar('details')">{{ t('音符属性') }}</button>
            <button data-guide="roll-curves" :class="{ on:detailOpen }" :aria-pressed="detailOpen" @click="toggleRollDetails">{{ t('参数曲线') }}</button>
            <button :disabled="store.busy || projectBusy || tpending || !tr.singer || !tr.notes.length" data-guide="focus-audition" @click="auditionPhrase">{{ t('试听本句') }}</button>
            <button data-guide="roll-output" class="roll-output" :aria-pressed="rollPanel === 'render'" @click="setRollPanel('render')">
              <Icon name="zap" :size="13"/>{{ t('渲染') }}
            </button>
          </div>
        </template>
      </PianoRoll>
      </div>
      <div v-if="detailOpen && tr && !isAudio" ref="rollHandle" class="roll-resizer" tabindex="0" role="separator" aria-orientation="horizontal"
           :aria-label="t('拖动调整音符区高度；双击恢复自动铺满')" :title="t('拖动调整音符区高度；双击恢复自动铺满')"
           :aria-valuemin="160" :aria-valuemax="rollMax" :aria-valuenow="rollManualH||rollActual"
           @focus="rollMetrics($event.currentTarget as HTMLElement)" @keydown="resizeRollKey"
           @pointerdown="rollGrip.down" @dblclick="resetRollHeight">
        <span class="rr-grip"></span>
      </div>

      <!-- 选中音符的详细编辑（两边共用一套，引擎特有项按轨道显示） -->
      <!-- 多选批量工具（P2-1）：选中 2 个以上音符才出现，平时不占地方 -->
      <div v-if="detailOpen && !isAudio && !lockedSelection && selNotes.length > 1" class="bulk small">
        <b>{{ t('已选 ') }}{{ selNotes.length }}{{ t(' 个音符') }}</b>
        <button class="btn sm" @click="openLyricDialog()"><Icon name="edit" :size="12" /> {{ t('批量填词') }}</button>
        <button class="btn sm" :disabled="busyImport || projectBusy || store.busy" @click="importLyricsFile" :title="t('读入 .txt / .lrc：txt 走分词填入，lrc 按时间轴自动对轴')">
          <Icon name="import" :size="12" /> {{ t('导入歌词') }}
        </button>
        <button class="btn sm" @click="rampVelocity(1)" title="-14 → 0 dB">
          <Icon name="cresc" :size="12" /> {{ t('渐强') }}
        </button>
        <button class="btn sm" @click="rampVelocity(-1)" title="0 → -14 dB">
          <Icon name="dim" :size="12" /> {{ t('渐弱') }}
        </button>
        <span class="muted">{{ t('复制 / 切分 / 合并：卷帘里右键，或 Ctrl+C / Ctrl+E / Ctrl+M') }}</span>
      </div>

      <!-- 详情收起时的单行摘要：不展开面板也能看到选中音符的关键字段 -->
      <div v-if="!focusRoll && !detailOpen && sel && !isAudio && !trackLocked" class="det-mini small">
        <b>{{ t('已选音符') }}</b>
        <span>{{ t('歌词') }}「{{ sel.lyric || t('（空）') }}」</span>
        <span>{{ t('音高') }} {{ sel.pitch }}</span>
        <span>{{ t('起点') }} {{ Number(sel.startBeat).toFixed(2) }}</span>
        <span>{{ t('时长') }} {{ Number(sel.durBeat).toFixed(2) }}</span>
        <span class="sp" />
        <button class="btn sm" @click="sidebar = 'details'"><Icon name="edit" :size="12" /> {{ t('显示详情') }}</button>
      </div>

      <!-- 音素级编辑（P2-2）：条带上点一个音素，或点下面的音素芯片 -->
      <div v-if="detailOpen && !isAudio && phNote && phItems.length" class="ph-panel">
        <div class="ph-head small">
          <b>{{ t('音素时间') }}</b>
          <span class="muted">{{ phNote.lyric || '—' }} · {{ phCur?.engineIndex != null ? t('引擎边界') : t('按歌词估算') }}</span>
          <div class="choice-row" role="group" :aria-label="t('选择音素')">
            <button v-for="(it, i) in phItems" :key="i" class="chip-btn" :aria-pressed="i === phIndex"
                  :class="{ on: i === phIndex }" :title="it.text"
                  @click="pickPhonemeIndex(i)">{{ it.text }}</button>
          </div>
          <span class="sp" />
        </div>
        <div class="ph-wave-wrap" :class="{ noWave: !waveBuf }">
          <p v-if="!waveBuf" class="ph-wave-hint muted small" role="status">{{ waveMsg }}</p>
          <canvas v-show="waveBuf" ref="waveCv" class="ph-wave" :style="{ height: (phSpecOn ? 58 : 46) + 'px' }"></canvas>
          <div class="ph-wave-btns">
            <button class="btn sm" :disabled="!renderedBytes()" :title="t('播放这个音符对应的那一段渲染结果')" @click="audition('note')"><Icon name="play" :size="12" /> {{ t('试听音符') }}</button>
            <button class="btn sm" :disabled="phIndex < 0 || !renderedBytes()" :title="t('只播放当前音素那一段（秒级）')" @click="audition('phoneme')"><Icon name="play" :size="12" /> {{ t('试听音素') }}</button>
            <label v-if="waveBuf" class="ph-spec small" :title="t('频域底图：辅音与元音的差别在时域里看不出来，频域一眼能分')">
              <input type="checkbox" v-model="phSpecOn" /> {{ t('声谱图') }}
            </label>
          </div>
        </div>
        <div class="ph-times small">
          <button type="button" v-for="(it, i) in phItems" :key="'pt' + i" class="ph-time" :aria-pressed="i === phIndex" :class="{ on: i === phIndex }"
               :title="t('选择音素')" @click="pickPhonemeIndex(i)">
            <span class="pt-i">{{ i + 1 }}</span>
            <b>{{ it.text }}</b>
            <span class="pt-range">{{ fmtBeat(it.t0) }} → {{ fmtBeat(it.t1) }}</span>
            <em>{{ phMs(it) }} ms</em>
            <span class="pt-tag" :class="it.cons ? 'c' : 'v'">{{ it.engineIndex != null ? t('引擎') : it.cons ? t('辅音') : t('元音') }}</span>
          </button>
          </div>
      </div>

      <!-- 音高曲线（两边共用）：默认收起，把纵向空间还给卷帘 -->
      <div v-if="detailOpen && !isAudio" :inert="trackLocked" :aria-disabled="trackLocked" class="curves" :class="{ folded: !curveOpen }">
        <div class="curves-head small">
          <button class="curves-toggle" data-guide="sing-curve-toggle" :class="{ on: curveOpen }"
                  :title="t('展开/收起音高曲线面板（收起时纵向空间全部给钢琴卷帘）')"
                  @click="curveOpen = !curveOpen">
            <Icon name="chevron" :size="12" :style="{ transform: curveOpen ? '' : 'rotate(-90deg)' }" />
            <b>{{ t('音高曲线') }}</b>
            <span class="muted">{{ curveCents }}{{ t(' 个点') }}</span>
            <!-- 作用域是**关键信息**，以前排成普通灰字被弱化；现在是一个徽章 -->
            <span class="scope-chip">{{ t('作用于整条轨') }}</span>
            <span class="info-dot" :title="t('音分（cent）是音高的百分之一半音：100 音分 = 1 个半音，1200 音分 = 1 个八度。这条曲线作用于整条轨（不区分音符），范围 ±1200 音分。')">ⓘ</span>
          </button>
          <template v-if="curveOpen">
          <span class="curve-tools">
            <span class="curve-tools-label">{{ t('曲线工具') }}</span>
            <button v-for="tl in CURVE_TOOLS" :key="tl[0]" class="chip-btn" :class="{ on: curveTool === tl[0] }"
                    :title="t(CURVE_TOOL_TIP)" @click="curveTool = tl[0]">{{ t(tl[1]) }}</button>
          </span>
          <button class="btn" :title="t('对曲线做一次三点平滑')" @click="curveCanvas?.smooth()">{{ t('平滑') }}</button>
          <button class="btn" :title="t('把曲线点吸附到 1/16 拍')" @click="curveCanvas?.quantize(0.25)">{{ t('量化 1/16') }}</button>
          <button class="btn" @click="curveAdd"><Icon name="plus" :size="12" /> {{ t('加点') }}</button>
          <button class="btn" @click="curveClear"><Icon name="erase" :size="12" /> {{ t('清空') }}</button>
          <select v-model="refTrackId" class="select-input" style="width:auto;max-width:140px"
                  :title="t('叠加参考轨：把这条轨的同名曲线画成灰线做对照')">
            <option value="">{{ t('参考轨…') }}</option>
            <option v-for="x in copyTargets" :key="x.id" :value="x.id">{{ x.name || t('未命名轨') }}</option>
          </select>
          </template>
        </div>
        <template v-if="curveOpen">
        <CurveCanvas ref="curveCanvas" :points="(tr && tr.pitchCurve) || []" :min="-1200" :max="1200"
                     :beats="curveBeats" :beats-per-bar="beatsPerBar" :tool="curveTool" unit="cent"
                     :ghost-points="ghostPitch" :ghost-label="ghostLabel" :owner="tr?.id" :locked="curveLocked || store.busy"
                     @commit="onCurveCommit" />
        <details v-if="tr && tr.pitchCurve.length" class="curve-nums">
          <summary class="muted small">{{ t('数值表（精确输入）') }}</summary>
        <div class="curves-grid small">
          <div v-for="(p, i) in tr.pitchCurve" :key="i" class="curve-row">
            <span class="ci">{{ i + 1 }}</span>
            <input :value="p.beat" step="0.25" :data-f="'beat'" @change="curveSet(i, $event)" />
            <input :value="p.cents" step="5" :data-f="'cents'" @change="curveSet(i, $event)" />
            <span class="muted">beat / cent</span>
          </div>
        </div>
        </details>
        </template>
      </div>
    </section>
      <aside v-if="tr && !isAudio && sidebar === 'details'" class="voice-inspector">
      <div class="inspector-head">
        <Icon name="edit" :size="14"/><b>{{ t('音符属性') }}</b>
        <button class="ib" :title="t('关闭')" @click="sidebar = ''">×</button>
      </div>
      <button v-if="trackLocked" class="btn sm" type="button" @click="toggleTrackLock(tr)" :disabled="trackOrderLocked"><Icon name="lock" :size="13"/>{{t('解锁轨道')}}</button>
        <div class="inspector-voice" :inert="trackLocked" :aria-disabled="trackLocked">
        <b :title="singerTitle">{{ shortBankName(singerTitle) || t('未选歌手') }}</b>
        <small>{{ ENGINES.find(e => e.id === tr.engine)?.label }} · {{ langLabel(tr.language) }}</small>
        <button type="button" class="btn sm" @click="openLyricDialog()">{{ t('批量填词') }}</button>
        <button type="button" class="btn sm" :disabled="busyImport || projectBusy || store.busy" @click="importLyricsFile">{{ t('导入歌词') }}</button>
      </div>
      <div v-if="!sel" class="pick-note">
        <button v-if="tr.notes.length" type="button" class="btn sm" @click="store.select(tr.notes[0].id);focusPhrase(tr.notes[0].startBeat,tr.notes[0].pitch,projectClock(tr.notes[0].startBeat)*1000)">{{ t('选中首音') }}</button>
        <span v-else>{{ t('请先添加音符') }}</span>
      </div>
      <div v-if="sel && !isAudio" :inert="trackLocked" :aria-disabled="trackLocked" class="det">
        <label class="ly">
          <span>{{ t('歌词') }}</span>
          <span class="ly-wrap" @focusout="leaveLyric">
            <input :value="sel.lyric" @input="onLyric(sel, $event)" />
            <span v-if="cands.length && candFor === sel.id" class="cands">
              <button v-for="c in cands" :key="c.kind + c.text" class="cand"
                      :class="'k-' + c.kind" :title="c.note" @click="pickCand(sel.id, c.text)">
                {{ c.text }}
              </button>
            </span>
          </span>
        </label>
        <div class="singing-marks" v-if="isDs">
          <button class="btn sm" data-guide="ou-extend" :disabled="!canContinue" @click="setSingingMark('+')">+ · {{ t('同字延音') }}</button>
          <button class="btn sm" data-guide="ou-breath" @click="setSingingMark('AP')">AP · {{ t('换气') }}</button>
          <button class="btn sm" data-guide="ou-silence" @click="setSingingMark('SP')">SP · {{ t('休止') }}</button>
        </div>

        <div class="det-sec">{{ t('音高与时值') }}</div>
        <label><span>{{ t('起点') }}</span><input type="number" step="0.125" min="0" :value="sel.startBeat"
          @change="store.updateNote(sel.id, { startBeat: nval($event, 0) })" /></label>
        <label><span>{{ t('时长') }}</span><input type="number" step="0.125" min="0.125" :value="sel.durBeat"
          @change="store.updateNote(sel.id, { durBeat: Math.max(0.125, nval($event, 1)) })" /></label>
        <label><span>{{ t('音高') }}</span><input type="number" min="0" max="127" :value="sel.pitch"
          @change="store.updateNote(sel.id, { pitch: Math.max(0, Math.min(127, nval($event, 60))) })" /></label>
        <!-- 颤音（M6b，计划书 §4.2）：布尔开关 + 三条参数升级成「能看见包络」的一块 -->
        <div class="vib-block">
          <div class="vib-head">
            <label class="ck" :title="t('颤音 = 音高按周期微微起伏（人声自然的波动）：深度 = 幅度，速率 = 每秒几次，淡入 = 从平直渐入')">
              <input type="checkbox" :checked="sel.vibrato"
              @change="store.updateNote(sel.id, { vibrato: $event.target.checked })" /><span>{{ t('颤音') }}</span></label>
          </div>
          <label class="vib-row"><span>{{ t('深度') }}</span>
            <NumSlider :default-value="35" :aria-label="t('深度')" :model-value="vibVal('vibDepth')" @update:model-value="v => { store.updateNote(sel.id, { vibDepth: v }) }" :min="0" :max="100" :step="1" :disabled="!sel.vibrato" :input-width="68" no-input />
            <em>{{ vibVal('vibDepth') }}</em></label>
          <label class="vib-row"><span>{{ t('速率') }}</span>
            <NumSlider :default-value="5.5" :aria-label="t('速率')" :model-value="vibVal('vibFreq')" @update:model-value="v => { store.updateNote(sel.id, { vibFreq: v }) }" :min="0" :max="12" :step="0.1" :disabled="!sel.vibrato" :input-width="68" no-input />
            <em>{{ Number(vibVal('vibFreq')).toFixed(1) }} Hz</em></label>
          <label class="vib-row"><span>{{ t('淡入') }}</span>
            <NumSlider :default-value="0" :aria-label="t('淡入')" :model-value="vibVal('vibFade')" @update:model-value="v => { store.updateNote(sel.id, { vibFade: v, vibIn: undefined, vibOut: undefined }) }" :min="0" :max="0.9" :step="0.05" :disabled="!sel.vibrato" :input-width="68" no-input />
            <em>{{ Math.round(Number(vibVal('vibFade')) * 100) }}%</em></label>
          <canvas ref="vibCv" class="vib-cv" height="46"></canvas>
        </div>
        <label v-if="isDs"><span>{{ t('音分偏移') }}</span><input type="number" min="-100" max="100" :value="sel.pitchOffset || 0"
          @change="store.updateNote(sel.id, { pitchOffset: nval($event, 0) })" /></label>
      </div>


    </aside>
    </div>

    <!-- ==================== 声库（原独立页并入同一入口） ====================
         页签切换加一次淡入上浮（全局 .view-* 那套）：原来声库面板是整块硬切进来的。 -->
    <Transition name="view" mode="out-in">
      <VoicebankPanel v-if="tab === 'banks'" class="sing-banks" key="banks" />
    </Transition>

    <!-- 自动化 clip 右键菜单（FLAD-04 Playlist） -->
    <div v-if="clipMenu" class="clip-ctx-mask" @click.self="closeClipMenu" @contextmenu.prevent="closeClipMenu">
      <Transition name="mnu">
      <div class="clip-ctx" :style="{ left: clipMenu.x + 'px', top: clipMenu.y + 'px' }">
        <button @click="duplicateClip"><Icon name="copy" :size="13" />{{ t('复制自动化') }}</button>
        <button @click="toggleClipLoop"><Icon name="loop" :size="13" />{{ t('循环') }}</button>
        <button class="danger" @click="deleteClip"><Icon name="trash" :size="13" />{{ t('删除自动化') }}</button>
      </div>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
/* ★ 实心底：壁纸开启时 .app-main 是透明的，这里必须自己铺不透明底 —— 否则乐谱/卷帘/
   声库这些密集文字会直接压在动态壁纸上（改版前「声库页透明、读不清」的根因）。 */
.sing-page { height: 100%; display: flex; flex-direction: column; min-height: 0;
             background: var(--canvas); }
.sing-nav { display: flex; align-items: center; gap: var(--sp-2); padding: 8px 14px; flex: none;
            border-bottom: 1px solid var(--border); background: var(--canvas); }
.sing-nav .sp { display: none; }
.sn-tab { display: inline-flex; align-items: center; gap: var(--sp-2); padding: 6px 13px; cursor: pointer;
          border: 1px solid var(--border); border-radius: var(--r-pill); background: var(--surface);
          color: var(--steel); font-size: var(--fs-md); }
.sn-tab i { font-style: normal; font-size: var(--fs-xs); opacity: .75; }
.sn-tab:hover { border-color: var(--brand); color: var(--ink); }
.sn-tab.on { border-color: var(--accent); background: var(--brand-soft); color: var(--ink); font-weight: 600; }
/* 空态：**一条横向提示条**（此前是竖向大卡片：大图标 + 标题 + 三行有序列表 + 两行按钮，
   在 1600×900 下占了近半屏，密度低又抢视线）。现在压成一行提示 + 一行动作。 */
.sing-empty { display: flex; align-items: center; gap: var(--sp-4); flex-wrap: wrap;
              margin: 10px 14px 0; padding: 9px 14px; border: 1px solid var(--border);
              border-radius: var(--r-md); background: var(--surface); }
.se-main { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; flex: 1 1 340px; }
.se-main > b { font-size: var(--fs-md); white-space: nowrap; }
.se-main > .small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.edt-msg.hint { color: var(--stone); }
/* 多选批量工具行（P2-1）与歌词告警（P2-5） */
/* 音素级编辑面板（P2-2） */
.auto-hint { margin: 6px 0 0; line-height: 1.7; }
.ph-panel { flex: none; margin: 8px 12px 0; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--r-md);
  /* 面板高度封顶：它们是「按需看」的，不该把音符区挤没（超出自己滚） */
  max-height: 200px; overflow: auto; container-type: inline-size;
  background: var(--surface); }
.ph-head { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.ph-head .sp { flex: 1; }
.ph-head .chip-btn.has::after { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); }
.ph-head .chip-btn { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.ph-head .muted { overflow-wrap: anywhere; }
.ph-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: var(--sp-2) var(--sp-3); margin-top: 8px; }
.ph-grid label { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
.ph-grid label span { color: var(--slate); font-size: var(--fs-sm); }
.ph-grid input { width: 74px; height: 24px; border: 1px solid var(--hairline); border-radius: var(--r-sm);
  background: var(--surface-soft); color: var(--ink); font-size: var(--fs-sm); text-align: right; }
.ph-note { margin: 8px 0 0; line-height: 1.7; }
/* 工程条上的小控件（P2-3） */
.proj-field { display: inline-flex; align-items: center; gap: var(--sp-1); font-size: var(--fs-sm); color: var(--slate); white-space: nowrap; flex: none; }
.proj-field input, .proj-field select { height: 24px; border: 1px solid var(--hairline); border-radius: var(--r-sm);
  background: var(--surface); color: var(--ink); font-size: var(--fs-sm); }
.proj-field .al-ms { width: 62px; }
.bulk { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin: 8px 12px 0; padding: 7px 10px;
  border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface-soft); }
.bulk b { font-size: var(--fs-md); }
.bulk .muted { margin-left: auto; font-size: var(--fs-xs); }
.edt-msg.bad { display: flex; align-items: center; gap: var(--sp-2); color: var(--brand-coral); }

.edt-prog-wrap { display: flex; align-items: center; gap: var(--sp-3); padding: 4px 2px; }
.trk-item .rdy.stale { color: var(--brand-coral); font-weight: 700; }
/* 拖拽排序 / 静音 / 独奏 / 右键菜单 */
.trk-item.dragging { opacity: .45; }
.trk-item.insert-before { box-shadow: 0 -2px var(--brand); }
.trk-item.insert-after { box-shadow: 0 2px var(--brand); }
.trk-item .tk-drag { touch-action:none; user-select:none; }
.trk-item .tk-drag { flex:none;background:transparent;min-height:24px;min-width:20px;justify-content:center;border:none;padding:0; color: var(--stone); cursor: grab; display: inline-flex; align-items: center; }
.trk-item .ib.on { color: var(--brand-coral); }
.tk-menu-mask { position: fixed; inset: 0; z-index: 60; }
.tk-menu { position: fixed; z-index: 61; min-width: 168px; padding: 6px;
           border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface);
           box-shadow: 0 10px 28px rgba(0,0,0,.22); display: flex; flex-direction: column; gap: 2px;
            max-height: calc(100vh - 16px); overflow-y: auto; overscroll-behavior: contain; }
.tk-menu b { font-size: var(--fs-sm); color: var(--stone); padding: 4px 8px 6px; }
.tk-menu button { display: flex; align-items: center; gap: var(--sp-2); text-align: left; padding: 6px 9px; border: 0; border-radius: var(--r-sm);
                  background: transparent; color: var(--ink); font-size: var(--fs-md); cursor: pointer; }
.tk-menu button:hover { background: var(--surface-muted); }
.tk-menu button.danger { color: var(--brand-coral); }
.edt-prog-wrap .edt-prog { flex: 1; }
.sing { flex: 1; min-height: 0; display: flex; }
.sing-banks { flex: 1; min-height: 0; }
/* ---- 左：轨道列表 ---- */
.trk { width: 264px; flex: none; display: flex; flex-direction: column;
       border-right: 1px solid var(--border); background: var(--canvas); }
.trk-head { display: flex; align-items: center; gap: var(--sp-2); padding: 8px 10px;
            border-bottom: 1px solid var(--border); font-size: var(--fs-md); }
.trk-head b { font-size: var(--fs-md); }
.sp { flex: 1; }
.trk-list { flex: 1; overflow: auto; padding: 6px; }
.trk-item { border: 1px solid var(--border); border-radius: var(--r-md); padding: 6px;
            margin-bottom: 6px; cursor: pointer; background: var(--surface); }
.trk-item:hover { border-color: var(--brand); }
.trk-item.on { border-color: var(--brand); background: var(--brand-soft); }
.trk-row1 { display: flex; align-items: center; gap: var(--sp-1); margin-bottom: 4px; }
.trk-row2 { display: flex; align-items: center; gap: var(--sp-2); margin-top: 4px; }
.trk-item .nm { flex: 1; min-width: 0; font-family: var(--font-ui); font-size: var(--fs-sm); }
.trk-item .pth { width: 100%; min-width: 0; font-size: var(--fs-sm); height: 24px; }
.trk-item .pth { width: 100%; font-size: var(--fs-xs); }
.trk-item .eng { font-size: var(--fs-xs); padding: 1px 3px; border-radius: var(--r-sm);
                 border: 1px solid var(--border); }
.trk-item .audio-kind { display: inline-flex; align-items: center; color: var(--brand-text); background: var(--surface-soft); }
.eng.e-diffsinger { background: rgba(64,140,255,.18); }
.trk-item .lang { font-size: var(--fs-xs); }
.trk-item .cnt { font-size: var(--fs-xs); color: var(--stone); margin-left: auto; }
.ib { min-width: 28px; min-height: 28px; border: 1px solid var(--border); background: transparent; color: inherit;
      border-radius: var(--r-sm); padding: 2px 5px; cursor: pointer; }
.ib:hover { border-color: var(--brand); color: var(--brand-text); }
.ib.del:hover { border-color: var(--t-err); color: var(--t-err); }

/* ---- 右：编辑器 ---- */
.edt { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: auto; }
.pstate {
  display: inline-flex; align-items: center; gap: var(--sp-1); flex: none;
  padding: 3px 9px; border-radius: var(--r-pill); font-size: var(--fs-xs);
  border: 1px solid var(--border); background: var(--surface-muted); color: var(--stone);
}
.pstate.saved { color: var(--brand-text); border-color: var(--border); }
.pstate.dirty { color: var(--brand-coral); border-color: var(--brand-coral); background: transparent; }
.pstate.none { color: var(--stone); }
/* 工程条：**必须能换行**。参数（BPM/拍号/对齐偏移）加上状态徽标与保存动作之后，
   一条放不下时右端的「保存」会被裁掉（实测 1268px 窗口下真的裁了）—— 换行比裁掉好。 */
.proj { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); padding: 3px 12px;
        border-bottom: 1px solid var(--border); }
.proj .ptitle { flex: 0 1 160px; min-width: 0; font-size: var(--fs-md); }
.proj .ppath { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.edt-bar { display: flex; align-items: center; gap: var(--sp-2); padding: 4px 12px;
           border-bottom: 1px solid var(--border); flex-wrap: wrap; }
.edt-bar .who { font-size: var(--fs-md); max-width: 100%; overflow-wrap: anywhere; }
.edt-bar .tag { font-size: var(--fs-xs); padding: 1px 6px; border-radius: var(--r-sm);
                border: 1px solid var(--border); }
.edt-bar .tag.e-diffsinger { background: rgba(64,140,255,.18); }
.edt-prog { height: 3px; background: var(--surface-muted); }
.edt-prog i { display: block; height: 100%; background: var(--brand); transition: transform var(--motion-base) var(--ease-out); }
.edt-msg { margin: 6px 12px; color: var(--brand-text); }
/* 音符区：默认吃满编辑区剩余高度（flex:1），手动拖过则固定像素（见 rollBoxStyle） */
/*
 * 音符区的下限给到 320px：编辑区底下的歌词/音素/曲线面板加起来能有 350px+，
 * 没有下限时它们会把卷帘挤成一条缝（实测固定 320px 时卷帘被压到 2px，完全看不见）。
 * 超出的部分由编辑区整体滚动，或用「放大音符区」一键把下面三块收起来。
 */
.roll-box { flex: 1 1 auto; /* 百分比保底：底部面板再多也挤不扁卷帘（max 同时满足小屏 380px 下限） */ min-height: max(380px, 45%); display: flex; margin: 4px 12px 0; }
/* ---- 编排时间线（对齐 OpenUTAU 的轨道行 → part 块）---- */
.arr-head { margin: 6px 12px 0; display: flex; align-items: center; gap: var(--sp-2); }
.arrv { margin: 4px 12px 0; max-height: 46vh; overflow-y: auto; }
.clip-ctx-mask { position: fixed; inset: 0; z-index: var(--z-ctx); }
.clip-ctx { position: fixed; min-width: 168px; padding: var(--sp-1); border: 1px solid var(--border);
            border-radius: var(--r-md); background: var(--surface); box-shadow: var(--shadow-lg);
            display: flex; flex-direction: column; gap: 2px; }
.clip-ctx button { display: flex; align-items: center; gap: var(--sp-2); border: 0; border-radius: var(--r-sm);
                   background: transparent; color: var(--text); padding: var(--sp-2) var(--sp-3);
                   font-size: var(--fs-sm); text-align: left; cursor: pointer; }
.clip-ctx button:hover { background: color-mix(in srgb, var(--accent-sapphire) 14%, var(--surface)); }
.clip-ctx button.danger { color: var(--t-err); }
.roll-box .edt-roll { flex: 1 1 auto; min-width: 0; margin: 0; }
/* 分隔条：上下拖动改变音符区高度；双击恢复自动 */
.roll-resizer { flex: none; height: 10px; margin: 0 12px; display: flex; align-items: center;
  cursor: ns-resize; touch-action: none; }
.roll-resizer:hover .rr-grip,.roll-resizer:focus-visible .rr-grip { background:var(--brand); }
.roll-resizer:focus-visible,.roll-strip button:focus-visible,.roll-strip input:focus-visible,.auto-select:focus-visible,.tk-drag:focus-visible {
  outline:2px solid var(--accent);outline-offset:1px;
}
.rr-grip { display: block; width: 100%; height: 3px; border-radius: var(--r-sm); background: var(--border); transition: background var(--motion-fast) var(--ease-out); }
/* 多轨叠置条（卷帘上方）：色块=切轨 / 圆点=换色 / 眼睛=临时隐藏 / M,S=静音独奏 */
.roll-strip { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin: 6px 12px 0;
  padding: 3px 8px; border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface-soft); }
.roll-strip .rs-sep { width: 1px; height: 18px; background: var(--border); }
.roll-strip .rs-track { display: inline-flex; align-items: center; gap:var(--sp-1); padding:2px var(--sp-1);
  border: 1px solid var(--border); border-radius: var(--r-pill); background: var(--surface); color: var(--slate);
  font-size: var(--fs-sm); line-height: 1.6; }
.roll-strip .rs-track:hover { border-color: var(--brand); color: var(--ink); }
.roll-strip .rs-track.on { border-color: var(--brand); background: var(--brand-soft); color: var(--ink); font-weight: 600; }
.roll-strip .rs-track.off .rs-name, .roll-strip .rs-track.off .rs-cnt { opacity: .45; text-decoration: line-through; }
.roll-strip .rs-dot { width: 9px; height: 9px; border-radius: 50%; flex: none; box-shadow: 0 0 0 1px rgba(0,0,0,.18) inset; }
.roll-strip .rs-name { max-width: 116px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.roll-strip .rs-cnt { font-size: var(--fs-xs); color: var(--stone); }
.roll-strip .rs-track button,.roll-strip .rs-ib,.auto-select { display:inline-flex;align-items:center;justify-content:center;gap:var(--sp-1);
  min-width:24px;min-height:24px;padding:0 var(--sp-1);border:0;border-radius:var(--r-sm);background:none;color:inherit;font:inherit;cursor:pointer; }
.roll-strip button.rs-ib { font-size:var(--fs-xs);color:var(--stone); }
.roll-strip .rs-track button:hover,.roll-strip button.rs-ib:hover,.auto-select:hover { color:var(--brand-text);background:var(--ui-hover); }
.roll-strip button.rs-ib[aria-pressed=true] { color:var(--brand-text);background:var(--brand-soft);font-weight:700; }
.auto-select { flex:1;justify-content:flex-start;gap:var(--sp-2); }
.roll-strip .rs-hint { margin-left: auto; }

.edt-bar .dev, .edt-bar .smp { font-size: var(--fs-sm); }
.edt-bar .smp { width: 48px; }
.xport-exports { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); margin-left: auto; }
.xport { display: flex; flex-wrap: wrap; min-width: 0; align-items: center; gap: var(--sp-2); padding: 6px 12px;
         border-bottom: 1px solid var(--border); }
.xport .xbar { flex: 1; min-width: 120px; }
.xport .xtime { min-width: 92px; text-align: right; font-variant-numeric: tabular-nums;
  font-family: var(--mono); color: var(--slate); cursor: pointer; background: none; border: none; }
.xport .xtime:hover { color: var(--brand-text); text-decoration: underline; }
.xbar-wrap { position: relative; flex: 1; min-width: 120px; display: flex; align-items: center; }
.xbar-wrap .xbar { width: 100%; position: relative; z-index: 1; background: transparent; }
.xbar-loop { position: absolute; top: 50%; height: 8px; transform: translateY(-50%); border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--brand-coral) 32%, transparent); pointer-events: none; }
.xbar-loop.on { background: color-mix(in srgb, var(--brand-coral) 62%, transparent); }
.xport .btn.on { border-color: var(--brand-coral); color: var(--brand-text); background: var(--surface-soft); }
.warn { margin: 4px 12px; color: var(--stone); }

.trk-new-audio { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: var(--sp-1); }
.trk-import { display: flex; flex-direction: column; gap: var(--sp-1); padding: 6px; border-bottom: 1px solid var(--border); }
/* 批量填词 / 发音表对话框（P1-7/8/14）：不依赖全局弹窗，长文本要能多行编辑 */
.singdlg { margin: 8px 0; padding: 10px; border: 1px solid var(--border); border-radius: var(--r-md); display: flex; flex-direction: column; gap: var(--sp-2); }
.singdlg-head, .singdlg-row, .singdlg-foot { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.singdlg-head .sp, .singdlg-foot .sp { flex: 1; }
.singdlg-ta { width: 100%; min-height: 92px; resize: vertical; font: inherit; padding: 6px 8px; border: 1px solid var(--border); border-radius: var(--r-sm); background: transparent; color: inherit; }
.singdlg-q { flex: 1; min-width: 180px; padding: 5px 8px; border: 1px solid var(--border); border-radius: var(--r-sm); background: transparent; color: inherit; }
.singdlg-py { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: 6px 2px 2px;
              border-top: 1px dashed var(--hairline); margin-top: 6px; font-size: var(--fs-sm); }
.singdlg-py .py-item { display: inline-flex; align-items: center; gap: var(--sp-1); }
.singdlg-py .py-item b { font-weight: 600; }
.singdlg-prev { display: flex; flex-direction: column; gap: var(--sp-1); }
.singdlg-prev .chips { display: flex; flex-wrap: wrap; gap: var(--sp-1); }
.singdlg-prev .mismatch { color: var(--warn-text, var(--stone)); }
.singdlg-prev .chips i { font-style: normal; padding: 1px 6px; border: 1px solid var(--border); border-radius: var(--r-pill); font-size: var(--fs-sm); }
.singdlg-chips { display: flex; flex-wrap: wrap; gap: var(--sp-1); max-height: 220px; overflow: auto; }
.lib-list { list-style: none; margin: 0; padding: 0; max-height: 320px; overflow: auto; display: flex; flex-direction: column; gap: 2px; }
.lib-item { width: 100%; display: flex; align-items: baseline; gap: var(--sp-2); padding: 5px 8px; border: 1px solid transparent; border-radius: var(--r-sm); background: transparent; color: inherit; cursor: pointer; text-align: left; }
.lib-item:hover { border-color: var(--border); background: var(--surface); }
.lib-item .nm { flex: 1; min-width:0; overflow-wrap:anywhere; }
.mono-chk { display: inline-flex; align-items: center; gap: var(--sp-1); }
.ovl { font-size: var(--fs-sm); color: var(--warn-text, var(--stone)); }
.ib.wide { width: 100%; justify-content: center; display: inline-flex; align-items: center; gap: var(--sp-1); font-size: var(--fs-sm); padding: 4px 6px; }
.trk-item .ck { display: inline-flex; align-items: center; gap: 3px; font-size: var(--fs-xs); }
.trk-item .ck input { width: auto; }
.trk-item .rdy { color: var(--brand); font-size: var(--fs-xs); line-height: 1; }
.edt-bar .tag.e-audio { background: rgba(220,160,60,.20); }
.pick { margin: 8px 12px; border: 1px solid var(--border); border-radius: var(--r-md); padding: 8px 10px; }
.pick-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 6px; flex-wrap:wrap; }
.pick-list { list-style: none; margin: 0; padding: 0; }
.pick-list li { display: flex; align-items: center; gap: var(--sp-3); padding: 3px 0; flex-wrap:wrap; }
.pick-list .nm { min-width:min(120px,100%); overflow-wrap:anywhere; }
.pick-list .btn { margin-left: auto; }

/* ---- 轨道属性：三栏（参数 / 效果链 / 自动化） ---- */
.tprops { border-bottom: 1px solid var(--border); }
.tprops .tabs { display: flex; align-items: center; gap: var(--sp-1); padding: 5px 12px 0; }
.tprops .tab { display: inline-flex; align-items: center; gap: var(--sp-2);
               border: 1px solid transparent; border-bottom: none; background: transparent;
               color: var(--stone); cursor: pointer; border-radius: var(--r-sm) var(--r-sm) 0 0;
               padding: 3px 10px; font-size: var(--fs-sm); }
.tprops .tab:hover { color: var(--brand-text); }
.tprops .tab.on { color: var(--brand-text); border-color: var(--border);
                  background: var(--surface); font-weight: 600; }
.tprops .tab .cnt { margin-left: 4px; font-size: var(--fs-xs); padding: 0 4px; border-radius: var(--r-sm);
                    background: var(--brand-soft); }
.tprops > div:not(.tabs) { padding: 8px 12px; }

.props { display: flex; flex-wrap: wrap; gap: var(--sp-3); }
.props label { display: inline-flex; align-items: center; gap: var(--sp-1); }
.props input { width: 90px; }
.ds-device { align-self: center; overflow-wrap: anywhere; }
.ds-device strong { color: var(--accent); }

.fxpane { display: flex; flex-direction: column; gap: var(--sp-2); }
.fx-bar { display: flex; align-items: center; gap: var(--sp-2); }
.fx-new { font-size: var(--fs-sm); }
.fx-item { border: 1px solid var(--border); border-radius: var(--r-sm); padding: 5px 8px;
           background: var(--surface); }
.fx-item.off { opacity: .55; }
.fx-head { display: flex; align-items: center; gap: var(--sp-2); }
.fx-head .ck { display: inline-flex; align-items: center; gap: var(--sp-1); }
.fx-head .ck input { width: auto; }
.fx-params { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-top: 5px; }
.fx-params label { display: inline-flex; align-items: center; gap: var(--sp-1); }
.fx-params input, .fx-params select { width: 82px; font-size: var(--fs-sm); }

.autopane { display: flex; flex-direction: column; gap: var(--sp-2); }
.auto-bar { display: flex; flex-wrap: wrap; gap: var(--sp-1); }
.auto-bar .chip { border: 1px solid var(--border); background: transparent; color: var(--stone);
                  border-radius: var(--r-sm); padding: 1px 8px; font-size: var(--fs-sm); cursor: pointer;
                  font-variant-numeric: tabular-nums; }
.auto-bar .chip:hover { border-color: var(--brand); }
.auto-bar .chip.on { border-color: var(--brand); background: var(--brand-soft);
                     color: var(--brand-text); font-weight: 600; }
.auto-head { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.tag-m { font-size: var(--fs-xs); padding: 1px 6px; border-radius: var(--r-sm); border: 1px solid var(--border); }
.tag-m.re { background: rgba(220,160,60,.20); }
.tag-m.pb { background: rgba(80,190,120,.18); }
/* 颤音块（M6b）：一排滑杆 + 一条包络预览 */
.vib-block { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 3px; padding: 6px 8px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface-soft); }
.vib-head { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.vib-row { display: flex; align-items: center; gap: var(--sp-2); }
.vib-row > span { flex: none; width: 42px; font-size: var(--fs-sm); color: var(--stone); }
.vib-row input[type="range"] { flex: 1; min-width: 0; accent-color: var(--accent); }
.vib-row em { flex: none; width: 54px; text-align: right; font-style: normal; font-family: var(--mono); font-size: var(--fs-xs); color: var(--slate); }
.vib-cv { width: 100%; height: 46px; display: block; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--canvas); }
.curve-tools { display: inline-flex; gap: var(--sp-1); }

.auto-grid { display: flex; flex-direction: column; gap: var(--sp-1); }
.auto-grid input { width: 84px; }

/* ---- 音符详情 ---- */
.det-mini { display: flex; align-items: center; gap: var(--sp-3); margin: 4px 12px 0; padding: 4px 10px;
  border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface-soft); color: var(--slate); }
.det-mini b { color: var(--ink); }
.det-mini .sp { flex: 1; }
/* 提示行与分区标题（M7a）：把一长排 label 分组，扫读时不用逐个认 */
/* 和声组（M8a）：组名可直接改，右侧三个小动作 = 加成员 / 切过去 / 解散 */
.rs-group { display: inline-flex; align-items: center; gap: 3px; padding: 1px 4px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface-soft); }
.rs-group-name { width: 74px; border: 0; background: transparent; color: var(--ink); font-size: var(--fs-sm); outline: none; }
.rs-group-n { font-size: var(--fs-xs); color: var(--stone); font-family: var(--mono); }
.rs-group-gain { width: 40px; height: 18px; padding: 0 3px; border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--canvas); color: var(--ink); font-size: var(--fs-xs); font-family: var(--mono); text-align: right; }

.det-hint { flex: 0 0 100%; display: flex; align-items: center; gap: var(--sp-2); color: var(--stone);
  background: var(--surface-soft); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 4px 8px; }
/* 波形 + 试听（M7b-2）：波形画的是**渲染结果里这个音符的那一段**，音素边界叠在上面 */
.ph-wave-wrap { display: flex; align-items: center; gap: var(--sp-2); margin: 4px 0 2px; }
.ph-wave { flex: 1; min-width: 0; height: 46px; display: block; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--canvas); }
.ph-wave-btns { display: flex; flex-direction: column; gap: var(--sp-1); flex: none; }
.ph-spec { display: inline-flex; align-items: center; gap: var(--sp-1); color: var(--stone); white-space: nowrap; }

/* 音素时间表（M7b）：一行一个音素，起止与时长可直接读，点行即选中 */
.ph-times { display: flex; flex-direction: column; gap: 2px; margin: 4px 0 2px; }
.ph-time { border: 1px solid transparent; background: transparent; text-align: left; flex-wrap: wrap; display: flex; align-items: baseline; gap: var(--sp-2); padding: 2px 6px; border-radius: var(--r-sm); cursor: pointer; font-size: var(--fs-sm); color: var(--slate); }
.ph-time:hover { background: var(--surface-soft); }
.ph-time.on { background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--ink); }
.ph-wave-wrap.noWave { display: block; }
.ph-wave-wrap.noWave .ph-wave-btns, .ph-wave-wrap.noWave .ph-wave { display: none; }
.ph-wave-hint { margin: var(--sp-2) 0; line-height: 1.5; }
.ph-head .choice-row { min-width: 0; }
@container (max-width: 480px) {
  .ph-wave-wrap { flex-direction: column; align-items: stretch; }
  .ph-wave-hint, .ph-wave { flex: none; width: 100%; }
  .ph-wave-btns { flex-direction: row; flex-wrap: wrap; }

  .ph-time { gap: var(--sp-1); }
  .ph-time .pt-range { min-width: 8em; }
}
.sing-page :is(.trk-item, .det, .bulk) :is(select, input:not([type=range], [type=checkbox], [type=radio], [type=color])) {
  background-color: var(--canvas); color: var(--ink); border: 1px solid var(--hairline);
  border-radius: var(--r-sm); min-height: 24px; padding: 0 var(--sp-1); font-family: var(--font-ui);
}
.sing-page :is(.trk-item, .det, .bulk, .ph-grid) :is(input, select):focus-visible {
  outline: 2px solid var(--accent); outline-offset: 1px;
}
.ph-time .pt-i { flex: none; width: 14px; text-align: right; color: var(--stone); font-family: var(--mono); font-size: var(--fs-xs); }
.ph-time b { overflow-wrap: anywhere; min-width: 2em; color: var(--ink); }
.ph-time .pt-range { flex: 1; font-family: var(--mono); font-size: var(--fs-xs); }
.ph-time em { flex: none; width: 62px; text-align: right; font-style: normal; font-family: var(--mono); font-size: var(--fs-xs); color: var(--slate); }
.ph-time .pt-tag { flex: none; font-size: var(--fs-xs); padding: 0 4px; border-radius: var(--r-sm); border: 1px solid var(--hairline); }
.ph-time .pt-tag.c { color: var(--accent); }
.ph-time .pt-tag.v { color: var(--stone); }

.det-sec { flex: 0 0 100%; display: flex; align-items: center; gap: var(--sp-2); color: var(--ink); font-size: var(--fs-sm); font-weight: 700; margin-top: 2px; }
.det-sec::after { content: ''; flex: 1; height: 1px; background: var(--hairline); }
.det { flex: none; display: flex; flex-wrap: wrap; gap: var(--sp-3); padding: 8px 12px;
       border-top: 1px solid var(--border); }
.det label { display: inline-flex; align-items: center; gap: var(--sp-1); font-size: var(--fs-sm); }
.det label > span:first-child { color: var(--stone); }
.det input[type=number] { width: 74px; }
.det .ck input { width: auto; }
.ly { flex: 1 1 240px; }
.ly-wrap { position: relative; display: inline-block; flex: 1; }
.ly-wrap input { width: 100%; }
.cands { position: absolute; left: 0; top: 100%; z-index: 30; display: flex;
         flex-wrap: wrap; gap: 3px; margin-top: 2px; padding: 4px; max-width: 320px;
         background: var(--surface); border: 1px solid var(--border);
         border-radius: var(--r-sm); box-shadow: 0 4px 14px rgba(0,0,0,.18); }
.cand { font-size: var(--fs-sm); padding: 1px 7px; border-radius: var(--r-sm); cursor: pointer;
        border: 1px solid var(--border); background: var(--surface-muted); color: inherit; }
.cand:hover { border-color: var(--brand); background: var(--brand-soft); }
.cand.k-phoneme { font-weight: 600; background: rgba(64,140,255,.16); }
.cand.k-term { font-weight: 600; background: rgba(168,96,220,.18); }
.cand.k-syllable { background: rgba(80,190,120,.16); }
.cand.k-initial, .cand.k-final { color: var(--stone); }

/* ---- 曲线 ---- */
/* 参数行（M6c）：折叠 / Solo —— 每行一张画布，未展开的行只留一条窄表头 */
.auto-rows { display: flex; flex-direction: column; gap: 3px; margin: 4px 0 6px; }
.auto-row { border: 1px solid var(--border); border-radius: var(--r-md); overflow: hidden; background: var(--surface); }
.auto-row.on { border-color: var(--brand); }
.auto-row.solo { box-shadow: inset 0 0 0 1px var(--accent); }
.auto-row-head { display: flex; align-items: center; gap: var(--sp-2); padding: 2px 6px;  font-size: var(--fs-sm); }
.auto-row-head b { min-width: 34px; }
.auto-row-head .sp { flex: 1; }
.auto-row-body { padding: 0 4px 4px; }
.chip-s { width: 20px; height: 18px; padding: 0; border-radius: var(--r-sm); font-size: var(--fs-xs); cursor: pointer;
          border: 1px solid var(--border); background: var(--canvas); color: var(--stone); }
.chip-s.on { border-color: var(--accent); background: var(--brand-soft); color: var(--brand-text); font-weight: 700; }

/* ★ flex: none 必须写：.edt 是**可滚动的 flex 列**，默认 flex-shrink:1 会把放不下的子项压扁 ——
   实测展开音高曲线时面板被压到 **17px**（内容 250px），曲线画布整个看不见（本轮 UX 复核第 2 条顺带挖出来的）。
   给成 flex:none 后，面板保持自然高度，超出的部分由 .edt 自己滚动。 */
.curves { flex: none; padding: 8px 12px; border-top: 1px solid var(--border); max-height: 180px; overflow: auto; }
/* 收起态：只剩一行可点的标题（纵向空间全给卷帘）—— 0 个点时不该占一大块空白 */
.curves.folded { padding: 4px 12px; max-height: none; overflow: visible; }
.curves-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 6px; flex-wrap: wrap; }
.curves.folded .curves-head { margin-bottom: 0; }
.curves-toggle {
  display: inline-flex; align-items: center; gap: var(--sp-2); padding: 3px 9px 3px 6px;
  border: 1px solid transparent; border-radius: var(--r-pill); background: transparent;
  color: var(--ink); font-size: var(--fs-sm); cursor: pointer;
}
.curves-toggle:hover { background: var(--surface-soft); }
.curves-toggle.on { border-color: var(--border); background: var(--surface-soft); }
.curves-toggle .muted { font-size: var(--fs-xs); }
.curve-tools-label { font-size: var(--fs-xs); color: var(--stone); margin-right: 2px; }
/* 作用域徽章：比灰字重一档，一眼看到"这条曲线管整条轨" */
.scope-chip {
  font-size: var(--fs-xs); padding: 1px 7px; border-radius: var(--r-pill);
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--hairline));
  color: var(--brand-text); background: color-mix(in srgb, var(--accent) 10%, transparent);
}
.info-dot { font-size: var(--fs-xs); color: var(--stone); cursor: help; }
.curves-grid { display: flex; flex-direction: column; gap: var(--sp-1); max-height: 200px; overflow-y: auto; }
.curve-row { display: flex; align-items: center; gap: var(--sp-2); }
.curve-row input { width: 84px; }
.curve-row .ci { width: 18px; color: var(--stone); }

/* ---- §4.6 增量渲染统计 + A/B 对比 ---- */
.rs-badge { display: inline-flex; align-items: center; gap: var(--sp-1); padding: 3px 9px; border-radius: var(--r-pill);
            border: 1px solid var(--border); background: var(--surface-muted); color: var(--stone); font-size: var(--fs-sm);
            white-space: nowrap; }
.idle-render, .idle-render label { display: inline-flex; align-items: center; gap: var(--sp-1); }
.idle-render label { cursor: pointer; }
.idle-render input { accent-color: var(--brand); }
.ab-group { display: inline-flex; align-items: center; gap: var(--sp-1); padding: 2px 6px; border-radius: var(--r-pill);
            border: 1px solid var(--border); background: var(--surface-muted); }
.ab-group .btn.sm { padding: 1px 8px; font-size: var(--fs-sm); }

/* 命中区下限（M4 实测）：本视图这批紧凑控件的实测高度只有 19~27px ——
   pr-ad 48×19 / eng 58×21 / pth 236×24 / lang 61×19 / ck 45×19 / dev 68×25 /
   tr-track 137×25 / pr-tool 62×27 / select-input 225×27，统一抬到 28px。
   放在样式块最后，否则会被前面的 height 覆盖（min-height 优先于 height，包括内联）。 */
.pr-ad, .eng, .pth, .lang, .ck, .dev, .tr-track, .pr-tool, .pr-hint-btn, .curves-toggle, .rs-track, .select-input { min-height: 28px; }
/* 缩放子树（钢琴卷帘预览）里的元素：视觉尺寸 = 布局尺寸 × scale，
   这里按布局尺寸给下限（28px 已达标），视觉小于 28 是刻意的缩放效果，不作为命中目标。 */

/* ===== 6.2.1 调教页页头与工作台外壳 ===== */
.sing-page { background: transparent; gap: var(--sp-2); padding: 12px 14px 10px; }
.sing-head { display: flex; align-items: center; gap: var(--sp-4); padding: 14px 18px; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: linear-gradient(120deg, color-mix(in srgb, var(--accent-sapphire) 16%, var(--surface)), color-mix(in srgb, var(--accent-sky) 5%, var(--surface)) 58%, var(--surface)); box-shadow: var(--shadow-sm); flex: none; }
.sing-head-emblem { width: 44px; height: 44px; flex: none; border-radius: var(--r-lg); display: grid; place-items: center; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sky) 12%, transparent); border: 1px solid color-mix(in srgb, var(--accent-sky) 24%, transparent); }
.sing-head-copy { min-width: 0; flex: 1; }
.sing-kicker { font-size: var(--fs-xs); letter-spacing: .16em; color: var(--accent-sky); }
.sing-title-row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.sing-title-row h1 { margin: 0; font-size: var(--fs-xl); line-height: 1.2; color: var(--text); }
.sing-badge { padding: 1px 8px; border-radius: var(--r-pill); border: 1px solid color-mix(in srgb, var(--accent-sky) 30%, transparent); color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sky) 8%, transparent); font-size: var(--fs-xs); }
.sing-head-copy p { margin: 3px 0 0; color: var(--text2); font-size: var(--fs-sm); }
.sing-nav { display: flex; align-items: center; gap: var(--sp-1); padding: 5px; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: color-mix(in srgb, var(--surface) 70%, transparent); flex: none; border-bottom: 1px solid var(--hairline); }
.sn-tab { border: 0; border-radius: var(--r-md); background: transparent; padding: 8px 13px; gap: var(--sp-2); color: var(--text2); }
.sn-tab i { opacity: .65; }
.sn-tab:hover { background: color-mix(in srgb, var(--accent-sky) 8%, transparent); border: 0; color: var(--text); }
.sn-tab.on { background: color-mix(in srgb, var(--accent-sapphire) 22%, var(--surface)); border: 0; color: var(--text); }
.sing-empty { margin: 0; border-color: color-mix(in srgb, var(--accent-sky) 22%, var(--hairline)); border-radius: var(--r-md); background: color-mix(in srgb, var(--accent-sky) 6%, var(--surface)); padding: 10px 14px; }
.sing-empty .se-main > .muted { color: var(--text3); }
.sing { border: 1px solid var(--hairline); border-radius: var(--r-lg); overflow: hidden; background: color-mix(in srgb, var(--surface) 58%, transparent); }
.trk { border-right-color: var(--hairline); background: color-mix(in srgb, var(--canvas) 46%, transparent); }
.trk-head { border-bottom-color: var(--hairline); }
.sing-banks { border: 1px solid var(--hairline); border-radius: var(--r-lg); overflow: auto; background: color-mix(in srgb, var(--surface) 58%, transparent); }
.sing-page.sing-embedded { container:sing-tools / inline-size; padding:6px 8px; gap:calc(var(--sp-1) * 1.5); }
.sing-embedded .trk-head .ib { width:auto; min-width:0; gap:2px; padding-inline:5px; font-size:var(--fs-sm); }
.sing-embedded .sing-nav { overflow-x:auto; flex-wrap:nowrap; scrollbar-width:thin; }
.sing-embedded .sn-tab { flex:none; }
.sing-embedded .sing-empty { padding:5px 8px; }
.sing-embedded .sing { min-height:225px; }
@container sing-tools (max-width:920px) {
  .sing-embedded .sn-tab i, .sing-embedded .sing-empty .se-main > .muted { display:none; }
  .sing-embedded .sn-tab { padding:6px 9px; }
}
@media (max-width: 900px) { .sing-head { flex-wrap: wrap; } .sing-nav { flex-wrap: wrap; } }


/* Keep transport above the scrollable editor and make the piano roll the
   flexible pane. Side drawers use the workbench width, not the window. */
.sing-page.vocal-editor { container:sing-tools / inline-size; gap:var(--sp-1); padding:6px 8px; }
.vocal-editor .sing-nav { flex-wrap:nowrap; gap:var(--sp-1);overflow:auto; }
.vocal-editor .sn-tab { padding:6px 12px; min-height:31px; }
.vocal-editor .sn-tab i { display:none; }
.vocal-editor .sing { position:relative; --rail:clamp(220px,19cqw,284px); }
.vocal-dock { background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-md);flex:none;overflow:hidden; }
.vocal-dock .xport { padding:5px 8px; gap:var(--sp-1); flex-wrap:nowrap; overflow:auto; scrollbar-width:thin; }
.vocal-dock .xport > :not(.xbar-wrap) { flex:none;white-space:nowrap; }
.vocal-dock .xbar-wrap { min-width:85px; }
.vocal-dock .ib,.vocal-editor .edt-bar .ib { width:auto; min-width:24px; padding-inline:5px; gap:var(--sp-1); }
.vocal-editor .trk { width:var(--rail); overflow:auto; }
.vocal-editor .trk-list { min-height:125px; }
.vocal-editor .trk-head { gap:var(--sp-1); padding:8px;flex-wrap:wrap; }
.vocal-editor .trk-head .ib { width:auto; }
.vocal-editor .trk .bank-start { flex:none; margin:6px 8px 0; }
.vocal-editor .trk-import { gap:var(--sp-1);padding:8px;flex-wrap:wrap; }
.vocal-editor .trk-row1 .eng { min-width:54px; }
.vocal-editor .edt-bar,.vocal-editor .roll-strip { min-height:35px; flex-shrink:0; flex-wrap:nowrap; gap:var(--sp-1); overflow-x:auto;scrollbar-width:thin; padding:4px 8px; }
.vocal-editor .roll-strip > *,.vocal-editor .edt-bar > :not(.sp):not(.who) { flex:none; white-space:nowrap; }
.vocal-editor .lane-choice { padding:3px 5px; font-size:var(--fs-xs);color:var(--ink);background:var(--surface);border:1px solid var(--hairline); border-radius:var(--r-sm); }
.vocal-editor .roll-box { min-height:clamp(230px,46%,480px); margin:5px 7px 0; }
.vocal-editor .choose-voice {
  padding:var(--sp-2); flex:none; min-width:0; border-bottom:1px solid var(--border); background:var(--surface);
}
.vocal-editor .sing-nav:not(.voice-menu) { overflow-y:hidden; }
.sing-banks :deep(.vbp-list .nm) { max-width:min(34%,42ch); overflow-wrap:anywhere; }
.sing-banks :deep(.vbp-row .btn) { flex:none; white-space:nowrap; }
.vocal-editor .sing-nav:not(.voice-menu) .sn-tab.on { background:var(--brand-soft); color:var(--brand-text); }
@media (prefers-reduced-motion:no-preference) {
  .vocal-editor .sn-tab { transition:background-color .15s ease,color .15s ease; }
}
@container sing-tools (min-width:896px) and (max-width:1230px) {
  .vocal-editor .sing { --rail:206px; }
  .vocal-editor .choose-voice { padding:var(--sp-1) var(--sp-2); }
  .vocal-editor .edt-bar > .tag,.vocal-editor .edt-bar > .muted { display:none; }
  .vocal-editor .edt-bar .who { max-width:78px; }
}
.vocal-editor .ph-panel { margin:5px 7px; flex:none; }
.vocal-editor .curves { margin:0 7px 6px;flex:none; }
.vocal-editor .curves-head { padding:4px; }
.voice-inspector { width:var(--rail); flex:none;overflow:auto; border-left:1px solid var(--hairline); background:color-mix(in srgb,var(--canvas) 46%,var(--surface)); }
.inspector-head { display:flex; align-items:center;gap:var(--sp-2);padding:11px 12px; font-size:var(--fs-sm);border-bottom:1px solid var(--hairline); }
.inspector-head b { flex:1; }
.inspector-voice { display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-2);padding:12px; }
.inspector-voice b,.inspector-voice small { grid-column:1/-1; overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
.inspector-voice small,.pick-note { color:var(--text2);font-size:var(--fs-xs); }
.pick-note { display:flex;justify-content:center; padding:14px; }
.voice-inspector .det { flex-direction:column; flex-wrap:nowrap;align-items:stretch; padding:10px 12px; gap:var(--sp-2); margin:0; border-inline:none;background:none; }
.voice-inspector .det > * { flex:0 0 auto; min-width:0; }
.voice-inspector .det label { justify-content:space-between; width:100%; }
.voice-inspector .det .ck { justify-content:flex-start; }
.singing-marks { display:flex;gap:var(--sp-1);flex-wrap:wrap; }
.singing-marks .btn { flex:1;white-space:nowrap; }
.voice-inspector .det .ly { align-items:stretch; flex-direction:column; }
.voice-inspector .det .ly-wrap,.voice-inspector .det .ly input,.voice-inspector .vib-cv { width:100%;min-width:0; }
.voice-inspector .det .vib-row > span { width:35px; }
.voice-inspector .det .vib-row > em { width:48px; }
.voice-inspector .det .vib-row > :nth-child(2) { flex:1;min-width:0;width:auto; }
.voice-inspector .det .vib-block { padding:6px; border-radius:var(--r-md); }
.voice-side { display:none; }
@container sing-tools (max-width:895px) {
  .vocal-editor .voice-side { display:inline-flex; }
  .vocal-editor .voice-inspector,.vocal-editor .trk { display:none;position:absolute;top:0; bottom:0;z-index:18;width:min(288px,88%); background:var(--surface);box-shadow:var(--shadow-lg); }
  .vocal-editor .detailsShown .voice-inspector { right:0;display:block; }
  .vocal-editor .voicesShown .trk { left:0;display:flex; }
  .vocal-editor .edt-bar > .tag,.vocal-editor .edt-bar > .muted { display:none; }
}
@container sing-tools (max-width:725px) {
  .vocal-editor .choose-voice { max-height:192px;overflow:auto; }
  .vocal-editor .voice-xport .xtime { display:none; }
  .vocal-editor .edt-bar .who { max-width:90px; }
}

/* Keep the same roll mounted while entering and leaving the workspace. */
.vocal-editor.roll-session { position:relative; }
.vocal-editor .voice-menu {
  position:absolute; z-index:25; display:grid; grid-template-columns:repeat(2,minmax(0,1fr));
  width:min(320px,100%); padding:var(--sp-2); background:var(--surface);
  border:1px solid var(--border); box-shadow:var(--shadow-lg); overscroll-behavior:contain;
}
.voice-menu-line { height:1px; background:var(--border); grid-column:1/-1; margin-block:var(--sp-1); }
.vocal-editor .voice-menu .sn-tab {
  min-width:0; min-height:35px; justify-content:flex-start;
  padding:var(--sp-2); text-align:left; white-space:normal; line-height:1.25;
}
.voice-menu .sn-tab > :first-child { flex:none; }
.voice-menu .sn-tab:hover, .voice-menu .sn-tab[aria-pressed=true] {
  background:var(--brand-soft); color:var(--brand-text);
}
.audio-return { flex:1; display:flex; flex-direction:column; justify-content:center; align-items:center; text-align:center; padding:var(--sp-4); gap:var(--sp-2); }
.audio-return strong { overflow-wrap:anywhere; }
.audio-actions { display:flex; flex-wrap:wrap; justify-content:center; gap:var(--sp-2); margin-top:var(--sp-2); }
.voice-phrases { display:flex; gap:var(--sp-2); align-items:center; flex-shrink:0; min-width:0; }
.voice-phrases > :last-child { flex:1; min-width:0; }
.roll-session .edt > :is(.tprops, .choose-voice, .singdlg, .pick) {
  max-height:min(42%,360px); flex:none; overflow:auto; overscroll-behavior:contain;
}
.roll-session .singdlg-ta { min-height:60px; }
.roll-session .voice-rule { width:1px; height:16px; margin-inline:var(--sp-1); background:var(--border); flex:none; }
.vocal-editor .inspector-switch.on { color:var(--brand-text); }
.vocal-editor .det-mini { flex:none; overflow-x:auto; white-space:nowrap; margin:2px 6px; padding:2px 6px; }
.sing-page.vocal-editor.roll-session { padding:0; gap:0; }
.roll-session .sing,.roll-session .roll-box :deep(.pr) { border-radius:0; border:0; }
.roll-session .sing { --rail:clamp(240px,19cqw,300px); }
.vocal-editor.roll-session .roll-box { container:voice-roll / inline-size; margin:0;min-height:min(100%,clamp(228px,55%,540px)); }
.vocal-editor .roll-box :deep(.pr-bar) {
  flex:none;overflow-x:auto;flex-wrap:nowrap;scrollbar-width:thin;
  padding:4px 6px; gap:var(--sp-2); background:var(--surface);
}
.vocal-editor .roll-box :deep(.pr-bar > *) { flex:none;white-space:nowrap; }
.vocal-editor .roll-box :deep(.pr-tool), .vocal-editor .roll-box :deep(.pr-mini) { border-color:transparent; padding-inline:6px; }
.vocal-editor .roll-box :deep(.pr-zoom) { padding-inline-start:6px; border-inline-start:1px solid var(--border); }
.v-tools { display:inline-flex; align-items:center; gap:2px; padding-inline-end:7px; border-inline-end:1px solid var(--border); }
.v-tools .jump-workspace {
  background:var(--surface-muted); border:1px solid var(--hairline);border-radius:var(--r-sm);
  color:var(--ink); font-size:var(--fs-sm); font-weight:600; min-height:28px;
  width:6.2em; flex:none; padding-inline:6px;cursor:pointer;
}
.v-tools button {
  display:inline-flex; align-items:center; justify-content:center; gap:var(--sp-1);
  background:transparent; border:0; border-radius:var(--r-sm); padding:0 7px;
  height:28px; min-width:28px; color:var(--text2);font-size:var(--fs-sm); cursor:pointer;
}
.v-tools .voice-title { max-width:92px;overflow:hidden;text-overflow:ellipsis; }
.v-tools .voice-picker, .v-tools .roll-output { color:var(--brand-text);background:var(--brand-soft);font-weight:600; }
.v-tools button { flex:none; }
.v-tools .unsaved { position:relative; }
.v-tools .unsaved::after { content:""; position:absolute; top:3px;right:3px; width:5px;height:5px;background:var(--brand);border-radius:50%; }
.v-tools button:focus-visible,.voice-menu button:focus-visible { outline:2px solid var(--brand);outline-offset:-2px; }
@container voice-roll (min-width:1260px) and (max-width:1490px) {
  .v-tools button { padding-inline:5px; }
  .vocal-editor .roll-box :deep(.pr-bar) { gap:var(--sp-1); }
  .vocal-editor .roll-box :deep(.pr-tool),.vocal-editor .roll-box :deep(.pr-mini) { padding-inline:4px; }
}
.v-tools button:disabled { opacity:.4; cursor:default; }
.v-tools button:hover:not(:disabled), .v-tools button.on, .v-tools button.listen { background:var(--brand-soft);color:var(--brand-text); }
@container voice-roll (min-width:1260px) and (max-width:1579px) {
  .roll-box:is(:lang(en),:lang(ja)) :deep(.pr-bar:not(.pr-bar-pitch)) { flex-wrap:wrap;row-gap:3px; }
  .roll-box:is(:lang(en),:lang(ja)) .v-tools { width:100%; border:none; border-bottom:1px solid var(--border); padding-bottom:3px; }
}
@container voice-roll (max-width:1259px) {
  .vocal-editor.roll-session .roll-box :deep(.pr-bar:not(.pr-bar-pitch)) { flex-wrap:wrap;row-gap:3px; }
  .v-tools { width:100%;border:none;border-bottom:1px solid var(--border);overflow:auto;padding-bottom:3px;scrollbar-width:thin; }
  .vocal-editor .roll-box :deep(.pr-bar) { gap:var(--sp-1); }
  .vocal-editor .roll-box :deep(.pr-ad) { font-size:var(--fs-xs); }
}
@container sing-tools (max-width:895px) {
  .vocal-editor .voice-inspector,.vocal-editor .trk { box-shadow:var(--shadow-lg); }
}
</style>
