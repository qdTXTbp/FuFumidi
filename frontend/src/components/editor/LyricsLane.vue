<script setup>
import { themeColor } from '../../core/palette.js';
import { ref, computed, watch, onMounted, onDeactivated, onBeforeUnmount, nextTick } from 'vue';
import { pointerDrag } from '../../core/direct-manipulation.js';
import { lyricSnapshot, changedLyricTracks } from '../../core/lyrics_snapshot.js';
import Icon from '../Icon.vue';
import WorkbenchRange from '../WorkbenchRange.vue';
import { previousLyrics } from '../../core/studio_checkpoints.js';
import { rememberEdit, reflectEdit } from '../../core/studio_history.js';
import { addSelectedLyrics, markLyricsChanged as bumpLyrics, rangeNotes, setWorkbenchRange, workbenchRange } from '../../core/workbench_range.js';
import { useAppStore } from '../../stores/app';
import { lyricOnsets, parseTimedLyrics, placePlainLyrics, planLyrics, rewriteLyrics } from '../../core/lyric_timing.js';
import { getPlayer } from '../../audio.js';

const app = useAppStore();
const state = app;
const currentSong = computed(() => app.currentSong);
const togglePlay = () => app.togglePlay();
const toast = (m, t) => app.toast(m, t);
import { t } from '../../core/i18n.js';
import { useSingerStore } from '../../stores/singer';
import { collectLyrics, selectionForSinger, formatSubtitles, moveLyric } from '../../core/lyrics_lane.js';
import { sendLyricsToSinger } from '../../core/lyrics_to_singer.js';
import { decodeTextBytes, withBom } from '../../core/text_decode.js';

// Save only lyric events so a text operation cannot undo unrelated MIDI edits.
function captureLyrics(s) {
  if (!s) return null;
  if (!s.studioId) return lyricSnapshot(s);
  return s.tracks.map(tr => [tr.uid, JSON.stringify((tr.events || []).filter(e=>e.type==='lyric'))]);
}
function markLyricsChanged(s,before) {
  bumpLyrics(s);
  if (!before) return;
  if (!s.studioId) {
    const changed=changedLyricTracks(before,s);
    if(changed.length && s===song.value) emit('history',s,changed);
    return;
  }
  const after = new Map(captureLyrics(s));
  const changed = before.filter(([uid,events])=>after.get(uid)!==events);
  if (!changed.length) return;
  function apply(action) {
    const updates = changed.map(([uid,events])=>[s.tracks.find(tr=>tr.uid===uid), events, after.get(uid)]);
    if (updates.some(([tr,old,current])=>!tr || JSON.stringify(tr.events.filter(e=>e.type==='lyric')) !==
      (action==='undo'?current:old))) return;
    for (const [tr,old,current] of updates) {
      tr.events = tr.events.filter(e=>e.type!=='lyric').concat(JSON.parse(action==='undo'?old:current)).sort((a,b)=>a.tick-b.tick);
    }
    bumpLyrics(s);
    reflectEdit(s,'lyrics',action);
  }
  rememberEdit(s,'lyrics',()=>apply('undo'),()=>apply('redo'),doc=>previousLyrics(doc,changed));
}

/* ---------------- 歌词数据 ---------------- */
const props = defineProps({ active: Boolean, expanded: Boolean, slim: Boolean });
const emit = defineEmits(['expand','close','enlarge','history']);
const singer = useSingerStore();
const lyrList = ref(null);
const chosen = ref(new Set());
const addTarget = ref('cursor');
const showStyle = ref(false);
const showTools = ref(false);
const rowKeys = new WeakMap();
let keyIndex = 0;
function rowKey(ev) {
  if (!rowKeys.has(ev)) rowKeys.set(ev, ++keyIndex);
  return rowKeys.get(ev);
}
function toggleTools() {
  if (timingOpen.value || showStyle.value || showTools.value) {
    timingOpen.value = showStyle.value = showTools.value = false;
  } else showTools.value = true;
}
const quickInput = ref(null), quickEditing = ref(null), quickDraft = ref('');
const quickAdd = ref(false);
const quickIndex = computed(() => Math.max(0, Math.min(curIdx.value, lyrics.value.length-1)));
const quickRow = computed(() => lyrics.value[quickIndex.value]);
const quickWriting = computed(() => quickAdd.value || !!quickEditing.value || !quickRow.value);
function quickFocus() {
  nextTick(() => (props.slim ? quickInput.value : addInput.value)?.focus({preventScroll:true}));
}
function writeQuick(row) {
  quickAdd.value = !row;
  quickEditing.value = row || null;
  quickDraft.value = row?.text || '';
  if (!row) addTarget.value = range.value?.notes?.length ? 'selection' : 'cursor';
  quickFocus();
}
function resetQuick() {
  quickEditing.value = null;
  quickDraft.value = '';
  quickAdd.value = false;
}
function saveQuick(event) {
  if (event?.isComposing || event?.keyCode===229) return;
  const row = quickEditing.value;
  if (!row) {
    submitLine(event);
    if (!newText.value.trim()) resetQuick();
    return;
  }
  const s = song.value;
  const text = quickDraft.value.trim();
  if (!text) return toast(t('请输入歌词'),'warn');
  if (!s || !lyrics.value.some(l => l.ev===row.ev && l.text===row.text))
    return toast(t('歌词已变化，请重新选择'), 'warn');
  if (text !== row.text) {
    const before = captureLyrics(s);
    row.ev.text = text;
    row.ev.enc = 'utf8';
    markLyricsChanged(s,before);
  }
  resetQuick();
}
function quickStep(dir) {
  const row = lyrics.value[quickIndex.value+dir];
  if (row) seekLyric(row.tick);
}
function escapeLane() {
  if (replaceOpen.value) replaceOpen.value=false;
  else if (props.slim && (quickEditing.value || quickAdd.value)) resetQuick();
  else emit(props.expanded?'expand':'close');
}
function focusSelection() {
  quickAdd.value = true;
  quickEditing.value = null;
  addTarget.value = 'selection';
  quickFocus();
}
defineExpose({ focusSelection });
function chooseAll(on) {
  chosen.value = new Set(on ? lyrics.value.map(row => row.ev) : []);
}
function toggleChecked(ev, checked) {
  if (checked) chosen.value.add(ev);
  else chosen.value.delete(ev);
}
const toSend = computed(() => selectionForSinger(lyrics.value, chosen.value, range.value));
function sendToSinger() {
  if (!props.active || !toSend.value.selectedRows.length || !song.value) return;
  const result = sendLyricsToSinger(singer, { song: song.value, ...toSend.value, melodyIndex: melody.value });
  if (!result.ok) return toast(result.error, 'warn');
  app.setView('singer');
  toast(t('已送到调教') + ' · ' + result.noteCount + t(' 个音符'), 'ok');
}

