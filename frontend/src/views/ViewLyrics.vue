<script setup>
import { themeColor } from '../core/palette.js';
import { ref, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated, nextTick } from 'vue';
import Icon from '../components/Icon.vue';
import WorkbenchRange from '../components/WorkbenchRange.vue';
import { previousLyrics } from '../core/studio_checkpoints.js';
import { rememberEdit, reflectEdit } from '../core/studio_history.js';
import { addSelectedLyrics, markLyricsChanged as bumpLyrics, rangeNotes, setWorkbenchRange, workbenchRange } from '../core/workbench_range.js';
import { useAppStore } from '../stores/app';
import { lyricOnsets, parseTimedLyrics, placePlainLyrics, planLyrics, rewriteLyrics } from '../core/lyric_timing.js';
import { getPlayer } from '../audio.js';

const app = useAppStore();
const state = app;
const currentSong = computed(() => app.currentSong);
const togglePlay = () => app.togglePlay();
const toast = (m, t) => app.toast(m, t);
import { t } from '../core/i18n.js';
import { esc } from '../core/util.js';
import { decodeTextBytes, withBom } from '../core/text_decode.js';

// Save only lyric events so a text operation cannot undo unrelated MIDI edits.
function captureLyrics(s) {
  if (!s?.studioId) return null;
  return s.tracks.map(tr => [tr.uid, JSON.stringify((tr.events || []).filter(e=>e.type==='lyric'))]);
}
function markLyricsChanged(s,before) {
  bumpLyrics(s);
  if (!before) return;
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
function collectLyrics(song) {
  const items = [];
  for (const tr of song.tracks) for (const e of tr.events || []) {
    if (e.type === 'lyric' && e.text && e.text.trim()) items.push({ tick: e.tick, text: e.text.trim(), ev: e });
  }
  items.sort((a, b) => a.tick - b.tick);
  const out = [];
  const seen = new Set();
  // 仅去除「同时间码 + 同文本」的精确重复；副歌重复行（同文本不同时间）必须保留
  for (const it of items) {
    const key = it.tick + '|' + it.text;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
  }
  return out;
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
const fontSz = ref(18);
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
  if (!karaoke.value) return;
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
  if (idx >= 0) {
    const sc = document.querySelector('.lyr-list');
    if (sc) {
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
  const row = document.querySelector('.lyr-row[data-idx="' + i + '"]');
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
const sidecarTried = {};
async function tryAutoLoadSidecar() {
  const s = song.value;
  const cs = currentSong.value;
  if (!s || !cs) return;
  const fp = (cs.meta && cs.meta.fp) || '';
  if (!fp || sidecarTried[cs.id]) return;
  sidecarTried[cs.id] = true;
  try {
    const hasLyric = s.tracks.some(tr => (tr.events || []).some(e => e.type === 'lyric' && e.text && e.text.trim()));
    if (hasLyric) return;
    const bridge = window.fuBridge;
    if (!bridge || !bridge.readSidecarLyrics) return;
    const r = await bridge.readSidecarLyrics(fp);
    if (!r || !r.ok || !r.b64) return;
    const u8 = Uint8Array.from(atob(r.b64), c => c.charCodeAt(0));
    const text = decodeTextBytes(u8).text;
    if (s !== song.value || lyrics.value.length || !s.tracks[0]) return;
    const rows = parseTimedLyrics(text,s);
    const before = captureLyrics(s);
    const added = rows.length;
    if (added) s.tracks[0].events = (s.tracks[0].events || []).concat(rows).sort((a,b) => a.tick-b.tick);
    if (added) markLyricsChanged(s,before);
    if (added) toast(t('已自动加载同名歌词 ') + added + t(' 句'), 'ok');
  } catch (e) {}
}
watch(() => currentSong.value && currentSong.value.id, () => { setTimeout(tryAutoLoadSidecar, 400); });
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
  const lines = lyrics.value.map((l, i) => {
    const t0 = Math.round(s.baseSec(l.tick) * 1000);
    const t1 = i + 1 < lyrics.value.length ? Math.round(s.baseSec(lyrics.value[i + 1].tick) * 1000) : Math.min(s.totalSec * 1000, t0 + 3000);
    const fmt = ms => {
      const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), ss = Math.floor((ms % 60000) / 1000), f = ms % 1000;
      return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(ss).padStart(2, '0') + ',' + String(f).padStart(3, '0');
    };
    return (i + 1) + '\n' + fmt(t0) + ' --> ' + fmt(t1) + '\n' + l.text + '\n';
  });
  const blob = new Blob([withBom(lines.join('\n'))], { type: 'text/plain;charset=utf-8' });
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
  const result = addSelectedLyrics(tr, notes, newText.value);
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
function tlKey(s) {
  let n = 0;
  for (const tr of s.tracks) n += (tr.notes || []).length;
  return (s.studioRev || 0) + '|' + s.totalTicks + '|' + n + '|' + lyrics.value.map(l => l.tick).join(',');
}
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
  const laneTop = 0, laneH = Math.round(h * 0.62);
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
      if (x >= 0 && x <= w) ctx.fillRect(x, laneTop + laneH + 8, 2, h - laneH - 16);
    }
  }
  // 图例
  ctx.fillStyle = cssVar('--slate', 'rgba(10,10,10,0.55)'); ctx.font = '10px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(t('蓝：音符 · 橙：歌词 · 竖线：播放位置'), 6, h - 16);
  return off;
}
function drawTimeline() {
  const cv = tlEl.value, s = song.value;
  if (!cv || !s) return;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  // 只在尺寸真变化时改 canvas 尺寸（给 width 赋值会重置画布，代价很高）
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const key = tlKey(s);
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
  // 播放游标
  ctx.fillStyle = cssVar('--ink', 'rgba(10,10,10,0.75)');
  if (state.playing) {
    const p = getPlayer();
    if (p && p.song) {
      const x = Math.round(p.currentTick() / (s.totalTicks || 1) * w);
      ctx.fillRect(x - 0.5, 0, 1.5, h);
    }
  }
}