function submitLine(event) {
  if (event?.isComposing) return;
  if (addTarget.value === 'cursor') addLyric();
  else attachSelection();
}
function exportFormat(event) {
  const format = event.target.value;
  event.target.value = '';
  if (format === 'lrc') exportLrc();
  else if (format === 'srt') exportSrt();
  else if (format === 'txt') exportTxt();
}

function fmtTickTime(tick, song) {
  const sec = song && song.baseSec ? song.baseSec(tick) : (tick / ((song && song.tpb) || 480)) * (60 / ((song && song.initialBpm) || 120));
  // 先取整到总毫秒再拆分，避免浮点误差（如 4.999995）导致秒/毫秒越界（显示 00:04.1000）
  const totalMs = Math.round(sec * 1000);
  const m = Math.floor(totalMs / 60000), ss = Math.floor((totalMs % 60000) / 1000), ms = totalMs % 1000;
  return String(m).padStart(2, '0') + ':' + String(ss).padStart(2, '0') + '.' + String(ms).padStart(3, '0');
}
function parseTimecodeToTick(str, song) {
  str = String(str || '').trim();
  if (!song) return NaN;
  let sec = NaN;
  const m = str.match(/^(?:(\d+):)?(\d{1,2})(?:[.:](\d{1,3}))?$/);
  if (m) {
    sec = (parseInt(m[1] || '0', 10) * 60 + parseInt(m[2], 10));
    if (m[3]) sec += parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) / 1000;
  } else sec = parseFloat(str);
  if (!isFinite(sec) || sec < 0) return NaN;
  return song.secToTick ? Math.round(song.secToTick(sec)) : Math.round(sec * (song.tpb || 480) * (song.initialBpm || 120) / 60);
}
const song = computed(() => (currentSong.value && currentSong.value.song) || null);
const lyrics = computed(() => (song.value ? collectLyrics(song.value) : []));
const curIdx = ref(-1);
const range = computed(() => workbenchRange(song.value, app.practice));
const lyricTrack = ref(0), melody = ref(0), offsetMs = ref(0);
const undoTiming = ref(null);
const timingOpen = ref(false);
const timingMode = ref('align');
const trackList = computed(() => (song.value?.tracks || []).map((tr,i) => ({
  index:i, label:(i+1)+' · '+(tr.name || t('音轨')), count:(tr.events || []).filter(e => e.type === 'lyric').length,
  pitched:!tr.isDrum && tr.notes?.length > 0,
})));
watch(song, () => {
  const list = trackList.value;
  lyricTrack.value = list.find(x => x.count)?.index ?? 0;
  melody.value = list.find(x => x.pitched && x.count)?.index ?? list.find(x => x.pitched)?.index ?? 0;
  undoTiming.value = null;
  timingOpen.value = false;
  offsetMs.value = 0;
  curIdx.value = -1;
}, {immediate:true});
const onsets = computed(() => lyricOnsets(song.value?.tracks[melody.value]));
const timingPlan = computed(() => {
  const s = song.value;
  if (!s || !timingOpen.value) return null;
  return planLyrics(s,s.tracks[lyricTrack.value],onsets.value,timingMode.value,Number(offsetMs.value));
});
function seekLyric(tick) {
  if (app.practice && (tick < app.practice.start || tick >= app.practice.end)) app.clearPracticeLoop();
  const s = song.value;
  const to = lyrics.value.find(row => row.tick > tick)?.tick ?? s.totalTicks;
  setWorkbenchRange(s, { from: tick, to });
  app.seekSec(s.baseSec(tick));
  updateHighlight();
}
function nextIssue(list) {
  if (!list.length) return;
  const tick = song.value.secToTick(app.curSec);
  seekLyric(list.find(at => at > tick + .5) ?? list[0]);
}
function applyTiming() {
  const before = captureLyrics(song.value);
  const track = song.value?.tracks[lyricTrack.value];
  if (!track || !timingPlan.value?.changes.size) return;
  const count = timingPlan.value.changes.size;
  if ([...timingPlan.value.changes.values()].some(items => items.some(row => row.tick > 0x0fffffff)))
    return toast(t('时间码格式无效'), 'warn');
  const undo = rewriteLyrics(track,timingPlan.value.changes);
  undoTiming.value = () => song.value?.tracks.includes(track) && undo();
  markLyricsChanged(song.value,before);
  offsetMs.value = 0;
  timingOpen.value = false;
  toast(t('已处理 ') + count + t(' 句歌词'),'ok');
}
function restoreTiming() {
  const before = captureLyrics(song.value);
  if (!undoTiming.value?.()) toast(t('歌词已变化，无法撤销此次对齐'), 'warn');
  else markLyricsChanged(song.value,before);
  undoTiming.value = null;
}
const fontSz = ref(15);
const karaoke = ref(true);
const lyrColor = ref('');
const lyrOutline = ref(false);
const lyrShadow = ref(false);
const newText = ref('');
const addInput = ref(null);
const tlEl = ref(null);
const replaceOpen = ref(false);
const repFrom = ref('');
const repTo = ref('');

/** 空态里的「添加第一句歌词」：把焦点送到输入框，而不是再占一个弹窗。 */
function focusAdd() {
  try { addInput.value?.focus(); } catch (e) {}
}

function cssVar(name, fb) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fb;
  } catch (e) { return fb; }
}

/* ---------------- 卡拉OK高亮 ---------------- */
function updateHighlight() {
  const s = song.value;
  if (!s) return;
  const tick = state.playing ? getPlayer()?.currentTick() : s.secToTick(state.curSec);
  const lyr = lyrics.value;
  let lo = 0, hi = lyr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lyr[mid].tick <= tick) lo = mid+1;
    else hi = mid;
  }
  const idx = lo-1;
  if (idx === curIdx.value) return;
  curIdx.value = idx;
  // 自动滚动到当前歌词
  if (idx >= 0 && karaoke.value && !props.slim) {
    const sc = lyrList.value;
    if (sc && !sc.contains(document.activeElement)) {
      const row = sc.querySelector('.lyr-row[data-idx="' + idx + '"]');
      if (row) {
        const r = row.getBoundingClientRect(), sR = sc.getBoundingClientRect();
        if (r.top < sR.top || r.bottom > sR.bottom) row.scrollIntoView({ block: 'nearest' });
      }
    }
  }
}

/* ---------------- 编辑 ---------------- */
function saveLyric(i) {
  const before = captureLyrics(song.value);
  const s = song.value, lyr = lyrics.value;
  if (!s || !lyr[i]) return;
  const row = lyrList.value?.querySelector('.lyr-row[data-idx="' + i + '"]');
  if (!row) return;
  const text = (row.querySelector('.ly-text').value || '').trim();
  // A displayed millisecond can span several MIDI ticks. Text-only edits
  // must retain the original tick, including high-resolution and SMPTE files.
  const time = row.querySelector('.ly-time').value;
  const tick = time === fmtTickTime(lyr[i].tick, s) ? lyr[i].tick : parseTimecodeToTick(time, s);
  if (!Number.isSafeInteger(tick) || tick > 0x0fffffff) { toast(t('时间码格式无效'), 'warn'); return; }
  const e = lyr[i].ev;
  if (!text) return toast(t('请输入歌词'),'warn');
  if (e && (e.text !== text || e.tick !== tick)) {
    if (e.text !== text) { e.text = text; e.enc = 'utf8'; }
    if (e.tick !== tick) {
      e.tick = tick;
      s.tracks.find(tr => tr.events?.includes(e))?.events.sort((a,b) => a.tick-b.tick);
    }
    markLyricsChanged(s,before);
  }
  toast(t('歌词已保存'), 'ok');
}
function delLyric(i) {
  const before = captureLyrics(song.value);
  const s = song.value, lyr = lyrics.value;
  if (!s || !lyr[i]) return;
  const ev = lyr[i].ev;
  for (const tr of s.tracks) if (tr.events) {
    const idx = tr.events.indexOf(ev);
    if (idx >= 0) { tr.events.splice(idx, 1); markLyricsChanged(s,before); break; }
  }
  toast(t('歌词已删除'), 'ok');
}
function addLyric() {
  const before = captureLyrics(song.value);
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI 文件'), 'warn'); return; }
  const text = newText.value.trim();
  if (!text) { toast(t('请输入歌词'), 'warn'); return; }
  const p = getPlayer();
  const tick = Math.max(0, Math.round(state.playing && p?.song ? p.currentTick() : s.secToTick(app.curSec || 0)));
  const tr = s.tracks[lyricTrack.value];
  if (!tr) return;
  let start = tick;
  for (const at of onsets.value) {
    if (at > tick) break;
    start = at;
  }
  (tr.events ||= []).push({ tick:start, type:'lyric', text, enc:'utf8' });
  tr.events.sort((a,b) => a.tick-b.tick);
  markLyricsChanged(s,before);
  newText.value = '';
  toast(t('已添加歌词'), 'ok');
}
function importText() {
  const original = song.value;
  const destination = original?.tracks[lyricTrack.value];
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.txt,.lrc';
  inp.onchange = () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      const s = song.value;
      if (!s) return;
      const u8 = new Uint8Array(r.result);
      // 编码自动判定（UTF-8 / Shift-JIS / GBK）：日文 LRC 多是 Shift-JIS、国内多是 GBK，
      // 写死 UTF-8 会整篇乱码；只试 SJIS 又会把 GBK 解成半角片假名（规则见 core/text_decode.js）
      const text = decodeTextBytes(u8).text;
      if (original !== s || !s.tracks.includes(destination)) return;
      let incoming = parseTimedLyrics(text,s);
      if (!incoming.length && /\.txt$/i.test(f.name)) {
        const lines = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
        incoming = placePlainLyrics(lines,onsets.value);
        if (!incoming) return toast(t('旋律起音不足，未导入文本'), 'warn');
      }
      if (incoming.some(e => !Number.isSafeInteger(e.tick) || e.tick < 0 || e.tick > 0x0fffffff))
        return toast(t('时间码格式无效'), 'warn');
      const before = captureLyrics(s);
      const added = incoming.length;
      if (added) destination.events = (destination.events || []).concat(incoming).sort((a,b) => a.tick-b.tick);
      if (added) markLyricsChanged(s,before);
      toast(added ? t('已导入 ') + added + t(' 句歌词') : t('未找到可识别的歌词行'), added ? 'ok' : 'warn');
    };
    r.readAsArrayBuffer(f);
  };
  inp.click();
}
/* ---------------- 同名 .lrc 自动加载 ---------------- */
// 打开歌曲时探测同目录同名 .lrc；曲目本身无歌词事件时自动导入（每会话每曲只试一次）
const sidecarTried = new WeakSet();
async function tryAutoLoadSidecar() {
  const s = song.value;
  const cs = currentSong.value;
  if (!s || !cs) return;
  const fp = (cs.meta && cs.meta.fp) || '';
  if (!fp || sidecarTried.has(s)) return;
  sidecarTried.add(s);
  try {
    const hasLyric = s.tracks.some(tr => (tr.events || []).some(e => e.type === 'lyric' && e.text && e.text.trim()));
    if (hasLyric) return;
    const bridge = window.fuBridge;
    if (!bridge || !bridge.readSidecarLyrics) return;
    const r = await bridge.readSidecarLyrics(fp);
    if (!r || !r.ok || !r.b64) return;
    const u8 = Uint8Array.from(atob(r.b64), c => c.charCodeAt(0));
    const text = decodeTextBytes(u8).text;
    if (!props.active || s !== song.value) { sidecarTried.delete(s); return; }
    if (lyrics.value.length || !s.tracks[0]) return;
    const rows = parseTimedLyrics(text,s);
    const before = captureLyrics(s);
    const added = rows.length;
    if (added) s.tracks[0].events = (s.tracks[0].events || []).concat(rows).sort((a,b) => a.tick-b.tick);
    if (added) markLyricsChanged(s,before);
    if (added) toast(t('已自动加载同名歌词 ') + added + t(' 句'), 'ok');
  } catch (e) {}
}
function exportLrc() {
  const s = song.value;
  if (!s || !lyrics.value.length) { toast(t('暂无歌词'), 'warn'); return; }
  const lines = lyrics.value.map(l => '[' + fmtTickTime(l.tick,s) + ']' + l.text);
  // 带 BOM 的 UTF-8：记事本、车载机、老播放器不看 charset 声明，BOM 是唯一能让它们认 UTF-8 的标记
  const blob = new Blob([withBom('[ti:' + s.name + ']\n' + lines.join('\n'))], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.download = s.name + '.lrc';
  a.href = URL.createObjectURL(blob);
  a.click();
  URL.revokeObjectURL(a.href);
  toast(t('已导出 LRC'), 'ok');
}

function exportSrt() {
  const s = song.value;
  if (!s || !lyrics.value.length) { toast(t('暂无歌词'), 'warn'); return; }
  const blob = new Blob([withBom(formatSubtitles(lyrics.value, s))], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.download = s.name + '.srt'; a.href = URL.createObjectURL(blob); a.click();
  URL.revokeObjectURL(a.href);
  toast(t('已导出 SRT'), 'ok');
}
function exportTxt() {
  const s = song.value;
  if (!s || !lyrics.value.length) { toast(t('暂无歌词'), 'warn'); return; }
  const lines = lyrics.value.map(l => l.text);
  const blob = new Blob([withBom(lines.join('\n'))], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.download = s.name + '.txt'; a.href = URL.createObjectURL(blob); a.click();
  URL.revokeObjectURL(a.href);
  toast(t('已导出 TXT'), 'ok');
}
/* ---------------- 批量替换 ---------------- */
function openReplace() {
  repFrom.value = '';
  repTo.value = '';
  replaceOpen.value = true;
}
function doBatchReplace() {
  const before = captureLyrics(song.value);
  const from = repFrom.value;
  if (!from) { toast(t('请输入查找内容'), 'warn'); return; }
  const s = song.value;
  if (!s) return;
  const to = repTo.value || '';
  let count = 0;
  for (const tr of s.tracks) for (const e of tr.events || []) {
    if (e.type === 'lyric' && e.text) { const n = e.text.split(from).join(to); if (n !== e.text) { e.text = n; e.enc = 'utf8'; count++; } }
  }
  replaceOpen.value = false;
  if (count) markLyricsChanged(s,before);
  toast(count ? t('已替换 ') + count + t(' 处') : t('未找到匹配内容'), count ? 'ok' : 'warn');
}
function attachSelection() {
  const before = captureLyrics(song.value);
  const s = song.value, tr = s?.tracks[lyricTrack.value];
  if (!s || !tr || !range.value) return;
  const notes = rangeNotes(s.tracks[melody.value], range.value);
  const result = addSelectedLyrics(tr, notes, newText.value, addTarget.value === 'repeat');
  if (result.error) return toast(t(result.error), 'warn');
  undoTiming.value = () => s.tracks.includes(tr) && result.undo();
  markLyricsChanged(s,before);
  newText.value = '';
  toast(t('已添加歌词'), 'ok');
}

/* ---------------- 时间轴 ---------------- */
// 静态层（小节线 / 音符密度 / 歌词标记 / 图例）预渲染到离屏画布并缓存，每帧只贴一次图 + 画播放游标。
// 原实现每帧都重建「全曲音符数组」并逐个 fillRect（大 MIDI 9 万+ 音符 → 每帧 9 万次绘制 + 9 万元素分配），
// 是本页卡顿的根因。
let _tlCache = { key: '', cv: null };
function buildTimelineCache(s, w, h, dpr) {
  const off = document.createElement('canvas');
  off.width = Math.round(w * dpr); off.height = Math.round(h * dpr);
  const ctx = off.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = cssVar('--surface-soft', 'rgba(10,10,10,0.03)'); ctx.fillRect(0, 0, w, h);
  const total = s.totalTicks || 1, tpb = s.tpb || 480;
  // 小节线（合并成一条 path 一次 stroke，避免每根线一次绘制调用）
  ctx.strokeStyle = cssVar('--hairline', 'rgba(10,10,10,0.06)'); ctx.lineWidth = 1;
  ctx.beginPath();
  for (let tk = 0; tk <= total; tk += tpb) {
    const x = Math.round(tk / total * w);
    ctx.moveTo(x, 0); ctx.lineTo(x, h);
  }
  ctx.stroke();
  // 音符密度（半透明蓝）
  const laneTop = 0, laneH = Math.round(h * .47);
  let mn = 127, mx = 0, cnt = 0;
  for (const tr of s.tracks) for (const n of tr.notes || []) { if (n.midi < mn) mn = n.midi; if (n.midi > mx) mx = n.midi; cnt++; }
  if (cnt) {
    const range = Math.max(1, mx - mn);
    ctx.fillStyle = 'rgba(20,86,240,0.22)';
    for (const tr of s.tracks) for (const n of tr.notes || []) {
      const x1 = Math.round(n.start / total * w), x2 = Math.round(n.end / total * w);
      const y = laneTop + (1 - (n.midi - mn) / range) * (laneH - 8) + 4;
      if (x2 > x1) ctx.fillRect(x1, y, Math.max(1, x2 - x1), 2);
    }
  }
  // 歌词标记
  const lyr = lyrics.value;
  if (lyr.length) {
    ctx.fillStyle = themeColor('--playhead', '#ff5530');
    for (const l of lyr) {
      const x = Math.round(l.tick / total * w);
      if (x >= 0 && x <= w) {
        ctx.fillRect(x, laneH+1, 2, h - laneH - 2);
        const room = Math.round((l.endTick-l.tick) / total*w)-4;
        if (room >= 18 && h>=32) {
          ctx.font='11px system-ui';
          ctx.textBaseline='middle';
          ctx.fillText(l.text.slice(0,Math.floor(room/11)), x+4, (laneH+h)/2, room);
        }
      }
    }
  }
  return off;
}
function drawTimeline() {
  const cv = tlEl.value, s = song.value;
  if (!props.active || props.slim || !cv || !s) return;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  // 只在尺寸真变化时改 canvas 尺寸（给 width 赋值会重置画布，代价很高）
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const key = pw + ':' + ph + ':' + (s.studioRev || 0);
  if (!_tlCache.cv || _tlCache.key !== key) _tlCache = { key, cv: buildTimelineCache(s, w, h, dpr) };
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(_tlCache.cv, 0, 0, w, h);
  if (range.value) {
    const scale = w / Math.max(1, s.totalTicks);
    ctx.fillStyle = cssVar('--accent', '#4090ff');
    ctx.globalAlpha = .16;
    ctx.fillRect(range.value.from * scale, 0, (range.value.to - range.value.from) * scale, h);
    ctx.globalAlpha = 1;
  }
  if (drag?.row && drag.moved) {
    const scale=w/Math.max(1,s.totalTicks);
    ctx.fillStyle=cssVar('--accent','#4090ff');
    ctx.globalAlpha=.19;
    ctx.fillRect(drag.start*scale,h*.45,(drag.tick-drag.start)*scale,h*.55);
    ctx.globalAlpha=1;
    ctx.fillRect(Math.round(drag.tick*scale)-2,h*.45,4,h*.55);
  }
  ctx.fillStyle = cssVar('--ink', '#7088a0');
  const tick = drag?.tick ?? (state.playing ? getPlayer()?.currentTick() : s.secToTick(state.curSec || 0));
  if (Number.isFinite(tick)) ctx.fillRect(Math.round(tick/Math.max(1,s.totalTicks)*w)-.5,0,1.5,h);
}

let drag = null;
const preview = ref('');
function timelinePosition(e) {
  const bounds = tlEl.value.getBoundingClientRect();
  return Math.max(0,Math.min(song.value.totalTicks,Math.round((e.clientX - bounds.left) * song.value.totalTicks / bounds.width)));
}
function startDrag(e) {
  const s = song.value;
  if (!s?.totalTicks || !props.active || props.slim || drag) return false;
  tlEl.value.focus({preventScroll:true});
  const tick = timelinePosition(e);
  const box = tlEl.value.getBoundingClientRect();
  let best = 8 * s.totalTicks / box.width;
  let row = null;
  if (e.clientY >= box.top + box.height * .45) {
    for (const item of lyrics.value) {
      const distance = Math.abs(item.tick-tick);
      if (distance <= best) { row = item; best = distance; }
    }
  }
  drag = { song:s, id:e.pointerId, x:e.clientX, row, tick, moved:false, start:row?.tick };
  trackDrag(e);
  return drag;
}
function trackDrag(e) {
  if (drag?.id !== e.pointerId || drag.song !== song.value) return;
  if (Math.abs(e.clientX-drag.x)>3) drag.moved = true;
  drag.tick = !drag.moved && drag.row ? drag.start : timelinePosition(e);
  preview.value = fmtTickTime(drag.tick,song.value) + (drag.row ? ' · '+drag.row.text : '');
  drawTimeline();
}
function finishDrag(e) {
  if (drag?.id !== e.pointerId) return;
  trackDrag(e);
  const { row, tick, moved, song:s, start } = drag;
  clearDrag();
  if (s !== song.value) return;
  if (row && moved) {
    if (tick===start || row.ev.tick!==start || row.ev.text.trim()!==row.text ||
        !lyrics.value.some(item=>item.ev===row.ev)) return;
    const before = captureLyrics(s);
    if (moveLyric(s,row.ev,tick)) markLyricsChanged(s,before);
  }
  seekLyric(tick);
}
function clearDrag() {
  drag = null;
  preview.value = '';
  drawTimeline();
}
const positionGesture=pointerDrag({start:startDrag,move:trackDrag,tap:finishDrag,commit:finishDrag,cancel:clearDrag});
function cancelDrag(){positionGesture.cancel('route');}
let resize;
let raf = 0;
function stopLoop() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
}
function loop() {
  raf = 0;
  if (!props.active) return;
  updateHighlight();
  drawTimeline();
  if (state.playing) raf = requestAnimationFrame(loop);
}
function refresh() {
  if (props.active && !raf) raf = requestAnimationFrame(loop);
}
watch([song, lyrics, () => props.slim, () => props.expanded, () => song.value?.studioRev], () => {
  cancelDrag();
  _tlCache.cv = null;
  const present = new Set(lyrics.value.map(l => l.ev));
  if ([...chosen.value].some(ev => !present.has(ev)))
    chosen.value = new Set([...chosen.value].filter(ev => present.has(ev)));
  nextTick(refresh);
});
watch([song, () => props.active], ([s, active]) => {
  if (!active) { stopLoop(); cancelDrag(); replaceOpen.value = false; return; }
  if (s) void tryAutoLoadSidecar();
  nextTick(refresh);
}, { immediate:true });
watch([() => state.curSec, () => state.playing, karaoke, range], refresh);
watch(() => props.slim, () => {
  _tlCache.cv = null;
  if (props.active && !props.slim) nextTick(() => { curIdx.value = -1; refresh(); });
});
watch(song, () => {
  newText.value = '';
  resetQuick();
  repFrom.value = repTo.value = '';
  replaceOpen.value = false;
  addTarget.value = 'cursor';
  chosen.value.clear();
  cancelDrag();
});
onMounted(() => {
  resize = new ResizeObserver(refresh);
  if (tlEl.value) resize.observe(tlEl.value);
  refresh();
});
onDeactivated(cancelDrag);
onBeforeUnmount(() => { cancelDrag(); stopLoop(); resize?.disconnect(); });
</script>

<template>
  <div class="lyrics-view" :class="{compact:!expanded, minimal:slim, more:showTools || timingOpen || showStyle}" @keydown.esc.stop="escapeLane">
    <div v-if="slim" class="ly-strip" data-lyrics-compact>
      <button class="btn sm ghost ly-more" :title="t('展开歌词列表')" :aria-label="t('展开歌词列表')" @click="emit('enlarge')">
        <Icon name="lyrics" :size="15"/><span>{{ t('歌词') }}</span><small v-if="lyrics.length">{{ lyrics.length }}</small>
      </button>
      <template v-if="!quickWriting">
        <button class="btn sm ghost ly-prev" :disabled="quickIndex===0" :title="t('上一句')" @click="quickStep(-1)"><Icon name="prev" :size="13"/></button>
        <button class="ly-stamp" :title="t('定位')" @click="seekLyric(quickRow.tick)">{{ fmtTickTime(quickRow.tick, song) }}</button>
        <button class="ly-line" :title="t('编辑当前歌词')" :style="{color:lyrColor || 'var(--accent)'}" @click="writeQuick(quickRow)">
          {{ quickRow.text }}
        </button>
        <button class="btn sm ghost ly-next" :disabled="quickIndex>=lyrics.length-1" :title="t('下一句')" @click="quickStep(1)"><Icon name="next" :size="13"/></button>
        <button class="btn sm ly-new" :title="t('填词')" :aria-label="t('填词')" @click="writeQuick(null)"><Icon name="plus" :size="14"/><span>{{ t('填词') }}</span></button>
      </template>
      <template v-else>
        <input v-if="quickEditing" ref="quickInput" v-model="quickDraft" class="text-input"
          :aria-label="t('编辑当前歌词')" @keydown.enter="saveQuick"/>
        <template v-else>
          <input ref="quickInput" v-model="newText" class="text-input" :disabled="!song"
            :placeholder="song ? t('输入歌词') : t('请先载入 MIDI 文件')" @keydown.enter="saveQuick"/>
          <select v-model="addTarget" class="select-input" :aria-label="t('填词方式')" :disabled="!song">
            <option value="cursor">{{ t('播放位置') }}</option><option value="selection">{{ t('选区逐字') }}</option>
            <option value="repeat">{{ t('选区重复') }}</option>
          </select>
        </template>
        <button class="btn sm primary" @click="saveQuick" :disabled="!song || !(quickEditing ? quickDraft.trim() : newText.trim()) || (!quickEditing && addTarget!=='cursor' && !range)">
          {{ quickEditing ? t('保存') : t('添加') }}
        </button>
        <button v-if="quickRow" class="btn sm ghost" @click="resetQuick">{{ t('取消') }}</button>
      </template>
      <button v-if="!lyrics.length" class="btn sm ghost ly-import" :disabled="!song" @click="importText"><Icon name="import" :size="14"/>{{ t('导入文本') }}</button>
      <button class="btn sm ghost ly-chevron" :title="t('展开歌词列表')" :aria-label="t('展开歌词列表')" @click="emit('enlarge')"><Icon name="chevron" :size="14" style="transform:rotate(180deg)"/></button>
      <button class="btn sm ghost lane-size" @click="emit('expand')" :title="t('全屏校时')" :aria-label="t('全屏校时')"><Icon name="expand" :size="14"/></button>
      <button class="btn sm ghost ly-close" @click="emit('close')" :title="t('收起歌词轨')" :aria-label="t('收起歌词轨')"><Icon name="close" :size="15"/></button>
    </div>
    <div class="lyr-toolbar">
      <strong><Icon name="lyrics" :size="15"/>{{ t('歌词') }} <small>{{ lyrics.length }}</small></strong>
      <button class="btn sm ghost show-tools" :aria-pressed="showTools || timingOpen || showStyle" @click="toggleTools">
        <Icon name="sliders" :size="14"/>{{ t('工具') }}
      </button>
      <div class="lyr-actions">
        <button class="btn sm ghost" :class="{ primary: state.playing }" @click="togglePlay" :disabled="!song" :title="state.playing ? t('暂停') : t('播放')">
          <Icon :name="state.playing ? 'pause' : 'play'" :size="14" />
        </button>
        <button class="btn sm" @click="importText" :disabled="!song"><Icon name="import" :size="14" />{{ t('导入文本') }}</button>
        <button class="btn sm" :aria-pressed="timingOpen" :class="{primary:timingOpen}" @click="timingOpen=!timingOpen" :disabled="!song">{{ t('逐字对齐') }}</button>
        <button v-if="undoTiming" class="btn sm" @click="restoreTiming">{{ t('撤销歌词调整') }}</button>
        <button class="btn sm" @click="openReplace" :disabled="!lyrics.length">{{ t('批量替换') }}</button>
        <button class="btn sm" :class="{primary:showStyle}" :aria-pressed="showStyle" @click="showStyle=!showStyle">{{ t('跟唱样式') }}</button>
        <select class="select-input lyr-export" @change="exportFormat" :disabled="!lyrics.length" :aria-label="t('导出歌词')">
          <option value="" disabled selected>{{ t('导出歌词') }}</option>
          <option value="lrc">{{ t('导出 LRC') }}</option>
          <option value="srt">{{ t('导出 SRT') }}</option>
          <option value="txt">{{ t('导出 TXT') }}</option>
        </select>
      </div>
      <button class="btn sm primary lyr-send" @click="sendToSinger" :disabled="!toSend.selectedRows.length || singer.busy" :title="t('勾选歌词或选择音符后送到调教')">
        <Icon name="utau" :size="14" />{{ t('送到调教') }}<span v-if="toSend.selectedRows.length">{{ toSend.selectedRows.length }}</span>
      </button>
      <button class="btn sm ghost lane-size" :aria-pressed="expanded" @click="emit('expand')" :title="expanded ? t('返回卷帘') : t('全屏校时')">
        <Icon :name="expanded ? 'chevron' : 'expand'" :size="14"/>{{ expanded ? t('返回卷帘') : t('全屏校时') }}
      </button>
      <button class="btn sm ghost" @click="emit('close')" :title="t('收起歌词轨')" :aria-label="t('收起歌词轨')"><Icon name="close" :size="15"/></button>
    </div>
    <WorkbenchRange v-if="song" lyrics v-model:melody="melody" v-model:lyric-track="lyricTrack" />
    <div v-if="showStyle" class="lyr-timing">
      <label class="lyr-ctl"><input type="checkbox" v-model="karaoke" />{{ t('卡拉OK高亮') }}</label>
      <label class="lyr-ctl">{{ t('字号') }}<input type="number" min="12" max="40" v-model.number="fontSz" class="num-input" /></label>
      <label class="lyr-ctl">{{ t('颜色') }}<input type="color" :value="lyrColor || '#5499ff'" @input="lyrColor=$event.target.value" /></label>
      <label class="lyr-ctl"><input type="checkbox" v-model="lyrOutline" />{{ t('描边') }}</label>
      <label class="lyr-ctl"><input type="checkbox" v-model="lyrShadow" />{{ t('阴影') }}</label>
    </div>

    <div v-if="timingPlan" class="lyr-timing">
      <select v-model="timingMode" class="select-input" :aria-label="t('操作')">
        <option value="align">{{ t('逐字对齐') }}</option><option value="offset">{{ t('时间偏移') }}</option><option value="split">{{ t('逐字拆分') }}</option>
      </select>
      <label v-if="timingMode==='offset'"><input v-model.number="offsetMs" type="number" step="10" class="num-input" /> ms</label>
      <button v-if="timingPlan.skipped.length" class="btn sm" @click="nextIssue(timingPlan.skipped)">{{ t('保留原句') }} · {{ timingPlan.skipped.length }}</button>
      <button v-if="timingMode==='align'" class="btn sm" :disabled="!timingPlan.missing.length" @click="nextIssue(timingPlan.missing)">{{ t('定位无字起音') }} · {{ timingPlan.missing.length }}</button>
      <button class="btn sm primary" :disabled="!timingPlan.changes.size" @click="applyTiming">{{ t('应用') }} · {{ timingPlan.changes.size }}</button>
    </div>
    <div v-if="song" class="lyr-add">
      <label class="lyr-ctl"><input type="checkbox" :checked="lyrics.length>0 && chosen.size===lyrics.length"
        :indeterminate="chosen.size>0 && chosen.size<lyrics.length" :disabled="!lyrics.length"
        :aria-label="t('全选歌词')" :title="t('全选歌词')" @change="chooseAll($event.target.checked)" /></label>
      <input ref="addInput" v-model="newText" class="text-input" :placeholder="t('输入歌词')" @keydown.enter="submitLine" :disabled="!song" />
      <select v-model="addTarget" class="select-input" :aria-label="t('填词方式')">
        <option value="cursor">{{ t('播放位置') }}</option><option value="selection">{{ t('选区逐字') }}</option>
        <option value="repeat">{{ t('选区重复') }}</option>
      </select>
      <button class="btn sm" @click="submitLine" :disabled="!song || !newText.trim() || (addTarget!=='cursor' && !range)">
        <Icon name="plus" :size="14"/>{{ t('添加') }}
      </button>
      <button v-if="range && addTarget==='cursor'" class="btn sm" @click="attachSelection" :disabled="!newText.trim()">{{ t('添加到所选音符') }}</button>
    </div>
    <div class="lyr-position" v-show="song" >
      <canvas ref="tlEl" class="lyr-timeline" tabindex="0" :aria-label="t('点击定位，拖动歌词标记校时')"
        :title="t('点击定位，拖动歌词标记校时')" @pointerdown="positionGesture.down"></canvas>
      <output v-if="preview">{{ preview }}</output>
    </div>
    <div class="lyr-list" ref="lyrList">
      <div v-if="!song" class="lyr-empty">{{ t('请先载入 MIDI 文件') }}</div>
      <div v-else-if="!lyrics.length" class="lyr-empty">
        <span class="lyr-empty-ic"><Icon name="lyrics" :size="30" /></span>
        <b class="lyr-empty-title">{{ t('还没有歌词') }}</b>
        <div class="lyr-empty-actions">
          <button class="btn sm primary" @click="focusAdd"><Icon name="plus" :size="14" />{{ t('添加第一句歌词') }}</button>
          <button class="btn sm ghost" @click="importText"><Icon name="import" :size="14" />{{ t('导入文本') }}</button>
        </div>
      </div>
      <div v-else v-for="(l, i) in lyrics" :key="rowKey(l.ev)" class="lyr-row" :class="{ cur: karaoke && i === curIdx, picked: chosen.has(l.ev) }" :data-idx="i">
        <input type="checkbox" :checked="chosen.has(l.ev)" :aria-label="t('选择歌词')+' '+(i+1)" @change="toggleChecked(l.ev,$event.target.checked)"/>
        <button class="btn sm ghost" :title="t('定位')" @click="seekLyric(l.tick)"><Icon name="play" :size="12"/></button>
        <input class="ly-time" :aria-label="t('时间码')+' '+(i+1)" :value="fmtTickTime(l.tick, song)" @keydown.enter="!$event.isComposing && saveLyric(i)" />
        <input class="ly-text" :value="l.text" @keydown.enter="!$event.isComposing && saveLyric(i)"
               :aria-label="t('歌词')+' '+(i+1)" :style="{ fontSize: Math.max(12, Math.min(40, fontSz || 16))+'px', color: lyrColor || (i===curIdx && karaoke ? 'var(--accent)' : 'var(--ink)'), textShadow: lyrShadow ? '0 1px 4px rgba(0,0,0,.55)' : 'none', WebkitTextStroke: lyrOutline ? '0.5px var(--ink)' : 'none' }" />
        <button class="btn sm ghost" @click="saveLyric(i)">{{ t('保存') }}</button>
        <button class="btn sm ghost danger" @click="delLyric(i)">{{ t('删除') }}</button>
      </div>
    </div>

    <!-- 批量替换弹窗 -->
    <Transition name="ov">
      <div v-if="replaceOpen" class="rep-overlay" @click.self="replaceOpen = false">
      <div class="rep-card">
        <div class="rep-head">
          <b>{{ t('批量替换歌词') }}</b>
          <button class="icon-btn" @click="replaceOpen = false" :title="t('关闭')"><Icon name="plus" :size="14" style="transform:rotate(45deg)" /></button>
        </div>
        <input v-model="repFrom" class="text-input" :placeholder="t('查找')" @keydown.enter="doBatchReplace" />
        <input v-model="repTo" class="text-input" :placeholder="t('替换为')" @keydown.enter="doBatchReplace" />
        <div class="rep-actions">
          <button class="btn sm ghost" @click="replaceOpen = false">{{ t('取消') }}</button>
          <button class="btn sm primary" @click="doBatchReplace">{{ t('替换') }}</button>
        </div>
      </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.lyrics-view { height:100%; min-width:0; display:flex; flex-direction:column; gap:var(--sp-2); overflow:auto; padding:var(--sp-3) var(--sp-2); color:var(--ink); container-type:inline-size; }
.lyrics-view.compact { container-type:size; padding:6px 2px 2px; gap:var(--sp-1); }
.lyr-toolbar, .lyr-toolbar strong, .lyr-actions, .lyr-add { display:flex; align-items:center; flex:none; gap:var(--sp-2); white-space:nowrap; }
.lyr-toolbar strong { padding-inline:4px; font-size:var(--fs-md); }
.lyr-toolbar strong small { color:var(--steel); font-size:var(--fs-xs); font-variant-numeric:tabular-nums; }
.lyr-toolbar .lyr-actions { flex:1; min-width:0; overflow-x:auto; scrollbar-width:thin; }
.lyr-actions > * { flex:none; }
.lyr-toolbar .select-input, .lyr-add .select-input { width:auto; max-width:22ch; padding-block:4px; }
.lyr-timing { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); padding:var(--sp-2); background:var(--surface-soft); color:var(--text2); font-size:var(--fs-sm); max-height:28vh; overflow:auto; flex:none; }
.lyr-timing select { min-width:0; max-width:170px; }
.lyrics-view .num-input { color:var(--ink); background:var(--canvas); border-color:var(--hairline); width:78px; }
.lyrics-view .num-input:focus { border-color:var(--accent); }
.lyr-ctl { display:inline-flex; align-items:center; gap:var(--sp-2); font-size:var(--fs-sm); color:var(--steel); }
.lyr-ctl input[type=color] { width:36px; height:26px; padding:1px; border:1px solid var(--hairline); background:var(--canvas); }
.lyrics-view input[type=checkbox] { accent-color:var(--accent); margin:0; cursor:pointer; }
.lyr-add { padding-left:10px; overflow-x:auto; scrollbar-width:thin; }
.lyr-add input.text-input { min-width:110px; }
.text-input { flex:1; padding:6px 10px; font-size:var(--fs-md); background:var(--canvas); border:1px solid var(--hairline); border-radius:var(--r-md); color:var(--ink); outline:none; }
.text-input:focus { border-color:var(--accent); }
.lyr-position { position:relative; flex:none; }
.lyr-position output { pointer-events:none; position:absolute; top:2px; left:8px; max-width:90%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; padding:3px 6px; border-radius:var(--r-sm); background:var(--canvas); color:var(--ink); font-size:var(--fs-xs); }
.lyr-timeline { width:100%; height:clamp(65px,13vh,140px); box-sizing:border-box; background:var(--canvas); border:1px solid var(--hairline); border-radius:var(--r-md); display:block; cursor:crosshair; touch-action:none; }
.compact .lyr-timeline { height:clamp(28px,4vh,48px); }
.lyr-list { flex:1; min-height:92px; overflow:auto; border:1px solid var(--hairline); border-radius:var(--r-md); background:var(--canvas); }
.compact .lyr-list { min-height:44px; }
.lyr-empty { height:100%; min-height:110px; padding:10px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:var(--sp-2); text-align:center; color:var(--text3); }
.lyr-empty-ic { color:var(--accent); }
.lyr-empty-title { color:var(--text); font-size:var(--fs-md); font-weight:600; }
.lyr-empty-actions { display:flex; flex-wrap:wrap; justify-content:center; gap:var(--sp-2); }
.compact .lyr-empty { flex-direction:row; min-height:42px; padding:3px; }
.compact .lyr-empty-ic { display:none; }
.lyr-row { display:flex; gap:var(--sp-2); align-items:center; padding:5px 10px; border-bottom:1px solid var(--hairline); }
.lyr-list .lyr-row:is(:hover,:active,.cur) { transform:none; animation:none; }
.lyr-row.picked { background:color-mix(in srgb,var(--accent) 7%,transparent); }
.lyr-row.cur { background:color-mix(in srgb,var(--accent) 14%,transparent); box-shadow:inset 3px 0 var(--accent); }
.lyr-row.cur .ly-text { font-weight:700; }
.ly-time, .ly-text { padding:4px 6px; background:transparent; border:1px solid transparent; border-radius:var(--r-sm); color:var(--ink); outline:none; }
.ly-time { width:100px; font:var(--fs-xs) var(--mono); }
.ly-text { flex:1; min-width:80px; font-size:var(--fs-md); }
.ly-time:hover, .ly-text:hover { border-color:var(--hairline); }
.ly-time:focus, .ly-text:focus { border-color:var(--accent); background:var(--canvas); }
.lyrics-view.minimal { padding:0; justify-content:center; overflow:hidden; gap:0; }
.lyrics-view.minimal > :not(.ly-strip) { display:none; }
.ly-strip { display:flex; gap:var(--sp-1); align-items:center; white-space:nowrap; width:100%; min-height:36px; padding:2px 6px; box-sizing:border-box; overflow:auto hidden; scrollbar-width:thin; background:var(--surface-soft); border-radius:var(--r-md); }
.ly-strip > * { flex:none; }
.ly-strip .text-input, .ly-strip .ly-line { flex:1 1 0; min-width:64px; }
.ly-strip .select-input { width:auto; max-width:19ch; padding-block:4px; }
.ly-stamp, .ly-line { background:transparent; color:var(--steel); border:0; border-radius:var(--r-sm); padding:4px 7px; text-align:left; cursor:pointer; }
.ly-stamp { font-size:var(--fs-xs); font-variant-numeric:tabular-nums; }
.ly-line { font-weight:600; font-size:var(--fs-md); text-overflow:ellipsis; overflow:hidden; }
.ly-stamp:hover, .ly-line:hover { background:var(--canvas); }
@container (max-width:680px) {
  .ly-strip { padding-inline:2px; }
  .ly-strip .btn { padding-inline:5px; }
  .ly-strip .ly-import, .ly-strip .ly-stamp, .ly-strip small { display:none; }
  .ly-strip .select-input { max-width:12ch; }
}
@container (max-width:480px) {
  .ly-strip :is(.ly-chevron,.ly-more span,.ly-new span) { display:none; }
  .ly-strip .select-input { min-width:0; max-width:clamp(68px,22cqi,12ch); padding-inline:4px; }
  .ly-strip .text-input, .ly-strip .ly-line { min-width:0; padding-inline:4px; }
}
@container (max-width:345px) {
  .ly-strip { padding-inline:0; gap:0; }
  .ly-strip .btn { padding-inline:4px; min-width:24px; }
}
.show-tools { display:none; }
@container (max-height:210px) {
  .compact .lyr-toolbar { flex-wrap:wrap; gap:var(--sp-1); }
  .compact .lyr-toolbar strong { margin-right:auto; }
  .compact .show-tools { display:inline-flex; }
  .compact .lyr-toolbar .lyr-actions { order:1; flex-basis:100%; }
  .compact:not(.more) :is(.lyr-actions,.lyr-position) { display:none; }
  .compact:not(.more) :deep(.wb-range) { display:none; }
  .compact .lyr-row { padding-block:2px; }
  .compact .lyr-row .ly-text { padding-block:1px; }
}
@container (max-width:700px) {
  .lyr-toolbar { flex-wrap:wrap; gap:var(--sp-1); }
  .lyr-toolbar strong { margin-right:auto; }
  .lyr-toolbar .lyr-actions { order:1; flex-basis:100%; }
  .lyr-add, .lyr-row { gap:var(--sp-1); padding-inline:4px; }
  .lyr-row .btn { padding-inline:5px; }
}

/* 批量替换弹窗 */
.rep-overlay {
  position: fixed; inset: 0; z-index: 90;
  background: rgba(10, 10, 10, 0.28);
  display: flex; align-items: center; justify-content: center;
}
.rep-card {
  width: 380px; max-width: calc(100vw - 40px);
  background: var(--canvas); border: 1px solid var(--hairline);
  border-radius: var(--r-lg); box-shadow: var(--shadow-lg);
  padding: 16px; display: flex; flex-direction: column; gap: var(--sp-3);
}
.rep-head { display: flex; align-items: center; justify-content: space-between; font-size: var(--fs-lg); font-weight: 700; color: var(--ink); }
.rep-actions { display: flex; gap: var(--sp-2); justify-content: flex-end; }
</style>