let raf = 0;
function startLoop() { if (!raf) raf = requestAnimationFrame(loop); }
function stopLoop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }
// 高刷屏 rAF 可达 300fps：歌词高亮与时间轴限流到 ~60fps（视觉无差别，省 5 倍无谓工作）
const MIN_FRAME_MS = 15;
let lastPaint = 0;
function loop(ts) {
  const now = ts || performance.now();
  if (now - lastPaint >= MIN_FRAME_MS) {
    lastPaint = now;
    updateHighlight();
    if (tlEl.value) drawTimeline();
  }
  raf = requestAnimationFrame(loop);
}

watch(song, () => { _tlCache.cv = null; nextTick(() => drawTimeline()); });
onMounted(() => { startLoop(); tryAutoLoadSidecar(); });
// KeepAlive 保活期间停掉循环：否则离开本页后仍在每帧刷新高亮与时间轴，拖累整个应用
onActivated(() => { nextTick(() => drawTimeline()); startLoop(); });
onDeactivated(stopLoop);
onBeforeUnmount(stopLoop);
</script>

<template>
  <div class="page lyrics-view">
    <div class="page-head">
      <span class="page-ic"><Icon name="lyrics" :size="20" /></span>
      <div>
        <div class="page-title">{{ t('歌词') }}</div>
        <div class="page-sub">{{ t('边听 MIDI 边添加 / 编辑歌词 · 同步滚动') }}</div>
      </div>
    </div>

    <WorkbenchRange v-if="song" lyrics v-model:melody="melody" v-model:lyric-track="lyricTrack" />
    <div class="lyr-toolbar">
      <button class="btn sm" :class="{ primary: state.playing }" @click="togglePlay">
        <Icon :name="state.playing ? 'pause' : 'play'" :size="14" />{{ state.playing ? t('暂停') : t('播放') }}
      </button>
      <button class="btn sm" @click="addLyric" :disabled="!song"><Icon name="plus" :size="14" />{{ t('添加歌词') }}</button>
      <button class="btn sm" @click="openReplace" :disabled="!lyrics.length"><Icon name="edit" :size="14" />{{ t('批量替换') }}</button>
      <button class="btn sm" @click="attachSelection" :disabled="!range || !newText.trim()" :title="t('在编辑视图中选中音符后可为其添加歌词')"><Icon name="cursor" :size="14" />{{ t('添加到所选音符') }}</button>
      <button class="btn sm" @click="importText" :disabled="!song"><Icon name="import" :size="14" />{{ t('导入文本') }}</button>
      <button class="btn sm" @click="exportLrc" :disabled="!lyrics.length"><Icon name="save" :size="14" />{{ t('导出 LRC') }}</button>
      <button class="btn sm" @click="exportSrt" :disabled="!lyrics.length"><Icon name="save" :size="14" />{{ t('导出 SRT') }}</button>
      <button class="btn sm" @click="exportTxt" :disabled="!lyrics.length"><Icon name="save" :size="14" />{{ t('导出 TXT') }}</button>
      <button class="btn sm" :class="{primary:timingOpen}" @click="timingOpen=!timingOpen" :disabled="!song">{{ t('逐字对齐') }}</button>
      <button v-if="undoTiming" class="btn sm" @click="restoreTiming">{{ t('撤销歌词调整') }}</button>
      <span class="sep"></span>
      <label class="lyr-ctl">{{ t('字号') }}<input type="number" min="12" max="40" v-model.number="fontSz" class="num-input" style="width:56px" /></label>
      <label class="lyr-ctl">{{ t('颜色') }}<input type="color" v-model="lyrColor" style="width:36px;height:26px;padding:1px;border:1px solid var(--hairline);background:var(--canvas)" /></label>
      <label class="lyr-ctl"><input type="checkbox" v-model="lyrOutline" /> {{ t('描边') }}</label>
      <label class="lyr-ctl"><input type="checkbox" v-model="lyrShadow" /> {{ t('阴影') }}</label>
      <label class="lyr-ctl"><input type="checkbox" v-model="karaoke" /> {{ t('卡拉OK高亮') }}</label>
      <span style="flex:1"></span>
      <span class="lyr-status">{{ song ? (t('共 ') + lyrics.length + t(' 句')) : '' }}</span>
    </div>

    <div v-if="timingPlan" class="lyr-timing">
      <select v-model="timingMode" class="select-input" :aria-label="t('操作')">
        <option value="align">{{ t('逐字对齐') }}</option><option value="offset">{{ t('时间偏移') }}</option><option value="split">{{ t('逐字拆分') }}</option>
      </select>
      <label v-if="timingMode==='offset'"><input v-model.number="offsetMs" type="number" step="10" class="num-input" /> ms</label>
      <button v-if="timingPlan.skipped.length" class="btn sm" @click="nextIssue(timingPlan.skipped)">{{ t('保留原句') }} · {{ timingPlan.skipped.length }}</button>
      <button v-if="timingMode==='align'" class="btn sm" :disabled="!timingPlan.missing.length" @click="nextIssue(timingPlan.missing)">{{ t('定位无字起音') }} · {{ timingPlan.missing.length }}</button>
      <button class="btn sm primary" :disabled="!timingPlan.changes.size" @click="applyTiming">{{ t('应用') }} · {{ timingPlan.changes.size }}</button>
      <small v-if="timingMode==='align'">{{ t('每个起音对应一字，和弦只计一次。音符不足时保留原句，拖腔可能无需补字。') }}</small>
    </div>
    <div class="lyr-add">
      <input ref="addInput" v-model="newText" class="text-input" :placeholder="t('输入歌词，回车在当前播放位置添加')" @keydown.enter="addLyric" :disabled="!song" />
      <button class="btn sm" @click="addLyric" :disabled="!song">{{ t('添加') }}</button>
    </div>

    <canvas ref="tlEl" class="lyr-timeline" :style="{ height: '150px' }"></canvas>

    <div class="lyr-list">
      <div v-if="!song" class="lyr-empty">{{ t('请先载入 MIDI 文件') }}</div>
      <div v-else-if="!lyrics.length" class="lyr-empty">
        <span class="lyr-empty-ic"><Icon name="lyrics" :size="30" /></span>
        <b class="lyr-empty-title">{{ t('还没有歌词') }}</b>
        <p class="lyr-empty-hint">{{ t('在上方输入框写一句歌词回车即可添加；也可以把 LRC / TXT 文本文件导入进来。') }}</p>
        <div class="lyr-empty-actions">
          <button class="btn sm primary" @click="focusAdd"><Icon name="plus" :size="14" />{{ t('添加第一句歌词') }}</button>
          <button class="btn sm ghost" @click="importText"><Icon name="import" :size="14" />{{ t('导入文本') }}</button>
        </div>
      </div>
      <div v-else v-for="(l, i) in lyrics" :key="i" class="lyr-row" :class="{ cur: karaoke && i === curIdx }" :data-idx="i">
        <button class="btn sm ghost" :title="t('定位')" @click="seekLyric(l.tick)">▶</button>
        <input class="ly-time"  :value="fmtTickTime(l.tick, song)" @keydown.enter="saveLyric(i)" />
        <input class="ly-text" :value="l.text" @keydown.enter="saveLyric(i)"
               :style="{ color: lyrColor || 'var(--ink)', textShadow: lyrShadow ? '0 1px 4px rgba(0,0,0,.55)' : 'none', WebkitTextStroke: lyrOutline ? '0.5px var(--ink)' : 'none' }" />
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
.lyrics-view { display: flex; flex-direction: column; height: 100%; width:100%; min-width:0; overflow:auto; padding: var(--page-pad-y) var(--page-pad-x) 24px; max-width: 1100px; margin: 0 auto; }
.lyr-timing { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); padding:var(--sp-2); background:var(--surface-soft); color:var(--text2); font-size:var(--fs-sm); max-height:28vh; overflow:auto; flex:none; }
.lyr-timing select { max-width:170px; }
.lyrics-view .num-input { color:var(--ink); background:var(--canvas); border-color:var(--hairline); }
.lyrics-view .num-input:focus { border-color:var(--accent); }
.lyr-timing input { width:96px; }
.lyr-toolbar { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; max-height: 108px; overflow: auto; margin-bottom: var(--sp-2); flex: none; }
.sep { width: 1px; height: 20px; background: var(--hairline); margin: 0 2px; }
.lyr-ctl { display: inline-flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--steel); }
.lyr-ctl input[type=checkbox] { accent-color: var(--ink); }
.lyr-status { font-size: var(--fs-xs); color: var(--stone); }
.lyr-add { display: flex; gap: var(--sp-2); margin-bottom: 10px; }
.text-input { flex: 1; padding: 8px 12px; font-size: var(--fs-md); background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--r-md); color: var(--ink); outline: none; }
.text-input:focus { border-color: var(--ink); }
.lyr-timeline { width: 100%; background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--r-md); margin-bottom: 10px; display: block; cursor: pointer; }
.lyr-list { flex: 1; min-height: 94px; overflow-y: auto; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--canvas); }
.lyr-empty { height: 100%; min-height: 220px; padding: 28px 20px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--sp-2); text-align: center; color: var(--text3); }
.lyr-empty-ic { width: 54px; height: 54px; border-radius: var(--r-lg); display: grid; place-items: center; margin-bottom: 2px; color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.lyr-empty-title { color: var(--text); font-size: var(--fs-lg); font-weight: 600; letter-spacing: -.01em; }
.lyr-empty-hint { margin: 0; max-width: 520px; font-size: var(--fs-sm); line-height: 1.65; color: var(--text3); }
.lyr-empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--sp-2); margin-top: var(--sp-2); }
.lyr-row { display: flex; gap: var(--sp-2); align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--hairline); transition: background var(--motion-fast) var(--ease-out); }
.lyr-row.cur { background: var(--surface-soft); }
.lyr-row.cur .ly-text { font-weight: 700; color: var(--brand-coral); }
.ly-time { width: 92px; padding: 4px 6px; font-size: var(--fs-xs); background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--r-sm); color: var(--ink); font-family: var(--mono); outline: none; }
.ly-text { flex: 1; min-width: 80px; padding: 4px 8px; font-size: var(--fs-md); background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--r-sm); color: var(--ink); outline: none; }
.ly-time:focus, .ly-text:focus { border-color: var(--ink); }

.lyr-toolbar > *, .lyr-add button, .lyr-timing > label { flex:none; white-space:nowrap; }
.lyr-add { flex:none; }
.lyr-add input { min-width:0; }
.lyr-timing > label { max-width:100%; display:inline-flex; align-items:center; gap:var(--sp-1); }
.lyr-timing select { min-width:0; }
@media (max-height: 740px) {
  .lyrics-view { padding-block:var(--sp-2); }
  .lyrics-view .page-head { margin-bottom:var(--sp-2); }
  .lyr-toolbar { max-height:68px; }
  .lyr-timeline { flex:none; max-height:clamp(68px,12vh,94px); }
  .lyr-add, .lyr-timeline { margin-bottom:var(--sp-1); }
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
