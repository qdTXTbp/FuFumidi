<script setup>
import { useUpdateGuard, protectWrite } from '../core/updateGuard';
import { themeColor } from '../core/palette.js';
import { onActivated, onDeactivated, ref, computed, reactive, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import ExportCompatibility from '../components/ExportCompatibility.vue';
import Icon from '../components/Icon.vue';
import CreationHeading from '../components/creation/CreationHeading.vue';
import { useAppStore } from '../stores/app';
import { useVizBgStore } from '../stores/vizbg';
import { t } from '../core/i18n.js';
import VizLayoutControls from '../components/VizLayoutControls.vue';
import { audioVisuals, audioVideoWindow, mediaPosition, videoPreview } from '../core/media-library/audio-video.js';
import { decodeErrorMessage } from '../core/media-library/decode-errors.js';
import { useAudioVideo, audioFrame } from '../components/creation/useAudioVideo.js';
import { paintFrequency, paintWave } from '../core/viz/meters.js';
import { dashboardLayout, visualLayout } from '../core/viz/dashboard.js';
import { visualCredit, paintClosingCredit } from '../core/viz/credits.js';
import { recordExport } from '../core/export_history.js';

const app = useAppStore();
import {defineAsyncComponent} from 'vue';
const ScoreVideoOptions = defineAsyncComponent(() => import('../components/creation/ScoreVideoOptions.vue'));
const PublicationPanel=defineAsyncComponent(()=>import('../components/creation/PublicationPanel.vue'));
import {asBytes,useCreationStore} from '../stores/creation.js';
import {fromMidi,measures,rangeOf} from '../core/creation/document.js';
import {snapshot,renderSource,soloSong,withBars} from '../core/creation/render.js';
const creation = useCreationStore();
const selection = computed(()=>creation.renderSelection);
const frozen = computed(()=>selection.value ? renderSource(selection.value) : null);
const currentSong = computed(()=>frozen.value ? {song:frozen.value.song} : app.currentSong);
const changingSource = computed(()=>busy.value || VE.veBusy || xmlBusy.value || creation.producing);
function chooseTab(id){
  if(changingSource.value)return;
  stopVideoPreview();
  if(usingAudio.value)av.select(null);
  if(id!=='single'&&!selection.value){
    if(creation.doc)useProject();
    else if(app.currentSong?.song)useEditor();
  }
  creation.renderTab=id;
}
const maxBar = computed(()=>selection.value?measures(selection.value.doc).count:1);
function useProject(full=false) {
  if(!creation.doc || changingSource.value)return;
  creation.renderSelection=snapshot(creation.project,creation.doc,full?rangeOf(creation.doc):creation.region,creation.muted);
}
function useEditor() {
  if(!app.currentSong?.song || changingSource.value)return;
  try {
    const s=visualSong(app.currentSong.song,app.tracks);
    const doc=fromMidi(asBytes(s),{name:s.name});
    creation.renderSelection={name:s.name,doc,region:rangeOf(doc),muted:[],inputs:[]};
  } catch(e) {toast(t('无法读取选段')+' · '+e.message,'warn');}
}
function setRange(first,last) {
  if(!selection.value || changingSource.value)return;
  creation.renderSelection=withBars(selection.value,first,last);
}

const toast = (m, t) => app.toast(m, t);
import { clamp } from '../core/util.js';
import { squirclePath } from '../core/canvas_shape.js';
// ★ paintVizBg：与「可视化」页**同一个**背景绘制函数（主题/纯色/图片/透明）
import WaterfallControls from '../components/WaterfallControls.vue';
import { drawWaterfall2 } from '../core/viz/waterfall2.js';
import { paintVizBg, drawVizSpectrum, drawVizScope, drawVizChord, rmsAt, smoothEnergy, smoothEnergyDt, activeNotesAt, buildActiveIndex, VIZ_REF_H, VIZ_REF_DPR } from '../core/viz.js';
import { renderAudioBuffer, mixInto } from '../core/midi_offline.js';
// P0-4b：导出的编码/DSP/选项映射（纯模块，有单测）
import { videoWav, encodeWav, decodeWavHeader, measureLufs, measurePeakDb, applyLimiter, normalizeLoudness } from '../core/export_audio.js';
import { EXPORT_FORMATS, LOUDNESS_TARGETS, formatInfo, normalizeExportOptions, exportOptionsToSettings, buildExportMeta, estimateFileBytes } from '../core/export_options.js';
// P1-1c：按编排片段导出
import { clipsRenderJobs, readArrangeFromSong } from '../core/arrange.js';
// P2-1：离线插件节点（在渲染后、响度处理前应用）
import { runExportChain } from '../core/export_chain.js';
import { pickVideoCodec, waitEncoder } from '../core/video_codec.js';
import ExportChain from '../components/ExportChain.vue';
import { useSingerStore } from '../stores/singer';
// P2-5：DAW 互通（DAWproject：模型 → project.xml/metadata.xml → 主进程写 ZIP）
import { getAppVersion } from '../core/version.js';
import { songToDawprojectModel, makeDawprojectFiles, verifyDawproject } from '../core/dawproject.js';
import { timelineOfSong } from '../core/timeline.js';
import { songToMusicXML } from '../core/musicxml_out.js';
import NumSlider from '../components/NumSlider.vue';
import StoneSceneSelect from '../components/StoneSceneSelect.vue';
import { stoneScene,stageStyles,sharedSceneOptions } from '../stores/stoneScene.js';
import StageStyleControls from '../components/StageStyleControls.vue';
import { stagePrefs, prepareStoneStage, prepareLightStage } from '../core/viz/stage.js';

const tempo = ref(1);
const singer = useSingerStore();
const rate = ref(singer.sampleRate || 44100);
watch(() => singer.sampleRate, sr => { if (sr && !busy.value) rate.value = sr; });
const gain = ref(100);
const preset = ref('auto');
const busy = ref(false);
const progress = ref(0);
const done = ref(false);

/* P0-4b 导出质量选项：格式/位深、dither、响度目标、总线限幅、分轨 */
const bridge = window.fuBridge;
const exp = reactive(Object.assign(normalizeExportOptions({}), { stemsZip: true }));
const arrangeExport = ref(false);   // P1-1c：按「视图 → 编排」的片段排布离线渲染
const hasArrange = computed(() => {
  const s = song.value;
  try { const st = s && readArrangeFromSong(s); return !!(st && st.clips && st.clips.length); } catch (e) { return false; }
});
onMounted(async () => {
  try {
    const s = bridge?.getSettings ? await bridge.getSettings()
      : {'export.audio.plugins':JSON.parse(localStorage.getItem('fufumidi_export_plugins') || '[]')};
    Object.assign(exp, normalizeExportOptions({
      format: s && s['export.audio.format'],
      dither: s && s['export.audio.dither'],
      loudness: s && s['export.audio.loudness'],
      plugins: s && s['export.audio.plugins'],
    }));
  } catch (e) { /* 读不到设置就用默认 wav24 */ }
});
let saving = Promise.resolve();
watch(() => [exp.format, exp.dither, exp.loudness, exp.plugins], () => {
  const settings = exportOptionsToSettings(exp);
  if (bridge?.saveSettings) {
    saving = saving.then(() => protectWrite(() => bridge.saveSettings(settings)))
      .catch(e => toast(t('保存失败：') + String(e.message || e),'warn'));
  } else {
    try { localStorage.setItem('fufumidi_export_plugins',JSON.stringify(settings['export.audio.plugins'])); } catch {}
  }
});

const song = computed(() => (currentSong.value && currentSong.value.song) || null);
const midiVideoSong = computed(() => frozen.value ? song.value : visualSong(song.value, app.tracks));
const totalNotes = computed(() => song.value ? song.value.tracks.reduce((a, tr) => a + tr.notes.length, 0) : 0);

const PRESETS = [
  ['auto', '自动（按音色号）'], ['piano', '钢琴'], ['ep', '电钢'], ['organ', '管风琴'],
  ['strings', '弦乐'], ['brass', '铜管'], ['flute', '长笛'], ['guitar', '吉他'],
  ['bass', '贝斯'], ['lead', '合成主音'], ['pad', '铺底'], ['violin', '小提琴'],
  ['cello', '大提琴'], ['harp', '竖琴'], ['marimba', '马林巴'], ['musicbox', '八音盒'],
  ['vibraphone', '颤音琴'], ['choir', '人声合唱'], ['trumpet', '小号'], ['sax', '萨克斯'],
  ['clarinet', '单簧管'], ['oboe', '双簧管'], ['nylon', '尼龙吉他'], ['steel', '钢弦吉他'],
  ['wavetable','波表合成'], ['pluck','物理拨弦'], ['fm','FM 合成'], ['subtractive','减法合成'],
  ['synthbass', '合成贝斯'], ['bell', '钟琴'], ['accordion', '手风琴'], ['banjo', '班卓琴'],
];

const estSize = computed(() => {
  const s = song.value;
  if (!s) return '—';
  const sec = s.totalSec / (tempo.value || 1);
  // 按实际位深与是否分轨估算（16bit 立体声 44.1k 约 10.1MB/分钟）
  const perFile = estimateFileBytes(sec, rate.value || 44100, exp.format);
  const bytes = perFile * (exp.stems ? Math.max(1, (s.tracks || []).length) : 1);
  const kb = bytes / 1024;
  return kb >= 1048576 ? (kb / 1048576).toFixed(1) + ' MB' : Math.round(kb) + ' KB';
});

/* ---------------- 渲染 ---------------- */
// 核心：离线渲染整曲音频 → AudioBuffer（视频导出复用）
// opts.startSec / opts.endSec：按导出范围切片渲染（时间轴归一化到片段起点），
// 避免整曲渲染后被 -shortest 硬截断导致音乐「被切断/听感变快」
function audioBufferToWavBytes(buf) {
  const chs = buf.numberOfChannels, len = buf.length, sampleRate = buf.sampleRate;
  // WAV 要求帧交错排列（L0,R0,L1,R1,…）——旧实现按「整条 L + 整条 R」平面写入，
  // 播放器把左声道当交错流读 → 内容 2 倍速且左右声道各重复一遍（音画/听感全错）
  const chData = [];
  for (let c = 0; c < chs; c++) chData.push(buf.getChannelData(c));
  const out = new Float32Array(len * chs);
  for (let i = 0; i < len; i++) { const o = i * chs; for (let c = 0; c < chs; c++) out[o + c] = chData[c][i]; }
  const ab = new ArrayBuffer(44 + out.length * 2);
  const v = new DataView(ab);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); v.setUint32(4, 36 + out.length * 2, true); ws(8, 'WAVE');
  ws(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, chs, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * chs * 2, true);
  v.setUint16(32, chs * 2, true); v.setUint16(34, 16, true);
  ws(36, 'data'); v.setUint32(40, out.length * 2, true);
  let p = 44;
  for (let i = 0; i < out.length; i++) {
    const s = Math.max(-1, Math.min(1, out[i]));
    v.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    p += 2;
  }
  return new Uint8Array(ab);
}

async function renderAudio() {
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI 文件'), 'warn'); return; }
  if (busy.value) return;
  busy.value = true; done.value = false; progress.value = 0;
  const g = clamp(gain.value / 100, 0, 2);
  try {
    if (arrangeExport.value && hasArrange.value) {
      const ab = await renderArrangeToBuffer(s, g);
      if (!ab) { toast(t('编排时间线里还没有片段'), 'warn'); return; }
      progress.value = 92;
      if (!await exportRendered(ab, s.name + '_arrange', 1)) return;
      progress.value = 100; done.value = true;
      toast(t('已按编排片段导出'));
    } else if (exp.stems) {
      await renderStems(s, g);
    } else {
      const buf = await renderAudioBuffer(s, { rate: rate.value, scale: tempo.value, mode: preset.value, onProgress: (p) => { progress.value = Math.round(p * 90); } });
      progress.value = 92;
      if (!await exportRendered(buf, s.name + '_render', g)) return;
      progress.value = 100; done.value = true;
      toast(t('音频已导出'));
    }
  } catch (e) {
    toast(t('渲染失败：') + String(e.message || e), 'warn');
  } finally { busy.value = false; }
}

/* overlap-add：把各桶缓冲按偏移量叠加为整曲缓冲（每桶只渲染其起始窗内的音符，
   但缓冲覆盖其最晚音符结束 + 尾音，跨桶重叠处直接相加即为正确混音） */

/**
 * P0-4b：把离线渲染好的 AudioBuffer 编码并落盘。
 * 链路：增益 →（响度归一 + 限幅）→ WAV 编码（位深/dither）→ bridge.exportAudio（主进程原子写 + manifest）。
 * 网页端没有 bridge.exportAudio 时退回 blob 下载。
 */
async function encodeRendered(buf, baseName, gainMul) {
  const sr = buf.sampleRate;
  const chs = [];
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c);
    if (gainMul === 1) { chs.push(src); continue; }
    const a = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) a[i] = src[i] * gainMul;
    chs.push(a);
  }
  const fi = formatInfo(exp.format);
  let out = chs;
  let report = null;
  // P2-1：插件链在响度归一化**之前**跑（否则压缩器会破坏已校准的 LUFS）
  if (exp.plugins.length) out = await runExportChain(out,sr,exp.plugins,bridge?.plugin);
  if (exp.loudness !== 'off') {
    const n = normalizeLoudness(out, sr, { targetLufs: Number(exp.loudness), ceilingDb: -1, limiter: exp.limiter !== false });
    out = n.channels;
    report = n.report;
  } else if (exp.limiter !== false) {
    const lim = applyLimiter(out, sr, { ceilingDb: -1 });
    out = lim.channels;
    report = { outputLufs: measureLufs(out, sr), outputPeakDb: measurePeakDb(out), targetLufs: null, reductionDb: lim.reductionDb };
  }
  // P1-7：WAV 写入 BWF bext + LIST INFO 元数据（溯源：软件 / 曲名 / 生成日期时间）
  const now = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const wavMeta = {
    originator: 'FuFumidi',
    originatorReference: 'FuFumidi',
    description: (song.value && song.value.name) || baseName,
    software: 'FuFumidi',
    title: (song.value && song.value.name) || baseName,
    artist: 'FuFumidi',
    date: now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate()),
    originationDate: now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate()),
    originationTime: p2(now.getHours()) + ':' + p2(now.getMinutes()) + ':' + p2(now.getSeconds()),
    timeReference: 0,
  };
  const bytes = encodeWav(out, sr, { bitDepth: fi.bitDepth, dither: exp.dither && fi.bitDepth === 16, metadata: wavMeta });
  const wav = decodeWavHeader(bytes);
  if (!wav || wav.frames !== buf.length || wav.sampleRate !== sr ||
      wav.channels !== out.length || wav.bits !== fi.bitDepth) throw new Error(t('音频回读不一致'));
  const peakDb = report ? report.outputPeakDb : measurePeakDb(out);
  const lufs = report ? report.outputLufs : measureLufs(out, sr);
  const meta = buildExportMeta({
    name: baseName, format: exp.format, sampleRate: sr, channels: out.length,
    durationSec: (out[0] ? out[0].length : 0) / sr,
    lufs, peakDb, targetLufs: exp.loudness === 'off' ? null : Number(exp.loudness),
    sourceName: (song.value && song.value.name) || '',
  });
  return { bytes, meta, fi };
}

/** 把 encodeRendered 的结果落盘（桌面走主进程原子写；网页退回 blob 下载）。 */
async function saveEncoded(enc) {
  const { bytes, meta, fi } = enc;
  if (bridge && bridge.exportAudio) {
    const r = await bridge.exportAudio(Object.assign({ bytes }, meta));
    if (r && r.ok) {
      if (r.cleanupWarnings && r.cleanupWarnings.length) {
        // 发布已成功，但旧备份/临时文件清理失败：以警告提示残留路径，旧备份仍保留在磁盘。
        toast(t('已保存到：') + r.path + ' · ' + t('清理期间跳过或未能删除的文件') + '：' + r.cleanupWarnings.map((w) => (w && w.path) || String(w)).join('、'), 'warn');
      } else {
        toast(t('已保存到：') + r.path, 'ok');
      }
      recordExport({ kind: 'Audio', name: meta.name, path: r.path || '' }); return true;
    }
    if (!(r && r.canceled)) { toast(t('保存失败：') + ((r && r.error) || ''), 'warn'); return false; }
    return false;
  }
  const blob = new Blob([bytes], { type: 'audio/wav' });
  const a = document.createElement('a');
  a.download = meta.name + '.' + fi.ext;
  a.href = URL.createObjectURL(blob);
  a.click();
  recordExport({ kind: 'Audio', name: meta.name + '.' + fi.ext, path: '' });
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return true;
}

/** 编码并落盘（普通音频导出路径） */
async function exportRendered(buf, baseName, gainMul) {
  return saveEncoded(await encodeRendered(buf, baseName, gainMul));
}

/**
 * P1-1c 按编排片段导出：按 clipsRenderJobs 的顺序，逐个从原曲区间离线渲染，再按 placeSec
 * 贴到 master 时间线上（overlap 相加），最后走与普通导出同一条编码/落盘链路。
 */
async function renderArrangeToBuffer(s, g) {
  const st = readArrangeFromSong(s);
  if (!st || !st.clips.length) return null;
  const tl = timelineOfSong(s);
  const { jobs, totalSec } = clipsRenderJobs(st, tl, { scale: tempo.value });
  if (!jobs.length) return null;
  const sr = rate.value;
  const totalLen = Math.max(1, Math.ceil((totalSec + 1.5) * sr));
  const output = new AudioBuffer({length:totalLen,sampleRate:sr,numberOfChannels:2});
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    progress.value = Math.max(2, Math.round((i / jobs.length) * 80));
    // The destination lane may change while dragging. Use the original clip source.
    const id = j.sourceTrackId;
    const index = /^t\d+$/.test(id) ? Number(id.slice(1)) : st.tracks.findIndex(tr=>tr.id===id);
    const original = s.tracks[index];
    if (!original) throw new Error(t('片段对应的原始音轨不存在'));
    const source = {...s,tracks:[{...original,index:0}]};
    const buf = await renderAudioBuffer(source, {
      rate: sr, scale: tempo.value, mode: preset.value,
      startSec: j.sourceStartSec, endSec: j.sourceEndSec,
    });
    mixInto(output,buf,j.placeSec,g);
  }
  return output;
}

/** P0-4b/P0-4c 分轨导出：每轨单独离线渲染（其余轨静音）→ 各自一个文件或打包成一个 ZIP */
async function renderStems(s, gainMul) {
  const targets = (s.tracks || []).map((tr, i) => ({ tr, i })).filter((x) => x.tr && x.tr.notes && x.tr.notes.length);
  if (!targets.length) { toast(t('没有可导出的音符'), 'warn'); return 0; }
  const encoded = [];
  for (let k = 0; k < targets.length; k++) {
    const { tr, i } = targets[k];
    progress.value = Math.max(2, Math.round((k / targets.length) * 90));
    const sub = soloSong(s,i);
    const buf = await renderAudioBuffer(sub, { rate: rate.value, scale: tempo.value, mode: preset.value });
    const name = s.name + '_' + (tr.name || (t('轨道') + (i + 1))) + '_stem';
    encoded.push(await encodeRendered(buf, name, gainMul));
  }
  progress.value = 95;
  let ok = 0;
  // P0-4c：桌面版默认打成一个 ZIP（一次保存，文件名可控）；网页端或主进程不支持时逐文件保存
  if (exp.stemsZip && bridge && typeof bridge.exportStemsZip === 'function') {
    try {
      const r = await bridge.exportStemsZip({
        files: encoded.map((e) => ({ format: e.meta.format, name: e.meta.name + '.' + e.fi.ext, bytes: e.bytes })),
        suggestedName: s.name + '_stems.zip',
      });
      if (r && r.ok) { ok = r.count ?? encoded.length; toast(t('分轨已打包：') + r.path, 'ok'); recordExport({ kind: 'Stems ZIP', name: s.name + '_stems.zip', path: r.path || '' }); }
      else if (!(r && r.canceled)) toast(t('打包分轨失败：') + ((r && r.error) || ''), 'warn');
    } catch (e) { toast(t('打包分轨失败：') + String((e && e.message) || e), 'warn'); }
  } else {
    for (const e of encoded) { if (await saveEncoded(e)) ok++; }
  }
  if (ok) {
    progress.value = 100;
    done.value = ok === encoded.length;
    toast(t('分轨导出完成：') + ok + '/' + encoded.length + t(' 轨'), done.value ? 'ok' : 'warn');
  }
  return ok;
}

const xmlBusy = ref(false);
async function exportMusicXML() {
  const s = song.value;
  if (!s || xmlBusy.value) return;
  if (!s.tracks.some(tr => tr.notes?.length)) {
    toast(t('没有可导出的音符'), 'warn');
    return;
  }
  const sourcePath = currentSong.value?.meta?.path || '';
  const name = (s.name || 'score').replace(/\.midi?$/i, '') + '.musicxml';
  xmlBusy.value = true;
  try {
    const xml = songToMusicXML(s);
    let path = '';
    if (bridge?.saveBinary) {
      const data = new TextEncoder().encode(xml);
      const r = await protectWrite(() => bridge.saveBinary({ name, data, saveCopy:true, sourcePath }));
      if (r?.canceled) return;
      if (!r?.ok) return toast(t('MusicXML 导出失败：') + t(r?.error || '导出失败'), 'warn');
      path = r.path || '';
    } else {
      const a = document.createElement('a');
      a.download = name;
      a.href = URL.createObjectURL(new Blob([xml], {type:'application/vnd.recordare.musicxml+xml'}));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    recordExport({ kind:'MusicXML', name, path });
    toast(t('已导出 MusicXML：') + (path || name), 'ok');
  } catch (e) {
    toast(t('MusicXML 导出失败：') + String(e?.message || e), 'warn');
  } finally { xmlBusy.value = false; }
}

/** P2-5：导出 DAWproject（Studio One / Bitwig 等支持该交换格式） */
async function exportDawproject() {
  return protectWrite(() => exportDawprojectImpl());
}
async function exportDawprojectImpl() {
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI 文件'), 'warn'); return; }
  try {
    const model = songToDawprojectModel(s, { title: s.name, colors: (s.tracks || []).map((t) => t && t.color) });
    if (!model.tracks.length) { toast(t('没有可导出的音符'), 'warn'); return; }
    const appVersion = (await getAppVersion()).replace(/^v/i, '');
    const { files } = makeDawprojectFiles(model, { appVersion });
    const xml = files.find(f => f.name === 'project.xml')?.data;
    if (!xml || !verifyDawproject(s, model, xml)) {
      toast(t('DAWproject 回读不一致，已停止导出'), 'warn');
      return;
    }
    if (!bridge || typeof bridge.exportDawproject !== 'function') {
      toast(t('桌面版才支持导出 DAWproject'), 'warn');
      return;
    }
    const r = await bridge.exportDawproject({ files, suggestedName: (s.name || 'project') + '.dawproject' });
    if (r && r.ok) {
      toast(t('已导出 DAWproject：') + (r.filePath || ''), 'ok');
      recordExport({ kind: 'DAWproject', name: (s.name || 'project') + '.dawproject', path: r.filePath || r.path || '' });
    }
    else if (r && !r.canceled) toast(t('导出 DAWproject 失败：') + ((r && r.error) || ''), 'warn');
  } catch (e) { toast(t('导出 DAWproject 失败：') + String((e && e.message) || e), 'warn'); }
}

/** P2-1：VST3 离线渲染（实验）—— 依次选择插件/输入/输出，由主进程调 pedalboard 宿主渲染 */
async function quickVst3Render() {
  if (busy.value || vstBusy.value) return;
  vstBusy.value = true;
  try { await protectWrite(() => quickVst3RenderImpl()); }
  finally {
    vstBusy.value = false;
    if (vstQueue.value.length) void processVstQueue();
  }
}
async function quickVst3RenderImpl() {
  if (!bridge || !bridge.plugin) { toast(t('桌面版才支持 VST3 离线渲染'), 'warn'); return; }
  try {
    const pk = await bridge.plugin.pickFile();
    if (!pk?.ok) { if (pk?.error) throw new Error(pk.error); return; }
    const inFile = await bridge.plugin.pickAudio();
    if (!inFile?.ok) { if (inFile?.error) throw new Error(inFile.error); return; }
    const out = await bridge.plugin.savePath('vst3-render.wav');
    if (!out?.ok) { if (out?.error) throw new Error(out.error); return; }
    const r = await bridge.plugin.renderFile({ plugin: pk.file, input: inFile.file, output: out.file, sampleRate:rate.value });
    if (r && r.ok) toast(t('VST3 渲染完成：') + (r.out || '') + ' · ' + r.seconds + 's / ' + r.elapsed + 's', 'ok');
    else toast(t('VST3 渲染失败：') + ((r && r.error) || ''), 'warn');
  } catch (e) { toast(t('VST3 渲染失败：') + String((e && e.message) || e), 'warn'); }
}

/* P2-1b：VST3 渲染队列（顺序执行，避免同时开多个宿主吃满显存） */
const vstQueue = ref([]);
const vstBusy = ref(false);
useUpdateGuard(() => busy.value || vstBusy.value || VE.veBusy ? 'WORK_ACTIVE' : null);
async function enqueueVst3() {
  if (!bridge || !bridge.plugin) { toast(t('桌面版才支持 VST3 离线渲染'), 'warn'); return; }
  try {
    const pk = await bridge.plugin.pickFile(); if (!pk?.ok) { if (pk?.error) throw new Error(pk.error); return; }
    const inFile = await bridge.plugin.pickAudio(); if (!inFile?.ok) { if (inFile?.error) throw new Error(inFile.error); return; }
    const out = await bridge.plugin.savePath('vst3-render-' + (vstQueue.value.length + 1) + '.wav'); if (!out?.ok) { if (out?.error) throw new Error(out.error); return; }
    vstQueue.value.push({ plugin: pk.file, sampleRate:rate.value, input: inFile.file, output: out.file, name: String(out.file).replace(/^.*[\\/]/, '') });
    toast(t('已加入 VST3 渲染队列'), 'ok');
    void processVstQueue();
  } catch (e) { toast(t('加入 VST3 队列失败：') + (e.message || e), 'warn'); }
}
async function processVstQueue() {
  if (vstBusy.value) return;
  vstBusy.value = true;
  try {
    while (vstQueue.value.length) {
      const job = vstQueue.value.shift();
      try {
        const r = await bridge.plugin.renderFile({ plugin: job.plugin, input: job.input, output: job.output, sampleRate:job.sampleRate });
        if (r && r.ok) toast(t('VST3 渲染完成：') + job.name, 'ok');
        else toast(t('VST3 渲染失败：') + ((r && r.error) || job.name), 'warn');
      } catch (e) { toast(t('VST3 渲染失败：') + (e.message || job.name), 'warn'); }
    }
  } finally { vstBusy.value = false; }
}

/* ==================== 视频 / 可视化导出 ==================== */
const VE = reactive({
  format: 'mp4', template: 'landscape', res: '1280x720', fps: 24, quality: 'medium',
  dur: 30, durMode: 'full', durCustom: 30, visual: 'waterfall', track: 'all',
  bitrate: 8, showProgress: true, showTimecode: false,
  // ★ 背景不在 VE 里：它跟「可视化」页共用 stores/vizbg（同一份 + 同一绘制函数）。
  //   以前这里是 bgColor/bgImage 一套私有设置，导出画面跟用户看到的瀑布流对不上。
  showLyrics: true, showWatermark: false, watermarkOpacity: 50, watermark: null,
  veBusy: false, veFinalizing: false, veProgress: 0, veStage: '', veCancel: false,
});
// ★ 视频导出的背景 = 「可视化」页的背景（同一个 store / 同一个 localStorage 键）。
//   任何一边改动，两边的预览与成片立刻一致。
const vizBg = useVizBgStore();
const bg = vizBg.bg;
let vizReady = false, pageActive = false;
const videoJob = ref(null);
// Keep the committed result visible briefly without holding the export lock.
// A new job cancels this timeout, so it cannot clear another job's progress.
watch(() => VE.veProgress === 100 && !VE.veBusy, (saved, _, onCleanup) => {
  if (!saved) return;
  const timer = setTimeout(() => { VE.veProgress = 0; }, 1800);
  onCleanup(() => clearTimeout(timer));
});
async function initVizBg() {
  if (vizReady) return;
  vizReady = true;
  await vizBg.init(false);
  if (pageActive) vizBg.setWallActive(vizBg.bg.mode === 'wallpaper');
  nextTick(drawVideoPreview);
}

/** 动态壁纸：与「可视化」页**共用同一份设置** —— 这里挑的壁纸就是导出的背景（同一绘制函数） */
import { videoPcmWindow } from '../core/viz/video-pcm.js';
import { indexedVisualSong as visualSong } from '../core/visual-source.js';
import { videoProgressReporter, frameProgress } from '../core/video-progress.js';
import { videoClockFor, drainVideoQueue } from '../core/viz/video-clock.js';
import { fitsVideoFrame, videoFrameSize, videoResolution, videoSceneHeight } from '../core/viz/video-frame.js';
const resolutionRestored = ref(false);
watch(() => VE.res, value => {
  const preset = videoResolution(value);
  if (value !== preset) {
    VE.res = preset;
    resolutionRestored.value = true;
  }
}, { immediate:true, flush:'sync' });
const videoPixels = computed(() => videoFrameSize(VE.res,VE.template));
const vePreviewEl = ref(null);
const scoreVideo = ref(null);
const scrollScore = computed(() => VE.visual === 'score');
const previewPhase=ref('idle');
let localPreview=null;
let previewAudio, previewSource, previewFrame, previewStart = 0, previewEpoch = 0;
const av=useAudioVideo(app,creation,VE,drawVideoPreview,stopVideoPreview);
const avUi=reactive(av);
const usingAudio=av.open;
const source=av.src;
const videoSong = computed(() => usingAudio.value ? source.value?.song :
  scrollScore.value && scoreVideo.value?.external ? scoreVideo.value.song : midiVideoSong.value);
const videoLength=computed(()=>usingAudio.value ? source.value?.duration||0 : videoSong.value?.totalSec||0);
const audioRate=computed(()=>usingAudio.value ? av.rate.value : 1);
const signalNeeded=(item)=>!!item && (!item.clock || ['dash','waterfall'].includes(VE.visual));
const videoReady = computed(() => !!videoSong.value && !av.issue.value && (!scrollScore.value || scoreVideo.value?.ready));
const scoreFrom = ref(0);
const videoStart = computed(() => scrollScore.value || usingAudio.value
  ? clamp(Number(scoreFrom.value) || 0, 0, Math.max(0, videoLength.value - 0.01)) : 0);
function resetScorePreview() { scoreFrom.value = 0; seekPreview(0); }
const previewTime = ref(0);
const videoDuration = computed(() => {
  const full = Math.max(0, Number(song.value?.totalSec) || 0);
  const end = scrollScore.value || usingAudio.value ? videoLength.value : full;
  return VE.durMode === 'custom' ? Math.min(end, videoStart.value + Math.max(1, Number(VE.durCustom) || 30)*audioRate.value) : end;
});
function videoClock(seconds) {
  const units = Math.floor(seconds * 10);
  return Math.floor(units / 600) + ':' + String(Math.floor(units / 10) % 60).padStart(2, '0') + '.' + (units % 10);
}
const previewRendering = ref(false);
function stopVideoPreview() {
  previewEpoch++;
  localPreview?.close();localPreview=null;
  cancelAnimationFrame(previewFrame);
  if (previewSource) {
    previewSource.onended = null;
    try { previewSource.stop(); } catch (_) { /* 已自然结束 */ }
    previewSource.disconnect();
    previewSource = null;
  }
  if (previewAudio) void previewAudio.close().catch(() => {});
  previewAudio = null;
  previewPhase.value = 'idle';
}
function seekPreview(sec) {
  stopVideoPreview();
  if(usingAudio.value && !source.value)return;
  previewTime.value = Math.min(videoDuration.value, Math.max(videoStart.value, Number(sec) || 0));
  if (!VE.veBusy) {
    drawVideoFrame._state = null;
    // A seek keeps the compiled stage. Song and option changes rebuild it.
    if (VE.visual === 'neotrail') videoReplica.b?.seek(mediaPosition(source.value?.clock,previewTime.value).sec??0);
  }
  drawVideoPreview();
}
watch(()=>app.playing,playing=>{if(playing && previewPhase.value!=='idle')stopVideoPreview();});
async function auditionLocal(item,start,epoch) {
  const valid=()=>epoch===previewEpoch && !VE.veBusy && source.value===item;
  const speed=audioRate.value, end=Math.min(videoDuration.value,start+10*speed);
  const pos=mediaPosition(item.clock,start);
  if(scrollScore.value&&!pos.outside)await scoreVideo.value.scene.preload(pos.sec);
  if(!valid())return;
  if(signalNeeded(item))await item.pages.ensure(start);
  if(!valid())return;
  const player=localPreview=videoPreview(av.bridge);
  const el=await player.prepare(item.id,start,speed);
  if(!valid()){player.close();return;}
  const finish=()=>{
    if(!valid())return;
    previewTime.value=Math.min(end,el.currentTime);
    drawVideoPreview();stopVideoPreview();
  };
  el.onerror=()=>{if(valid()){stopVideoPreview();toast(t('无法读取音频'),'warn');}};
  el.onended=finish;
  drawVideoFrame._state=null;disposeVideoReplica();
  const step=()=>{
    if(!valid())return;
    if(el.currentTime>=end){finish();return;}
    previewTime.value=el.currentTime;
    drawVideoPreview();
    previewFrame=requestAnimationFrame(step);
  };
  await el.play();
  if(!valid()){player.close();return;}
  previewPhase.value='playing';step();
}
async function toggleVideoPreview() {
  if (previewPhase.value !== 'idle') { stopVideoPreview(); return; }
  const s = videoSong.value;
  if (!s || !videoReady.value || VE.veBusy || !videoDuration.value || previewRendering.value) return;
  const epoch = ++previewEpoch;
  if (previewTime.value >= videoDuration.value - 0.01) previewTime.value = videoStart.value;
  const start = previewTime.value;
  const end = Math.min(videoDuration.value, start + 10);
  previewPhase.value = 'rendering';
  previewRendering.value = true;
  try {
    if(app.playing)await app.togglePlay();
    if(epoch!==previewEpoch)return;
    if(source.value){await auditionLocal(source.value,start,epoch);return;}
    const ctx = new AudioContext();
    previewAudio = ctx;
    await ctx.resume();
    if (epoch !== previewEpoch) return;
    if (scrollScore.value) {
      await scoreVideo.value.scene.preload(start);
      if (epoch !== previewEpoch) return;
    }
    const buffer = await renderAudioBuffer(s, { video: true, rate: 44100, scale: 1, mode: preset.value,
      startSec: start, endSec: end, checkCancelled() {
        if (epoch !== previewEpoch) throw new DOMException('Preview stopped', 'AbortError');
      } });
    if (epoch !== previewEpoch || VE.veBusy || videoSong.value !== s) return;
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    previewSource = node;
    previewStart = start;
    drawVideoFrame._state = null; disposeVideoReplica();
    const duration = Math.min(buffer.duration, end - start);
    const origin = ctx.currentTime;
    const step = () => {
      if (epoch !== previewEpoch) return;
      previewTime.value = start + Math.min(duration, ctx.currentTime - origin);
      drawVideoPreview();
      previewFrame = requestAnimationFrame(step);
    };
    node.onended = () => {
      if (epoch !== previewEpoch) return;
      previewTime.value = start + duration;
      drawVideoPreview();
      stopVideoPreview();
    };
    node.start(origin, 0, duration);
    previewPhase.value = 'playing';
    step();
  } catch (error) {
    if (epoch === previewEpoch) {
      stopVideoPreview();
      const explanation=source.value && decodeErrorMessage(error,t);
      toast(explanation || t('配乐预览失败') + ' · ' + String(error.message || error), 'warn');
    }
  } finally {
    previewRendering.value = false;
  }
}
watch([audioRate,()=>VE.visual],()=>{if(!VE.veBusy)seekPreview(previewTime.value);});
watch([videoDuration, preset], () => { if (!VE.veBusy) seekPreview(previewTime.value); });
watch(scoreFrom, () => { if (!VE.veBusy) seekPreview(videoStart.value); });
watch(av.id, () => { scoreFrom.value=0; previewTime.value=0; });
onBeforeUnmount(stopVideoPreview);
onDeactivated(stopVideoPreview);
onBeforeUnmount(disposeVideoReplica);
onDeactivated(() => { if (!VE.veBusy) disposeVideoReplica(); });
function previewWH() {
  if (VE.template === 'portrait') return { w: 360, h: 640 };
  if (VE.template === 'subtitle') return { w: 640, h: 400 };
  return { w: 640, h: 360 };
}
function drawVideoPreview() {
  if (VE.veBusy || !pageActive) return;
  const canvas = vePreviewEl.value;
  if (!canvas) return;
  const s = videoSong.value;
  if (!s || !videoReady.value) { canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height); return; }
  const { w, h } = previewWH();
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx || ctx.isContextLost?.()) return;
  const item=source.value;
  const absolute=previewTime.value;
  let signal=null;
  if(signalNeeded(item)){
    try{signal=item.pages.read(absolute);}catch{av.issue.value=t('读取音频画面失败，请重试');stopVideoPreview();return;}
    if(!signal){
      av.warm(absolute,drawVideoPreview);return;
    }
  }
  const frame=item?audioFrame(item,absolute,signal,lyricAtTick):null;
  const time=frame?.sec ?? absolute;
  const tick = s.secToTick ? s.secToTick(time) : 0;
  const melodyTrack = (s.tracks||[]).findIndex(tr => tr.isDrum === false && !/bass|贝斯|低音/.test(tr.name || ''));
  const vf = { winSec: 8, melodyTrack, ...(frame||{lyricAt:lyricAtTick(s,tick)}), pct: (absolute - videoStart.value) / ((videoDuration.value - videoStart.value) || 1), remaining: (videoDuration.value - absolute)/audioRate.value };
  // ★ 以前这里静默吞异常：绘制中途抛错（实测踩过 'bgMode is not defined'）时预览只剩背景，
  //   看着「像」正常，导出才报错。现在至少把原因打到控制台。
  // ★ 预览与成片必须用**同一套逻辑尺寸**（VIZ_REF_H），否则预览里合适的琴键条/音符密度，
  //   导出来是另一幅画 —— 这正是用户看到的「预览一个样、成片另一个样」。
  try {
    const ps = h / VIZ_REF_H;
    drawVideoFrame._bgScale = ps / VIZ_REF_DPR;
    ctx.save(); ctx.scale(ps, ps);
    try {
      drawVideoFrame(ctx, w / ps, VIZ_REF_H, tick, s, previewSource?.buffer, vf, time,
        previewSource ? time - previewStart : time);
    } finally { ctx.restore(); }
  }
  catch (e) {
    if (scrollScore.value) scoreVideo.value?.failed(e);
    else console.warn('[video] 预览绘制失败：', e);
  }
}
watch(source,(item)=>{
  if(VE.veBusy)return;
  if(item)seekPreview(previewTime.value);
  if(item?.clock && pageActive)void initVizBg();
});
watch(videoSong, () => {
  if (!VE.veBusy) {
    stopVideoPreview();
    drawVideoFrame._state = null;
    disposeVideoReplica();
    nextTick(drawVideoPreview);
  }
});
watch([stoneScene,stageStyles], () => {
  if (VE.veBusy) return;
  drawVideoFrame._state = null;
  disposeVideoReplica();
  nextTick(drawVideoPreview);
});
watch(() => [VE.template, bg.mode, bg.color, bg.blur, bg.dim, bg.wallPath, bg.fx, vizBg.themeName, VE.visual, VE.showProgress, vizBg.layout, VE.showTimecode, VE.showLyrics, VE.showWatermark, VE.watermark, VE.watermarkOpacity, VE.res, VE.fps, VE.quality, VE.track], () => nextTick(drawVideoPreview), { deep: true });
// 曲目是异步切换的：挂载时可能还没选曲，选曲后必须重绘，否则画布永远停在默认 300×150。
watch(selection,()=>{done.value=false;arrangeExport.value=false;VE.durMode='full';});
watch(()=>creation.opened,open=>{if(open)stopVideoPreview();});
watch(song, () => {
  if (VE.veBusy || usingAudio.value || (scrollScore.value && scoreVideo.value?.external)) return;
  seekPreview(0);
  nextTick(drawVideoPreview);
  if (pageActive && song.value) void initVizBg();
});
onMounted(() => {
  pageActive = true;
  nextTick(drawVideoPreview);
  // 图片/壁纸解码是异步的：读完再重绘一次，否则首帧拿到的是 null（画成主题底）；
  // 动态壁纸还要**开播** —— 导出页也得出帧，成片里的背景才会动。
  if (song.value) void initVizBg();
});
// The router keeps this view mounted. A hidden view must not decode a live
// wallpaper or steal it from the performance page when a song changes.
onActivated(() => {
  pageActive = true;av.resume();
  if (song.value) void initVizBg();
  vizBg.setWallActive(bg.mode === 'wallpaper');
  nextTick(drawVideoPreview);
});
onDeactivated(() => {
  pageActive = false;
  if (!VE.veBusy) vizBg.setWallActive(false);
});
onBeforeUnmount(() => {
  if (pageActive) vizBg.setWallActive(false);
  pageActive = false;
});
function vePickWatermark() { vePickImage((d) => { VE.watermark = d; }); }
function vePickImage(cb) {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
  inp.onchange = () => {
    const f = inp.files && inp.files[0]; if (!f) return;
    const img = new Image();
    const url = URL.createObjectURL(f);
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (!VE.veBusy) cb(img);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  };
  inp.click();
}
function loadImageBytes(img) {
  const cv = document.createElement('canvas');
  cv.width = img.naturalWidth || img.width; cv.height = img.naturalHeight || img.height;
  cv.getContext('2d').drawImage(img, 0, 0);
  return cv.toDataURL('image/png');
}
// 实时和弦识别
function detectLiveChord(notes) {
  const pcs = [...new Set(notes.map(n => ((n.midi % 12) + 12) % 12))].sort((a, b) => a - b);
  if (pcs.length < 3) return { name: pcs.length ? t('未形成完整三和弦') : '', minor: false };
  const root = pcs[0];
  const has = (iv) => pcs.includes((root + iv) % 12);
  const NAME = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  if (has(4) && has(7)) return { name: NAME[root], minor: false };
  if (has(3) && has(7)) return { name: NAME[root] + 'm', minor: true };
  return { name: NAME[root] + t('（近似）'), minor: false };
}
/* 源码包 A/B：与实时页共用的选项来自同一份 fufumidi_viz 本地偏好。
 * 导出使用有状态的 prepared/renderer 缓存；每次 _state 复位（导出/预览重开）时释放。 */
const videoReplica = { song: null, aPrepared: null, aKey: '', b: null, bKey: '' };
function disposeVideoReplica() {
  videoReplica.aPrepared?.dispose?.();
  if (videoReplica.b) { try { videoReplica.b.dispose(); } catch (e) {} }
  videoReplica.song = null; videoReplica.aPrepared = null; videoReplica.aKey = ''; videoReplica.b = null; videoReplica.bKey = '';
}
function replicaVizPrefs(offline=false) {
  return {...stagePrefs(sharedSceneOptions()), fx:vizBg.fxOpts(),offline};
}

function drawVideoFrame(ctx, W, H, tick, s, audioBuf, vf, nowSec, audioSec = nowSec) {
  const cvar = (n, fb) => { try { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || fb; } catch (e) { return fb; } };
  const mode = VE.visual || 'mix';
  const pad = 14;
  const frameLayout = (VE.veBusy && drawVideoFrame._layout) || vizBg.layout;
  const frameH = H;
  H = videoSceneHeight(W,frameH,VE.veBusy ? drawVideoFrame._template : VE.template);
  const strip = frameH > H;
  if (strip) {
    ctx.fillStyle = '#101a29'; /* ui-tokens-allow 固定视频字幕底色 */
    ctx.fillRect(0,H,W,frameH-H);
    ctx.save();
    ctx.beginPath(); ctx.rect(0,0,W,H); ctx.clip();
  }
  try {
    if (vf.outside) {
      ctx.fillStyle=themeColor('--canvas','#101a29'); /* ui-tokens-allow 视频留白 */
      ctx.fillRect(0,0,W,H);
    } else if (mode==='spectrum') {
      const {source:item,signal}=vf;
      item.visual.draw(ctx,{...signal,title:item.title,artist:item.artist,cover:item.cover,
        lyrics:item.lyrics,accent:item.accent},W,H);
    } else if (mode === 'score') {
      const scene = VE.veBusy ? drawVideoFrame._score : scoreVideo.value?.scene;
      if (!scene?.draw(ctx, nowSec, W, H)) {
        if (VE.veBusy) throw new Error(t('乐谱画布不可用，请重试'));
        scoreVideo.value?.requestFrame(nowSec);
        return;
      }
    } else if (mode === 'orchestra' || mode === 'neotrail') {
      drawStageFrame(ctx,W,H,tick,s,nowSec,mode);
    } else {
      drawDashboardFrame(ctx,W,H,tick,s,audioBuf,vf,audioSec,mode,frameLayout,strip,cvar,pad);
    }
  } finally { if (strip) ctx.restore(); }
  paintClosingCredit(ctx, mode, t, W, H, vf.remaining);
  H = frameH;
  if (VE.showLyrics && vf.lyricAt) {
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    const tw = Math.min(W - (VE.showTimecode ? 140 : 48), (vf.lyricAt || '').length * 16 + 32);
    ctx.fillRect((W - tw) / 2, H - 36, tw, 28);
    ctx.fillStyle = '#fff'; /* ui-tokens-allow 视频字幕 */
    ctx.font = '600 15px "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(vf.lyricAt, W / 2, H - 22, Math.max(1,tw - 12));
  }
  if (VE.showWatermark && VE.watermark) {
    ctx.globalAlpha = clamp(VE.watermarkOpacity / 100, 0, 1);
    const wmW = Math.min(140, W * 0.2);
    const wmH = wmW * (VE.watermark.height / VE.watermark.width);
    ctx.drawImage(VE.watermark, W - wmW - 16, H - wmH - 16, wmW, wmH);
    ctx.globalAlpha = 1;
  }
  if (VE.showProgress) {
    // Back the timeline on both light key fronts and dark backgrounds.
    const part = clamp(Number(vf.pct) || 0, 0, 1);
    ctx.fillStyle = 'rgba(0,0,0,.48)'; ctx.fillRect(pad-1, H-9, W-pad*2+2, 6); /* ui-tokens-allow 视频进度条衬底 */
    ctx.fillStyle = 'rgba(255,255,255,.38)'; ctx.fillRect(pad, H-8, W-pad*2, 4); /* ui-tokens-allow 视频进度条轨道 */
    ctx.fillStyle = themeColor('--playhead', '#ff5530'); ctx.fillRect(pad, H-8, (W-pad*2)*part, 4);
  }
  if (VE.showTimecode) {
    ctx.fillStyle = 'rgba(0,0,0,.58)'; ctx.fillRect(W-pad-54,H-34,54,24); /* ui-tokens-allow 导出时间码底色 */
    ctx.fillStyle = '#fff'; ctx.font = '12px Consolas, monospace'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; /* ui-tokens-allow 视频字幕 */
    const stamp=vf.time??nowSec;
    const mm = Math.floor(stamp / 60), ss = String(Math.floor(stamp % 60)).padStart(2, '0');
    ctx.fillText(mm + ':' + ss, W - pad - 4, H - 22, 46);
  }
}

function drawStageFrame(ctx,W,H,tick,s,nowSec,mode) {
  const rp = VE.veBusy ? drawVideoFrame._stage : replicaVizPrefs();
  const sec = typeof s?.baseSec === 'function' ? Math.max(0,Number(s.baseSec(tick))||0) : Math.max(0,Number(nowSec)||0);
  const key = mode + ':' + JSON.stringify(rp) + ':' + VE.fps;
  if (mode === 'orchestra') {
    if (!videoReplica.aPrepared || videoReplica.song !== s || videoReplica.aKey !== key) {
      disposeVideoReplica();
      videoReplica.aPrepared = prepareStoneStage(s,rp);
      videoReplica.aKey = key;
      videoReplica.song = s;
    }
    videoReplica.aPrepared.draw(ctx,sec,W,H);
  } else {
    if (!videoReplica.b || videoReplica.song !== s || videoReplica.bKey !== key) {
      disposeVideoReplica();
      videoReplica.b = prepareLightStage(s,rp,Math.max(1,Number(VE.fps)||30));
      videoReplica.bKey = key;
      videoReplica.song = s;
    }
    videoReplica.b.render(ctx,sec,W,H);
  }
}

function drawDashboardFrame(ctx,W,H,tick,s,audioBuf,vf,audioSec,mode,frameLayout,strip,cvar,pad) {
  const layout = dashboardLayout(W, H, frameLayout, !strip && (VE.showLyrics || VE.showTimecode) ? 46 : 18);
  const rollH = layout.rollH;
  // ★ 背景 = 「可视化」页选的那一份（主题渐变 / 纯色 / 图片 + 模糊暗化 / 真透明）。
  //   用同一个 paintVizBg 铺**整帧**：仪表盘模板下面还有卡片区，瀑布只盖上半块。
  //   ★ 模糊半径按「物理像素 / 实时 dpr」等比换算：模糊是设备像素量，实时画布是 934×534@2.5，
  //   固定像素值会让导出和实时预览的模糊半径比例不同。
  const snapshot = VE.veBusy ? drawVideoFrame._appearance : null;
  const bgOpts = snapshot ? { ...snapshot.background } : vizBg.drawOpts(true);
  // Both MP4 encoding paths are opaque. Show the actual matte in the preview
  // as well, without changing the user's transparent live canvas.
  if (bgOpts.mode === 'transparent') {
    bgOpts.mode = 'solid';
    bgOpts.color = '#101a29'; /* ui-tokens-allow 不透明视频底色 */
  }
  const bgScale = drawVideoFrame._bgScale;
  if (bgScale > 0 && bgOpts && typeof bgOpts.blur === 'number' && bgOpts.blur > 0) bgOpts.blur = bgOpts.blur * bgScale;
  paintVizBg(ctx, W, H, bgOpts);
  // ★ ④ 与实时统一：只算**真正在发声**的轨（静音轨不点亮），而不是遍历整份谱面
  if (!drawVideoFrame._state) drawVideoFrame._state = {};
  const st = drawVideoFrame._state;
  if (st.noteSong !== s || st.pedal !== frameLayout.pedal || !st.noteIndex) {
    st.noteSong = s;
    st.pedal = frameLayout.pedal;
    st.noteIndex = buildActiveIndex(s, st.pedal);
  }
  const activeNotes = activeNotesAt(s, tick, {
    index: st.noteIndex, pitchedOnly:true,
    mute: (s.tracks || []).filter((tr) => tr.muted).map((tr) => tr.index),
    solo: VE.track === 'melody' ? (vf.melodyTrack != null ? vf.melodyTrack : -1) : -1,
  });
  // 能量包络与实时视图同算法（viz.rmsAt ↔ viz.rmsFromBytes），这里从已解码的音频缓冲取，
  // 因此导出画面与实时预览的「随音乐脉动」是同一套视觉语言且逐帧可复现。
  // ★ ③ 按**秒**平滑：dt = 1/fps，与实时的 rAF 间隔同量纲（旧的逐帧系数在两条链路
  //   上时间常数不同 ⇒ 脉动快慢/幅度对不上）
  st.energy = smoothEnergyDt(st.energy, vf.signal?.rms ?? rmsAt(audioBuf, audioSec), 1 / (VE.fps || 30));
  // ★ 读用户同一份偏好（原来写死 zoom:1 / colorScheme:0，导出与实时看到的不是同一套密度与配色）
  if (!drawVideoFrame._prefs || !VE.veBusy) {
    try { drawVideoFrame._prefs = JSON.parse(localStorage.getItem('fufumidi_viz') || '{}') || {}; }
    catch (e) { drawVideoFrame._prefs = {}; }
  }
  const prefs = drawVideoFrame._prefs;
  const opts = {
    state: st,
    tier: ({low:0,medium:1,high:2})[snapshot?.fx?.exportTier ?? bg.fx.exportTier] ?? 2,
    layout: frameLayout,
    // ★ ⑤ 与实时统一：读「可视化」页持久化的同一份偏好（原来写死 zoom:1 / colorScheme:0，
    //   用户在瀑布流里调的缩放与配色，导出的成片一概不认）
    zoom: (typeof prefs.zoom === 'number' && isFinite(prefs.zoom)) ? prefs.zoom : 1,
    colorScheme: (typeof prefs.colorScheme === 'number') ? prefs.colorScheme : 0,
    // 背景已经在上面铺满整帧了，瀑布只画音符（'keep' = 不动背景），
    // 否则它会在自己那块区域再清一次/再铺一次，仪表盘的下半块就跟上半块断层。
    bg: { mode: 'keep' },
    showLyrics: false, // The compositor draws the subtitle once.
    lyricAt: '',
    activeNotes,
    energy: st.energy,
    // ★ 视效开关也走同一份设置：以前只有背景同源，开关若只在实时视图生效，
    //   用户在预览里调的 3D 键盘/粒子，导出的成片又是一副样子（与背景那次是同一类缺陷）
    fx: snapshot?.fx ?? vizBg.fxOpts(),
    theme: snapshot?.theme ?? vizBg.vizTheme(),
    ssaa: snapshot?.ssaa ?? vizBg.ssaa,   // 导出超采样（对标 Pianola 的 supersampling）：离线渲染不抢实时预算
  };
  const drawPanelBg = (x, y, w2, h2, title, sub, dot) => {
    ctx.save();
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = cvar('--surface', '#101826');
    ctx.beginPath(); roundRect(ctx, x, y, w2, h2, 12); ctx.fill();
    ctx.restore();
    ctx.strokeStyle = cvar('--hairline', 'rgba(255,255,255,.08)'); ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = cvar('--ink', '#e8eef7'); ctx.font = '600 12px "Segoe UI", "Microsoft YaHei", sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const titleWidth = ctx.measureText(title).width;
    ctx.fillText(title, x + 14, y + 15, w2 - 20);
    ctx.fillStyle = dot; ctx.beginPath(); ctx.arc(x + 8, y + 15, 3.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = cvar('--stone', '#5d6b82'); ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif'; ctx.textAlign = 'right';
    if (titleWidth + ctx.measureText(sub).width + 36 <= w2) ctx.fillText(sub, x + w2 - 12, y + 15);
    ctx.strokeStyle = cvar('--hairline', 'rgba(255,255,255,.08)');
    ctx.beginPath(); ctx.moveTo(x + 1, y + 27); ctx.lineTo(x + w2 - 1, y + 27); ctx.stroke();
  };
  if (mode === 'waterfall') {
    drawWaterfall2(ctx, W, H, s, tick, opts);
  } else {
    // 仪表盘：顶部瀑布 + 底部三卡片
    // ★ ⑥ 与实时统一：实时那边瀑布是画在**卡片**里的（圆角 + 发丝描边 + --canvas 底），
    //   导出原来直接铺满整帧 ⇒ 对比度、层次、边缘观感都不同。这里把同一层卡片画出来，
    //   并把绘制原点平移到卡片内（否则内容还是从 0,0 起画，会被裁掉顶部）。
    const cardR = 12, cx0 = pad, cy0 = pad, cw0 = W - pad * 2, ch0 = rollH - pad;
    // 外观页壁纸已经铺满整帧；仪表盘卡片不要再用不透明底色把它整块盖住，
    // 否则预览/成片看起来仍然“没有壁纸”。保留一层半透明底保证音符对比度。
    ctx.save();
    ctx.globalAlpha = 0.62;
    ctx.fillStyle = cvar('--canvas', '#0b1220');
    ctx.beginPath(); roundRect(ctx, cx0, cy0, cw0, ch0, cardR); ctx.fill();
    ctx.restore();
    ctx.strokeStyle = cvar('--hairline', 'rgba(255,255,255,.08)'); ctx.lineWidth = 1;
    ctx.beginPath(); roundRect(ctx, cx0, cy0, cw0, ch0, cardR); ctx.stroke();
    // Keep the outer export scale active for the lower panels and captions.
    ctx.save();
    try {
      ctx.beginPath(); roundRect(ctx, cx0, cy0, cw0, ch0, cardR); ctx.clip();
      ctx.translate(cx0, cy0);
      drawWaterfall2(ctx, cw0, ch0, s, tick, opts);
    } finally { ctx.restore(); }
    const cards = {
      spectrum: { title: t('频谱瀑布'), sub: t('竖直下落'), dot: cvar('--accent', '#4f9dff'), draw: (cx, cy, cw, chh) => vf.signal ? paintFrequency(ctx,cw,chh,vf.signal.history,16000) : drawVizSpectrum(ctx, cw, chh, audioBuf, audioSec) },
      scope: { title: t('波形示波器'), sub: t('时域'), dot: themeColor('--t-info', '#5ac8fa'), draw: (cx, cy, cw, chh) => vf.signal ? paintWave(ctx,cw,chh,[vf.signal.left,vf.signal.right],48000) : drawVizScope(ctx, cw, chh, audioBuf, audioSec) },
      chord: { title: t('实时和弦'), sub: t('播放同步'), dot: themeColor('--data-6', '#b48ef0'), draw: (cx, cy, cw, chh) => drawVizChord(ctx, cw, chh, activeNotes) },
    };
    layout.cards.forEach(({ id, x, y, w, h }) => {
      const card = cards[id];
      drawPanelBg(x, y, w, h, card.title, card.sub, card.dot);
      ctx.save();
      ctx.beginPath(); ctx.rect(x + 8, y + 30, w - 16, h - 36); ctx.clip();
      ctx.translate(x + 8, y + 30);
      if (id !== 'chord' && !audioBuf && !vf.signal) {
        ctx.font = '12px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(t('暂无音频数据'), (w - 16) / 2, (h - 36) / 2, w - 24);
      } else card.draw(x + 8, y + 30, w - 16, h - 36);
      ctx.restore();
    });
  }
}

function roundRect(ctx, x, y, w, h, r) {
  squirclePath(ctx, x, y, w, h, r);
}
function collectVideoLyrics(s) {
  return (s?.tracks || []).flatMap(tr => (tr.events || []).filter(e => e.type === 'lyric' && e.text))
    .sort((a, b) => a.tick - b.tick);
}
const videoLyrics = computed(() => collectVideoLyrics(song.value));
function lyricAtTick(s, tick) {
  const events = s === song.value ? videoLyrics.value : collectVideoLyrics(s);
  let lo = 0, hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  return events[lo - 1]?.text || '';
}
/* 诊断钩子（只读用途，与 window.__fufumidiVizEnergy 同类）：
 * 用**导出同一条链路**（同一个 drawVideoFrame / 同一个逻辑尺寸 / 同一份背景缓存）渲染一帧，
 * 回报绘制耗时与 PNG，供自动化比对「导出画面 vs 实时画面」并量化单帧成本。
 * 不参与导出逻辑，也不留下状态（画完把 VE.visual 还原）。
 * 用法：window.__fuVizRender({ w: 1920, h: 1080, sec: 25, reps: 10 }) */
if (typeof window !== 'undefined') {
  window.__fuVizRender = (o) => {
    o = o || {};
    const s = videoSong.value;
    if (!s) return { error: 'no-song' };
    const W = Number(o.w) || 1920, H = Number(o.h) || 1080;
    if (!fitsVideoFrame(W,H)) return { error:'VIDEO_RESOLUTION' };
    const sec = Number(o.sec) || 0;
    const tick = s.secToTick(sec);
    // o.canvas：允许调用方指定画布（性能基准要复用导出的那块录制画布，量真实链路）
    const c2v = o.canvas || document.createElement('canvas');
    if (c2v.width !== W || c2v.height !== H) { c2v.width = W; c2v.height = H; }
    const c2 = c2v.getContext('2d');
    // 假音频缓冲：rmsAt 会返回 normalizeRms(o.rms)，默认 0.10 → 能量约 0.38。
    // 长度必须覆盖 sec（rmsAt 取的是 [sec, sec+40ms] 这段），否则取到越界一律返回 0，
    // 看上去像「导出没有能量光晕」，其实是探针自己给的缓冲太短。
    const rms = (typeof o.rms === 'number') ? o.rms : 0.10;
    const fakeLen = Math.max(1, Math.ceil(44100 * (sec + 1)));
    const fake = { sampleRate: 44100, duration: 1e6,
      getChannelData: () => { const a = new Float32Array(fakeLen); a.fill(rms); return a; } };
    const vf = { winSec: 8, melodyTrack: 0, lyricAt: o.lyric || '', pct: Number(o.pct) || 0 };
    const prevVisual = VE.visual;
    if (o.visual) VE.visual = o.visual;
    drawVideoFrame._state = null; disposeVideoReplica();
    drawVideoFrame._prefs = null;
    const ds = H / VIZ_REF_H;
    drawVideoFrame._bgScale = ds / VIZ_REF_DPR;
    const doFlush = o.flush !== false;
    const step = (stateful) => {
      c2.setTransform(1, 0, 0, 1, 0, 0);
      c2.save(); c2.scale(ds, ds);
      drawVideoFrame(c2, W / ds, VIZ_REF_H, tick, s, fake, vf, sec);
      c2.restore();
      // ★ Canvas2D 的绘制命令是**延迟执行**的：只包 performance.now() 量到的是「提交命令」
      //   的时间。getImageData 会把管线冲干净，量到的才是真实单帧成本。
      //   flush:false 用来分离「提交」与「光栅化」。
      if (doFlush) c2.getImageData(0, 0, 1, 1);
      if (!stateful) { drawVideoFrame._state = null; disposeVideoReplica(); }
    };
    step(false);
    const reps = Math.max(1, Number(o.reps) || 1);
    const t0 = performance.now();
    for (let i = 0; i < reps; i++) step(true);
    const ms = (performance.now() - t0) / reps;
    const out = { ms: Math.round(ms * 10) / 10, w: W, h: H, tick, sec,
      logical: [Math.round(W / ds), VIZ_REF_H], visual: o.visual || prevVisual,
      energy: drawVideoFrame._state && drawVideoFrame._state.energy };
    VE.visual = prevVisual;
    if (o.png !== false) out.url = c2v.toDataURL('image/png');
    return out;
  };
}
function cancelVideo() {
  VE.veCancel = true;
  if (drawVideoFrame._score) scoreVideo.value?.stop();
  if(source.value)source.value.pages.dispose();
}

async function renderVideo() {
  const s = videoSong.value;
  const bridge = window.fuBridge;
  const item=source.value;
  if (!s) { toast(usingAudio.value?t('无法读取音频'):t('请先载入 MIDI 文件'), 'warn'); return; }
  if (VE.veBusy || !videoReady.value) return;
  if (item && (!bridge?.videoExportBegin || !bridge?.videoExportEnd)){
    toast(t('请在桌面版中导出音频视频'),'warn');return;
  }
  const exportName=item?.title||s.name;
  const withSignal=signalNeeded(item);
  stopVideoPreview();
  const score = scrollScore.value ? scoreVideo.value.scene : null;
  let streamId = null, activeEncoder = null, capture = null;
  let cv = null;   // 录制画布：finally 里要负责把它从 DOM 摘掉
    if (typeof MediaRecorder === 'undefined' && typeof VideoEncoder === 'undefined') { toast(t('视频导出不可用（当前内核不支持）'), 'err'); return; }
  drawVideoFrame._score = score;
  drawVideoFrame._layout = visualLayout(vizBg.layout);
  drawVideoFrame._stage = replicaVizPrefs(true);
  drawVideoFrame._template = VE.template;
  drawVideoFrame._appearance = {
    background: vizBg.drawOpts(true), fx: vizBg.fxOpts(), theme: vizBg.vizTheme(), ssaa: vizBg.ssaa,
  };
  try { drawVideoFrame._prefs = JSON.parse(localStorage.getItem('fufumidi_viz') || '{}') || {}; }
  catch (_) { drawVideoFrame._prefs = {}; }
  const checkCancelled = () => {
    if (VE.veCancel) throw new DOMException('Video export cancelled', 'AbortError');
  };
  VE.veBusy = true; VE.veProgress = 0; VE.veStage = item?t('准备原始音轨'):t('准备音频（离线渲染）…'); VE.veCancel = false;
  nextTick(() => {
    if (pageActive && VE.veBusy && !creation.opened && videoJob.value?.offsetWidth) {
      videoJob.value.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
  });
  try {
    const { w:W, h:H } = videoPixels.value;
    // 视频时长与起始（需在音频切片渲染前确定）
    const fps = VE.fps || 30;
    const startSec = videoStart.value;
    const local=item?audioVideoWindow(item.row,startSec,videoDuration.value,audioRate.value,item.clock):null;
    const sec = local?.seconds ?? videoDuration.value - startSec;
    if (!sec) { toast(t('没有可导出的音符'), 'warn'); return; }
    // ★ 时长不再设上限（用户明确要求）：新链路是 WebCodecs 逐帧编码 + 流式落盘——
    //   机器多快就多快，成片不再受实时约束，编码产物也直接写进临时文件，
    //   不会像旧链路那样把整段视频堆在内存里。
    // The selected score excerpt begins at media time startSec. PCM and
    // output PTS start at zero, while note positions remain in source time.
    // 1) 离线渲染音频：按导出范围切片（[startSec, startSec+sec] 归一化），
    //    与视频长度严格一致，避免整曲渲染后截断导致音乐「被切断/变快」
    const rendered = local ? null : await renderAudioBuffer(s, { video: true, tail: 0, rate: 44100, scale: 1, mode: preset.value, startSec, endSec: startSec + sec, checkCancelled, onProgress: (p) => { VE.veProgress = Math.min(10, Math.round(p * 10)); } });
    checkCancelled();
    VE.veProgress = 10;
    const buf = local ?? videoPcmWindow(rendered, startSec, startSec + sec);
    const wavBytes = local ? null : await videoWav(buf, (p) => {
      checkCancelled();
      VE.veProgress = 10 + Math.round(p * 10);
    });
    checkCancelled();
    VE.veProgress = 20;
    VE.veStage = t('后台渲染中（可继续使用应用）…');
    const bitrate = VE.quality === 'low' ? 4e6 : VE.quality === 'high' ? 16e6 : (VE.quality === 'custom' ? (VE.bitrate * 1e6) : 8e6);
    // ---- 编码路线：优先 WebCodecs + 硬件编码器（GPU），不支持时回退 MediaRecorder ----
    const codec = await pickVideoCodec(W, H, fps, bitrate);
    checkCancelled();
    // 画布：WebCodecs 路径**不必挂进 DOM**（VideoFrame 直接读画布缓冲）；
    // 只有 MediaRecorder 回退路径需要它参与合成，才放进右下角 2×2 的隐形位置。
    cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    if (!ctx) throw new Error(t('视频画布不可用'));
    const muxAudio=local?.mux ?? {audio:wavBytes};
    const melodyTrack = (s.tracks||[]).findIndex((tr) => tr.isDrum === false && !/bass|贝斯|低音/.test(tr.name || ''));
    const clock = videoClockFor(buf, fps);
    const totalFrames = clock.frames;
    const ds = H / VIZ_REF_H;
    drawVideoFrame._bgScale = ds / VIZ_REF_DPR;   // 背景模糊随分辨率等比（见 drawVideoFrame）
    // 每次导出都从干净的帧间状态起笔（粒子 / 能量包络 / 上次绘制时刻）。
    // 否则预览或其他导出遗留的粒子会让同一份工程两次导出的画面不一致。
    drawVideoFrame._state = null; disposeVideoReplica();
    // 预热背景位图缓存：底图（模糊 + cover 裁切）在第一帧之前先烘一次。
    try {
      const b0 = { ...drawVideoFrame._appearance.background };
      if (b0 && typeof b0.blur === 'number' && b0.blur > 0) b0.blur = b0.blur * (ds / VIZ_REF_DPR);
      ctx.save(); ctx.scale(ds, ds);
      paintVizBg(ctx, W / ds, VIZ_REF_H, b0);
      ctx.restore();
    } catch (e) { console.warn('[video] 背景预热失败：', e); }
    /** 画一帧。el = 相对导出区间起点的内容秒数（音频已按区间归一化，从 0 起）。
     *  ★ 与实时同尺度（观感差距的**主因**）且**不动物理缓冲**：
     *  瀑布流里有绝对像素常量（琴键条上限 120、一小节 120px、发光 20、字号 10…），
     *  只有在「逻辑高度 ≈ 实时画布高度（实测 534）」时才与实时一致。
     *  导出原来把物理像素当逻辑单位，导致琴键条太矮、
     *  一屏塞 36 秒音乐、音符变成细丝 —— 与实时画面完全不是一幅画。
     *  这里固定逻辑高度 = VIZ_REF_H，用 ctx.scale 映射到物理像素。 */
    const mediaTime = el => local ? local.audioTime(el) : Math.min(startSec + Math.min(el,(buf.length-1)/buf.sampleRate),s.totalSec);
    const preload = async el => {
      const pos=mediaPosition(item?.clock,mediaTime(el));
      if (withSignal)await item.pages.ensure(pos.time);
      checkCancelled();
      if (!score || pos.outside)return;
      const ready=await score.preload(pos.sec);
      checkCancelled();
      if (!ready)throw new Error(t('乐谱画布不可用，请重试'));
    };
    const drawOne = (el, finalFrame = false) => {
      const time=mediaTime(el);
      const signal=withSignal?item.pages.read(time):null;
      if(withSignal && !signal)throw Error(t('读取音频画面失败，请重试'));
      const frame=item?audioFrame(item,time,signal,lyricAtTick):null;
      const nowSec=frame?.sec??time;
      const tick=frame ? frame.tick : s.secToTick(nowSec);
      const vf={winSec:8,melodyTrack,...(frame||{lyricAt:lyricAtTick(s,tick)}),pct:finalFrame ? 1 : el/sec,remaining:sec-el};
      ctx.save();
      try {
        ctx.scale(ds, ds);
        drawVideoFrame(ctx,W/ds,VIZ_REF_H,tick,s,item?null:buf,vf,nowSec,Math.min(el,(buf.length-1)/buf.sampleRate));
      } finally { ctx.restore(); }
    };
    if (codec && bridge && bridge.videoExportBegin) {
      // ================= 新链路：GPU 硬件编码 + 流式落盘 =================
      const begin = await bridge.videoExportBegin({ container: 'h264', width:W, height:H,
        estimatedBytes: Math.ceil((codec.config.bitrate || bitrate) * clock.seconds / 8) });
      if (!begin || !begin.ok) throw new Error((begin && begin.error) || 'export-begin-failed');
      streamId = begin.id;
      const report = videoProgressReporter(bridge, begin);
      await report(VE.veProgress);
      checkCancelled();
      VE.veStage = t('逐帧编码中…');
      let pending = [], pendingBytes = 0, encErr = null;
      // 编码产物按 4 MB 一批写盘：既不让内存堆积，也不至于每帧一次 IPC
      const flushOut = async (force) => {
        if (!pendingBytes || (!force && pendingBytes < 4 * 1024 * 1024)) return;
        const out = new Uint8Array(pendingBytes);
        let off = 0;
        for (const c of pending) { out.set(c, off); off += c.length; }
        pending = []; pendingBytes = 0;
        const w = await bridge.videoExportWrite(streamId, out);
        if (w?.canceled) VE.veCancel = true;
        if (!w?.ok) encErr = encErr || new Error(w?.error || 'write-failed');
      };
      const enc = new VideoEncoder({
        output: (chunk) => { const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d); pending.push(d); pendingBytes += d.length; },
        error: (e) => { encErr = encErr || e; },
      });
      activeEncoder = enc;
      enc.configure(codec.config);
      const KEY_EVERY = Math.max(1, Math.round(fps * 2));
      const t0 = performance.now();
      let lastUpdate = t0;
      for (let i = 0; i < totalFrames; i++) {
        if (VE.veCancel || encErr) break;
        if (score || withSignal) await preload(clock.at(i));
        drawOne(clock.at(i), i + 1 === totalFrames);
        const frame = new VideoFrame(cv, clock.frame(i));
        try { enc.encode(frame, { keyFrame: i % KEY_EVERY === 0 }); }
        finally { frame.close(); }
        // 背压：编码队列积压时等 dequeue，避免长片把编码器内部队列顶爆
        await drainVideoQueue(enc, waitEncoder, () => { checkCancelled(); if (encErr) throw encErr; });
        await flushOut(false);
        if ((i & 15) === 0 || i + 1 === totalFrames || performance.now() - lastUpdate >= 100) {
          lastUpdate = performance.now();
          const done = (i + 1) / totalFrames;
          VE.veProgress = await report(frameProgress(done));
          const el = (performance.now() - t0) / 1000;
          const eta = done > 0.02 ? Math.round(el / done - el) : 0;
          VE.veStage = t('逐帧编码中…') + (eta > 1 ? ' · ' + t('剩余约') + ' ' + eta + 's' : '');
          await new Promise((r) => setTimeout(r, 0));   // 让进度条有机会刷新
        }
      }
      checkCancelled();
      try { await enc.flush(); } catch (e) { encErr = encErr || e; }
      try { enc.close(); } catch (e) {}
      checkCancelled();
      await flushOut(true);
      checkCancelled();
      if (encErr) throw encErr;
      VE.veFinalizing = true;
      VE.veProgress = 97;
      VE.veStage = t('封装为 MP4…');
      // ★ 编码产物是 Annex B 裸 H.264，主进程用 -c:v copy 直接封装 —— 不再跑 libx264 重编码
      // 按采样长度截取，不把不足一帧的尾音扩展到下一帧边界。
      const r = await bridge.videoExportEnd({ id: streamId, fps, duration: clock.seconds, ...muxAudio, name: exportName });
      streamId = null;
      if (r && r.ok) { toast(t('视频已导出：') + (r.path || ''), 'ok'); recordExport({ kind: 'Video', name: (exportName || 'video') + '.mp4', path: r.path || '' }); }
      else if (r?.canceled) { VE.veStage = t('已取消'); return; }
      else throw new Error(r?.error || 'video-export-failed');
    } else {
      // ================= 回退链路：MediaRecorder（实时）+ 流式落盘 =================
      if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) throw new Error('no-recorder');
      VE.veStage = t('实时录制，可能丢帧或出现音画偏差');
      toast(VE.veStage, 'warn');
      if (score || withSignal)await preload(0);
      toast(t('已切换为实时录制，负载过高可能造成画面延迟'),'warn');
      // 录制画布必须挂到 DOM 并留在视口里：移出视口时合成器呈现延迟可达 300ms+，
      // 自动捕获会把「时间戳=捕获时刻、内容=δ 之前绘制」的帧写进视频（实测音频领先画面 ~340ms）。
      // 放在右下角、2×2 CSS 像素、几乎全透明：参与合成、用户看不见；抓的是像素缓冲 W×H。
      cv.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:0.01;z-index:-1;pointer-events:none;';
      document.body.appendChild(cv);
      let mstream = cv.captureStream(0);
      let vtrack = mstream.getVideoTracks()[0];
      const canManual = !!(vtrack && typeof vtrack.requestFrame === 'function');
      if (!canManual) {
        mstream.getTracks().forEach(track => track.stop());
        mstream = cv.captureStream(fps);
        vtrack = null;
      }
      capture = mstream;
      let rec = null, recOpts = null;
      for (const m of ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']) {
        if (!MediaRecorder.isTypeSupported(m)) continue;
        for (const br of [bitrate, Math.max(1e6, Math.floor(bitrate * 0.6)), 2e6]) {
          try { recOpts = { mimeType: m, videoBitsPerSecond: br }; rec = new MediaRecorder(mstream, recOpts); break; } catch (e) {}
        }
        if (rec) break;
      }
      if (!rec) throw new Error('no supported mime');
      const begin = (bridge && bridge.videoExportBegin) ? await bridge.videoExportBegin({ container: 'webm', width:W, height:H,
        estimatedBytes: Math.ceil((rec.videoBitsPerSecond || recOpts.videoBitsPerSecond) * sec / 8) }) : null;
      if (bridge?.videoExportBegin && !begin?.ok) throw new Error(begin?.error || 'export-begin-failed');
      streamId = begin?.id ?? null;
      const report = videoProgressReporter(bridge, begin);
      await report(VE.veProgress);
      checkCancelled();
      const blobChunks = [];
      let writeChain = Promise.resolve(), streamError = null, stopped = null;
      const armRecorder = (r) => {
        r.ondataavailable = (e) => {
          if (!e.data || !e.data.size) return;
          if (!streamId) { blobChunks.push(e.data); return; }
          writeChain = writeChain.then(async () => {
            if (streamError) return;
            const b = new Uint8Array(await e.data.arrayBuffer());
            const result = await bridge.videoExportWrite(streamId, b);
            if (result?.canceled) VE.veCancel = true;
            if (!result?.ok) throw new Error(result?.error || 'write-failed');
          }).catch(error => { streamError = error; });
        };
        r.onerror = e => { streamError = e.error || new Error('recording-failed'); };
        stopped = new Promise((res) => { r.onstop = res; });
      };
      // ★ 两段式录制：先起一个「预热录制器」等它度过冷启动（首个 dataavailable 约 0.6~0.8s）、
      //   停掉丢弃数据；再在同一媒体流上新建正式录制器并立即起钟、画第 0 帧。
      //   旧代码是在同一个录制器上等完冷启动再起钟：MediaRecorder 时间轴从 start() 起算，
      //   内容整体被推迟 ~0.7s，主进程再按 duration=1.0s 裁剪后只剩首帧 + 末尾 ~0.3s 的 8 帧
      //   （实测 9 帧/5.5fps；requestFrame 稳定 24fps、录制器并未丢帧，换 VP8 也同样 9~10 帧）。
      //   而单纯去掉等待也不行：直接开画会撞上录制器起始阶段的丢帧窗口（约 0.4~0.65s，
      //   Chromium 帧队列 >10 即丢帧），1.0s 成片仅 16~20 帧；先预热再新建录制器可稳定 24 帧。
      rec.start(500);
      await new Promise((res) => {
        let done = false;
        const fin = () => { if (done) return; done = true; try { rec.removeEventListener('dataavailable', fin); } catch (e) {} res(); };
        try { rec.addEventListener('dataavailable', fin); } catch (e) {}
        setTimeout(fin, 800);
      });
      await new Promise((res) => { rec.onstop = res; try { rec.stop(); } catch (e) { res(); } });
      checkCancelled();
      rec = new MediaRecorder(mstream, recOpts);
      armRecorder(rec);
      rec.start(500);
      const start = performance.now();
      const stopRec = () => { try { if (rec.state !== 'inactive') rec.stop(); } catch (e) {} setTimeout(() => { try { mstream.getTracks().forEach((t2) => t2.stop()); } catch (e) {} }, 300); };
      const ivMs = Math.max(16, Math.round(1000 / fps));
      await new Promise((resolve) => {
        let drawDurEst = 16;
        // 尾部保护：录制器 stop() 之前还会丢掉最后 ~0.3 秒的帧，多跑一小段，
        // 让成片被 -shortest 按音频长度（= 目标时长）截断 —— 正好截在内容 sec 处。
        const TAIL_PAD = 0.6;
        let drawing = false;
        const step = async () => {
          if (drawing) return;
          const t1 = performance.now();
          const elRaw = (t1 - start) / 1000;
          const el = elRaw + drawDurEst / 1000;
          if (VE.veCancel || streamError || el >= sec + TAIL_PAD) { if (VE.veTimer) { clearInterval(VE.veTimer); VE.veTimer = null; } stopRec(); resolve(); return; }
          drawing = true;
          try {
            if (score || withSignal)await preload(Math.min(el,sec));
            drawOne(Math.min(el, sec));
            VE.veProgress = await report(frameProgress(elRaw / sec));
          } catch (error) { streamError = error; return; }
          finally { drawing = false; }
          if (canManual) { try { vtrack.requestFrame(); } catch (e) {} }
          drawDurEst = Math.min(400, drawDurEst * 0.7 + (performance.now() - t1) * 0.3);
        };
        VE.veTimer = setInterval(step, ivMs);
        step();
      });
      await stopped;
      await writeChain;
      checkCancelled();
      if (streamError) throw streamError;
      VE.veProgress = 97;
      await report(97);
      checkCancelled();
      VE.veFinalizing = true;
      VE.veStage = t('转码为 MP4…');
      if (streamId) {
        const r = await bridge.videoExportEnd({ id: streamId, fps, duration: sec, ...muxAudio, name: exportName });
        streamId = null;
        if (r && r.ok) { toast(t('视频已导出：') + (r.path || ''), 'ok'); recordExport({ kind: 'Video', name: (exportName || 'video') + '.mp4', path: r.path || '' }); }
        else if (r?.canceled) { VE.veStage = t('已取消'); return; }
        else throw new Error(r?.error || 'video-export-failed');
      } else {
        const webm = new Blob(blobChunks, { type: 'video/webm' });
        const data = new Uint8Array(await webm.arrayBuffer());
        if (bridge && bridge.transcodeVideo) {
          const r = await bridge.transcodeVideo(data, wavBytes, { name: s.name, fps, duration: sec });
          if (r && r.ok) { toast(t('视频已导出：') + (r.path || ''), 'ok'); recordExport({ kind: 'Video', name: (s.name || 'video') + '.mp4', path: r.path || '' }); }
          else if (r?.canceled) { VE.veStage = t('已取消'); return; }
          else throw new Error(r?.error || 'video-export-failed');
        } else {
          const a = document.createElement('a');
          a.download = (s.name || 'FuFumidi-video') + '.webm'; a.href = URL.createObjectURL(webm); a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
          toast(t('已导出 WebM（桌面版可转 MP4）'), 'ok');
          recordExport({ kind: 'Video', name: (s.name || 'FuFumidi-video') + '.webm', path: '' });
        }
      }
    }
    VE.veProgress = 100;
    VE.veStage = t('完成');
  } catch (e) {
    if ((VE.veCancel || e?.name === 'AbortError') && !VE.veFinalizing) {
      VE.veStage = t('已取消');
      toast(t('导出已取消'), 'warn');
    } else toast(t('视频导出失败：') + String(e.message || e), 'warn');
  } finally {
    if (VE.veTimer) { clearInterval(VE.veTimer); VE.veTimer = null; }
    if (activeEncoder && activeEncoder.state !== 'closed') activeEncoder.close();
    capture?.getTracks().forEach(track => track.stop());
    if (streamId) await bridge.videoExportAbort(streamId).catch(() => {});
    try { if (cv && cv.remove) cv.remove(); } catch (e) {}
    drawVideoFrame._appearance = drawVideoFrame._state = drawVideoFrame._score = null;
    disposeVideoReplica();
    if (!pageActive && !document.querySelector('.viz-page')) vizBg.setWallActive(false);
    VE.veBusy = VE.veFinalizing = false;
    seekPreview(previewTime.value);
  }
}
</script>

<template>
  <div class="page convert-view">
    <CreationHeading tab="convert" :detail="t('音频导出 · 本地离线渲染 · 浏览器直接下载 WAV')" />

    <div class="conv-switch">
      <button v-for="[id,icon,label] in [['single','render',t('单项渲染')],['publish','export',t('作品发布')],['recipes','task',t('批处理配方')]]" :key="id"
        :data-render-tab="id" :aria-pressed="creation.renderTab===id&&!usingAudio" :disabled="changingSource" @click="chooseTab(id)">
        <Icon :name="icon" :size="15"/>{{label}}
      </button>
      <button v-if="av.bridge" type="button" data-audio-render :aria-pressed="usingAudio" :disabled="changingSource"
        @click="avUi.current ? av.select(avUi.current) : av.browse('library')">
        <Icon name="audioFile" :size="15"/>{{t('音频视频')}}
      </button>
    </div>
    <div v-if="usingAudio" class="conv-info-bar av-source" :inert="VE.veBusy" data-audio-source>
      <div class="conv-source">
        <Icon name="audioFile" :size="18"/>
        <b class="conv-song" :title="avUi.row?.displayName">{{ avUi.row?.title||avUi.row?.displayName||t('未加载曲目') }}</b>
        <span v-if="videoLength" class="conv-source-time">{{videoClock(videoLength)}}</span>
        <span v-if="avUi.linked && avUi.confirmed" class="conv-song">+ {{ avUi.choice.midi.name }}</span>
        <button type="button" class="btn" @click="av.browse('library')">{{t('前往曲库')}}</button>
      </div>
      <div class="av-segment" role="group" :aria-label="t('画面来源')">
        <button class="btn" data-plain :aria-pressed="avUi.pure" @click="av.select(avUi.row)">{{t('音频画面')}}</button>
        <button class="btn" data-link :aria-pressed="avUi.linked" @click="avUi.confirmed?av.select(avUi.row,true):av.browse('link')">{{ avUi.confirmed?t('MIDI 联动'):t('关联 MIDI') }}</button>
      </div>
      <button type="button" v-if="avUi.linked" class="btn" @click="av.browse('link')">{{ t('调整对齐') }}</button>
    </div>
    <div v-else class="conv-info-bar">
      <div class="conv-source">
        <b>{{selection ? (selection.version?t('冻结版本')+' · v'+selection.sequence:t('小节选段')) : t('当前曲目')}}</b>
        <span class="conv-song" :title="song?.name">{{selection?.name || song?.name || t('未加载曲目')}}</span>
        <span v-if="song" class="conv-source-time">{{ videoClock(song.totalSec) }} · {{totalNotes}} {{t('音符')}}</span>
      </div>
      <div v-if="selection" class="conv-measures">
        <label>{{t('起始小节')}}<input class="input" type="number" min="1" :max="maxBar" :disabled="changingSource" :value="selection.region.first" @change="setRange($event.target.valueAsNumber,selection.region.last);$event.target.value=selection.region.first"/></label>
        <label>{{t('结束小节')}}<input class="input" type="number" :min="selection.region.first" :max="maxBar" :disabled="changingSource" :value="selection.region.last" @change="setRange(selection.region.first,$event.target.valueAsNumber);$event.target.value=selection.region.last"/></label>
        <button class="btn" :disabled="changingSource" @click="setRange(1,maxBar)">{{t('整曲')}}</button>
        <button class="btn" :disabled="changingSource" @click="creation.renderSelection=null;chooseTab('single')" >{{t('返回当前曲目')}}</button>
      </div>
      <button class="btn" v-if="(!selection||selection.version)&&app.currentSong?.song" :disabled="changingSource" @click="useEditor">{{t('选择小节')}}</button>
      <button class="btn" v-if="creation.doc" :disabled="changingSource" @click="useProject()">{{t('使用工程选段')}}</button>
      <span v-if="selection?.muted.length" class="conv-silent">{{t('静音轨道')}} · {{selection.muted.length}}</span>
      <span v-if="frozen&&!totalNotes" class="conv-empty">{{t('选段内没有可演奏的音符')}}</span>
    </div>

    <PublicationPanel v-if="creation.renderTab!=='single'" :rendered="frozen" :mode="preset" :options="PRESETS" :rate="rate"
      @source="useEditor" @open="creation.opened=true" @route="chooseTab"/>
    <div v-show="creation.renderTab==='single'" class="conv-duo" :class="{'local-video':usingAudio}">
    <div v-if="!usingAudio" class="conv-col">
    <div class="card conv-form">
      <div class="form-grid">
        <div class="field-row">
          <label>{{ t('音色风格') }}</label>
          <select class="select-input" v-model="preset" style="min-width:150px">
            <option v-for="p in PRESETS" :key="p[0]" :value="p[0]">{{ t(p[1]) }}</option>
          </select>
        </div>
        <div class="field-row">
          <label>{{ t('速度') }}</label>
          <select class="select-input" v-model.number="tempo">
            <option :value="0.5">0.5×</option><option :value="0.75">0.75×</option>
            <option :value="1">{{ t('1×（原速）') }}</option>
            <option :value="1.25">1.25×</option><option :value="1.5">1.5×</option><option :value="2">2×</option>
          </select>
        </div>
        <div class="field-row">
          <label>{{ t('采样率') }}</label>
          <select class="select-input" v-model.number="rate" :disabled="busy || vstBusy">
            <option :value="22050">22050 Hz</option><option :value="44100">44100 Hz</option><option :value="48000">48000 Hz</option>
            <option :value="96000">96000 Hz</option><option :value="192000">192000 Hz</option>
          </select>
        </div>
        <div class="field-row">
          <label>{{ t('导出格式') }}</label>
          <select class="select-input" v-model="exp.format">
            <option v-for="f in EXPORT_FORMATS" :key="f.id" :value="f.id">{{ f.label }}</option>
          </select>
        </div>
        <div class="field-row">
          <label>{{ t('响度目标') }}</label>
          <select class="select-input" v-model="exp.loudness">
            <option v-for="l in LOUDNESS_TARGETS" :key="l.id" :value="l.id">{{ l.label }}</option>
          </select>
        </div>
        <div class="field-row">
          <label>{{ t('16bit TPDF dither') }}</label>
          <input type="checkbox" v-model="exp.dither" :disabled="formatInfo(exp.format).bitDepth !== 16" />
        </div>
        <div class="field-row">
          <label>{{ t('总线限幅（-1 dBFS）') }}</label>
          <input type="checkbox" v-model="exp.limiter" />
        </div>
        <div class="field-row">
          <label>{{ t('分轨导出（每轨一个文件）') }}</label>
          <input type="checkbox" v-model="exp.stems" data-guide="export-stems" />
        </div>
        <div class="field-row" v-if="exp.stems">
          <label :title="t('桌面版默认把分轨打成一个 ZIP，只需选一次保存位置')">{{ t('打包为一个 ZIP（推荐）') }}</label>
          <input type="checkbox" v-model="exp.stemsZip" data-guide="export-stems-zip" />
        </div>
        <div class="field-row">
          <label :title="t('按「视图 → 编排」里放置的片段顺序渲染（需要先编排）')">{{ t('按编排片段导出') }}</label>
          <input type="checkbox" v-model="arrangeExport" :disabled="!hasArrange" />
        </div>
        <div class="field-row gain-row">
          <label>{{ t('输出音量') }}<b style="color:var(--brand-coral)">{{ gain }}%</b></label>
          <NumSlider v-model="gain" :default-value="100" :aria-label="t('输出音量')" :min="0" :max="150" class="range" />
        </div>
      </div>

      <ExportChain v-model="exp.plugins" :disabled="busy || vstBusy" :sample-rate="rate" />
      <div class="conv-est">
        <span class="ce-lbl">{{ t('文件预估') }}</span>
        <span class="ce-val"><b>{{ estSize }}</b><em>· {{ totalNotes }} {{ t('音符') }}</em></span>
      </div>

      <ExportCompatibility v-if="song" :song="song" format="daw" />
      <button class="btn primary big" @click="renderAudio" :data-mcp-sensitive="exp.plugins.some(node => node.type === 'vst3' && node.enabled) ? '' : null" :disabled="busy || vstBusy || !song">
        <Icon name="audioFile" :size="16" />{{ busy ? t('渲染中…') : t('渲染并导出音频') }}
      </button>
      <button class="btn big" style="margin-left:var(--sp-2)" data-guide="export-musicxml"
              @click="exportMusicXML" :disabled="!song || xmlBusy" :title="t('导出 MusicXML（整份总谱，每个声部一条 part）')">
        <Icon name="save" :size="16" />{{ t('导出 MusicXML') }}
      </button>
      <button class="btn big" style="margin-left:var(--sp-2)" data-guide="export-dawproject" @click="exportDawproject" :disabled="!song">
        <Icon name="export" :size="16" />{{ t('导出 DAWproject') }}
      </button>
      <button class="btn big" style="margin-left:var(--sp-2)" data-guide="vst3-render" data-mcp-sensitive @click="quickVst3Render" :disabled="busy || vstBusy" :title="t('可选能力：需自备 pedalboard 宿主与 .vst3 插件')">
        <Icon name="render" :size="16" />{{ t('VST3 离线渲染（实验）') }}
      </button>
      <button class="btn big ghost" style="margin-left:var(--sp-2)" @click="enqueueVst3" data-mcp-sensitive :disabled="busy" :title="t('把插件/输入/输出加入队列，顺序渲染')">
        <Icon name="list" :size="16" />{{ t('加入 VST3 队列') }}{{ vstQueue.length ? ' (' + vstQueue.length + ')' : '' }}
      </button>

      <Transition name="cv">
        <div v-if="busy || done" class="conv-progress" role="progressbar" :aria-label="t('音频导出')" :aria-valuenow="Math.round(progress)">
          <div class="conv-track"><div class="pfill" :style="{ transform: 'scaleX(' + (progress / 100) + ')' }"></div></div>
          <span>{{ progress }}%</span>
        </div>
      </Transition>
      <Transition name="cv">
        <div v-if="done" class="conv-done-tip">✓ {{ t('渲染完成，音频已导出') }}</div>
      </Transition>
    </div>

    </div>
    <div class="conv-col">
    <!-- ==================== 视频 / 可视化导出 ==================== -->
    <div class="card conv-form ve-card">
      <div class="ve-head">
        <b>{{ t('视频 / 可视化导出') }}</b>
        <span v-if="usingAudio" class="muted small">{{avUi.linked?t('原音轨发声，MIDI 只驱动画面'):t('原音轨与画面在本机合成')}}</span>
        <span v-else-if="scrollScore" class="muted small">{{ t('乐谱滚动') }} · MIDI / MusicXML</span>
        <span v-else class="muted small">{{ t('把钢琴卷帘动画 + 频谱/波形/和弦渲染为 MP4 视频（本地 ffmpeg 合成）') }}</span>
      </div>
      <div class="ve-preview-wrap" :class="'ve-tpl-' + VE.template">
        <canvas ref="vePreviewEl" class="ve-preview-canvas" @contextrestored="drawVideoPreview"></canvas>
        <div v-if="avUi.issue" class="ve-preview-empty" role="alert">
          {{avUi.issue}} <button class="btn" @click="av.reload()" :disabled="VE.veBusy">{{t('重试')}}</button>
        </div>
        <div v-else-if="usingAudio && !source" class="ve-preview-empty" role="status">{{t('准备原始音轨')}}</div>
        <div v-else-if="scrollScore && !videoReady" class="ve-preview-empty" role="status">
          {{ scoreVideo?.status || t('乐谱排版中') }}
        </div>
        <div v-else-if="!videoSong" class="ve-preview-empty">{{ t('加载曲目后显示实时预览') }}</div>
      </div>
      <div v-if="videoReady" class="ve-timeline">
        <input type="range" :min="videoStart" :max="videoDuration" step="0.01" :value="previewTime"
          :aria-label="t('视频预览位置')" :aria-valuetext="videoClock(previewTime)"
          :disabled="VE.veBusy" @input="seekPreview($event.target.value)" />
        <span class="small mono">{{ videoClock(previewTime) }} / {{ videoClock(videoDuration) }}</span>
        <button class="btn sm" :disabled="VE.veBusy || !videoDuration || (previewRendering && previewPhase === 'idle')" @click="toggleVideoPreview">
          {{ previewPhase === 'idle' ? t('试听当前位置 10 秒') : previewPhase === 'rendering' ? t('取消准备') : t('停止试听') }}
        </button>
      </div>
      <div class="form-grid ve-form-grid" :inert="VE.veBusy">
        <div class="field-row">
          <template v-if="usingAudio">
            <label for="ve-local-rate">{{ t('播放速度') }} · {{ t('保留音高') }}</label>
            <select id="ve-local-rate" class="select-input" v-model.number="avUi.rate">
              <option v-for="n of [0.5,0.75,1,1.25,1.5,2]" :key="n" :value="n">{{ n }}×</option>
            </select>
          </template>
          <template v-else>
          <label>{{ t('音色风格') }}</label>
          <select class="select-input" v-model="preset" style="min-width:150px">
            <option v-for="p in PRESETS" :key="p[0]" :value="p[0]">{{ t(p[1]) }}</option>
          </select>
          </template>
        </div>
        <div v-if="avUi.pure" class="field-row">
          <label for="ve-spectrum">{{ t('可视化模板') }}</label>
          <select id="ve-spectrum" class="select-input" v-model="avUi.mode">
            <option v-for="[key,name] of audioVisuals" :key="key" :value="key">{{t(name)}}</option>
          </select>
        </div>
        <div v-else class="field-row">
          <label for="ve-visual">{{ t('可视化模板') }}</label>
          <select id="ve-visual" class="select-input" v-model="VE.visual">
            <option value="waterfall">{{ t('瀑布流') }}</option>
            <option value="dash">{{ t('仪表盘') }}</option>
            <option value="orchestra">{{ t('镜头石阶') }}</option>
            <option value="neotrail">{{ t('JMBox 光尾') }}</option>
            <option value="score">{{ t('乐谱滚动') }}</option>
          </select>
          <StoneSceneSelect v-if="VE.visual === 'orchestra'" :disabled="VE.veBusy" />
          <StageStyleControls v-if="VE.visual==='orchestra'||VE.visual==='neotrail'"
            :scene="VE.visual==='neotrail'?'trail':stoneScene" :disabled="VE.veBusy" />
          <small v-if="visualCredit(VE.visual, t)" class="muted">{{ visualCredit(VE.visual, t) }} · {{ t('片尾显示') }}</small>
        </div>
        <ScoreVideoOptions v-if="scrollScore" ref="scoreVideo" :key="usingAudio ? avUi.id : 'midi'" :source="usingAudio ? source?.song : midiVideoSong" :linked="usingAudio"
          :dimensions="videoPixels" :template-name="VE.template" :busy="VE.veBusy"
          :enabled="creation.renderTab === 'single' && !creation.opened"
          @redraw="drawVideoPreview" @changing="stopVideoPreview" @source-change="resetScorePreview" />
        <div class="field-row">
          <label>{{ t('画面比例') }}</label>
          <select class="select-input" v-model="VE.template">
            <option value="landscape">{{ t('横屏 16:9') }}</option><option value="portrait">{{ t('竖屏 9:16') }}</option><option value="subtitle">{{ t('横屏+底部字幕留白') }}</option>
          </select>
        </div>
        <div class="field-row">
          <label for="ve-resolution">{{ t('分辨率') }}</label>
          <select id="ve-resolution" class="select-input" v-model="VE.res" @change="resolutionRestored=false">
            <option value="1280x720">720P</option><option value="1920x1080">1080P</option>
          </select>
          <small v-if="!resolutionRestored" class="muted mono">{{ videoPixels.w }} × {{ videoPixels.h }}</small>
          <small v-if="resolutionRestored" role="status">{{ t('已调整旧版分辨率预设') }} · {{ videoPixels.w }} × {{ videoPixels.h }}</small>
        </div>
        <div class="field-row">
          <label>{{ t('帧率') }}</label>
          <select id="ve-fps" class="select-input" v-model.number="VE.fps">
            <option :value="24">24 fps</option><option :value="30">30 fps</option><option :value="60">60 fps</option>
          </select>
        </div>
        <div class="field-row">
          <label>{{ t('质量') }}</label>
          <select class="select-input" v-model="VE.quality">
            <option value="low">{{ t('低') }}</option><option value="medium">{{ t('中') }}</option><option value="high">{{ t('高') }}</option><option value="custom">{{ t('自定义码率') }}</option>
          </select>
        </div>
        <div class="field-row">
          <label>{{ t('码率') }}{{ t('（') }}Mbps{{ t('）') }}</label>
          <input type="number" min="0.5" step="0.5" class="num-input" v-model.number="VE.bitrate" />
        </div>
        <div v-if="scrollScore || usingAudio" class="field-row">
          <label for="ve-score-from">{{ t('起点（秒）') }}</label>
          <div class="fr-inline">
            <input id="ve-score-from" type="number" min="0" step="0.01" :max="Math.max(0,videoLength-0.01)"
              class="num-input" :value="videoStart"
              @change="scoreFrom=$event.target.valueAsNumber || 0; $event.target.value=videoStart" />
            <button type="button" class="btn sm" :disabled="!videoReady" @click="scoreFrom=Number(previewTime.toFixed(2))">
              {{ t('用预览位置') }}
            </button>
          </div>
        </div>
        <div class="field-row">
          <label>{{ t('时长') }}</label>
          <div class="fr-inline">
            <select id="ve-duration" class="select-input" v-model="VE.durMode">
              <option value="full">{{ t('整首') }}</option><option value="custom">{{ t('自定义（秒）') }}</option>
            </select>
            <input v-if="VE.durMode === 'custom'" id="ve-seconds" type="number" min="1" step="1" class="num-input" v-model.number="VE.durCustom" style="width:84px;flex:0 0 auto" />
          </div>
        </div>
        <div class="field-row">
          <label>{{ t('水印图片') }}</label>
          <div class="fr-inline">
            <button class="btn sm" @click="vePickWatermark">{{ VE.watermark ? t('更换') : t('选择') }}</button>
            <NumSlider v-model="VE.watermarkOpacity" :default-value="50" :aria-label="t('水印不透明度')" :min="0" :max="100" style="flex:1 1 80px;min-width:0" />
          </div>
        </div>
      </div>
      <div class="ve-opts" :inert="VE.veBusy">
        <small v-if="bg.mode === 'transparent' && ['dash','waterfall'].includes(VE.visual)" class="muted">{{ t('MP4 不支持透明背景，预览和导出使用深蓝底色。') }}</small>
        <small v-if="usingAudio && videoReady" class="muted small">{{t('成片时长')}} {{videoClock((videoDuration-videoStart)/audioRate)}}</small>
        <small v-if="!usingAudio && !scoreVideo?.external && videoSong !== song" class="muted">{{ t('视频与音频将跳过静音音符和未参与播放的轨道。') }}</small>
        <label><input type="checkbox" v-model="VE.showProgress" /> {{ t('进度条') }}</label>
        <WaterfallControls v-if="['dash','waterfall'].includes(VE.visual)" compact />
        <VizLayoutControls v-if="['dash','waterfall'].includes(VE.visual)" :dashboard="VE.visual === 'dash'" :disabled="VE.veBusy" />
        <label><input type="checkbox" v-model="VE.showTimecode" /> {{ t('时间码') }}</label>
        <label><input type="checkbox" v-model="VE.showLyrics" /> {{ t('歌词字幕') }}</label>
        <label><input type="checkbox" v-model="VE.showWatermark" /> {{ t('水印') }}</label>
      </div>
      <div ref="videoJob" class="ve-job" :class="{ 'is-rendering': VE.veBusy }">
      <button class="btn primary big" data-export-mp4 @click="renderVideo" :disabled="VE.veBusy || !videoReady">
        <Icon name="video" :size="16" />{{ VE.veBusy ? VE.veStage || t('导出中…') : t('导出视频 MP4') }}
      </button>
      <Transition name="cv">
        <div v-if="VE.veBusy || VE.veProgress === 100" :class="VE.veBusy ? 'conv-progress' : 'conv-complete'" role="progressbar" :aria-label="t('导出视频 MP4')" :aria-valuenow="Math.round(VE.veProgress)" :aria-valuetext="VE.veStage + ' ' + Math.round(VE.veProgress) + '%'">
          <div class="conv-track"><div class="pfill" :style="{ transform: 'scaleX(' + (VE.veProgress / 100) + ')' }"></div></div>
          <span>{{ Math.round(VE.veProgress) }}%</span>
        </div>
      </Transition>
      <Transition name="cv">
        <button v-if="VE.veBusy && !VE.veFinalizing" :disabled="VE.veCancel" class="btn sm danger" @click="cancelVideo">{{ t('取消导出') }}</button>
      </Transition>
      </div>
    </div>
    </div>
    </div>
  </div>
</template>

<style scoped>
.convert-view { padding: var(--page-pad-y) var(--page-pad-x) var(--page-pad-b); }
.conv-switch { display:flex; flex-wrap:wrap; gap:var(--sp-1); margin:0 0 12px; }
.conv-switch button { display:inline-flex; align-items:center; gap:var(--sp-2); border:1px solid transparent; padding:7px 12px; background:none; color:var(--steel); border-radius:var(--r-md); font:inherit; font-weight:600; cursor:pointer; }
.conv-switch button:hover,.conv-switch button[aria-pressed=true] { color:var(--ink); border-color:var(--hairline); background:var(--surface); }
.conv-switch button[aria-pressed=true] { color:var(--accent-ink,var(--ink)); box-shadow:inset 0 -2px var(--accent); }
.conv-info-bar { display: flex; flex-wrap: wrap; gap: var(--sp-3); align-items: center; background: color-mix(in srgb, var(--surface) 42%, transparent); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 8px 14px; margin-bottom: 12px; font-size: var(--fs-md); color: var(--steel); }
.conv-source,.conv-measures,.conv-measures label { display:flex; align-items:center; gap:var(--sp-2); flex-wrap:wrap; }
.conv-source { min-width:0; flex:1 1 228px; }
.conv-source b,.conv-source-time { white-space:nowrap; font-variant-numeric:tabular-nums; }
.conv-song { color:var(--ink); min-width:60px; max-width:350px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.conv-measures input { background:var(--surface); border:1px solid var(--hairline);border-radius:var(--r-sm); color:var(--ink); width:70px; padding:5px; }
.conv-info-bar .btn { padding:5px 10px; font-size:var(--fs-sm); }
.conv-empty,.conv-silent { color:var(--warning-text,var(--ink)); }
.conv-form { display: flex; flex-direction: column; gap: var(--sp-4); }
.form-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: var(--sp-4) var(--sp-5); }
@media (max-width: 720px) { .form-grid { grid-template-columns: 1fr; } }
.field-row { display: flex; flex-direction: column; gap: var(--sp-2); }
.field-row label { font-size: var(--fs-sm); color: var(--steel); font-weight: 600; display: flex; align-items: center; gap: var(--sp-2); }
/* ★ 全局 styles.css 的 .field-row 是「设置面板」那一套（label 左 / 控件右 / space-between + 分隔线），
   会一路继承进这张卡片。一旦某一行被内容更高的邻居撑高（比如「背景」），space-between 就把标签和
   控件分别顶到行的上下两端 —— 实测 163px 高的行里两者相距 110px，看着像控件飞出去了。
   下面几条把卡片范围内的 .field-row 重置成「标签在上、控件紧跟其下」。 */
.ve-card .form-grid { align-items: start; row-gap: var(--sp-4); }
.ve-card .field-row { justify-content: flex-start; align-items: stretch; gap: var(--sp-2); padding: 0; border-bottom: 0; }
.ve-card .field-row:hover { background: none; }
/* 内容多的格子（背景：模式 chip + 换图 + 两条滑杆 + 说明）整行铺满，内部横向排 */
.ve-card .field-row.is-wide { grid-column: 1 / -1; }
.ve-bg-inline { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2) var(--sp-4); }
.ve-bg-inline .ve-bg-sliders { flex: 1 1 280px; min-width: 220px; margin-top: 0; }
/* 一行内并排的控件（时长 + 秒数、水印按钮 + 不透明度） */
.fr-inline { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.fr-inline .select-input { flex: 1 1 auto; min-width: 0; }
.gain-row { flex-direction: row; align-items: center; justify-content: space-between; }
.range { flex: 1; accent-color: var(--ink); }
.conv-est { display: flex; align-items: center; gap: var(--sp-3); background: var(--surface-soft); border-radius: var(--r-md); padding: 8px 14px; font-size: var(--fs-sm); color: var(--steel); }
.conv-est b { color: var(--ink); font-size: var(--fs-lg); margin-right: 8px; font-variant-numeric: tabular-nums; }
.conv-est em { font-style: normal; color: var(--stone); }
.btn.big { width: 100%; padding: 12px 18px; font-size: var(--fs-lg); }
.ve-job { grid-column:1/-1; display:grid; gap:var(--sp-2); min-width:0; }
.ve-job.is-rendering { grid-template-columns:minmax(0,1fr) auto; align-items:center; }
.ve-job.is-rendering > [data-export-mp4] { grid-column:1/-1; white-space:normal; }
.ve-job.is-rendering .conv-progress:only-child, .ve-job.is-rendering .conv-progress:last-child { grid-column:1/-1; }
.conv-progress, .conv-complete { display:grid; grid-template-columns:minmax(0,1fr) 4.5ch; min-width:0; align-items:center; gap:var(--sp-3); min-height:24px; font-size:var(--fs-md); color:var(--ink); font-variant-numeric:tabular-nums; }
.conv-progress > span, .conv-complete > span { text-align:right; white-space:nowrap; }
.conv-track { overflow:hidden; height:8px; border-radius:var(--r-pill); background:var(--hairline); }
.conv-progress .pfill, .conv-complete .pfill { width:100%; height:100%; background:var(--accent); border-radius:inherit; transform-origin:left center; transition:none; }
.conv-done-tip { color: var(--success-text); font-size: var(--fs-md); font-weight: 600; text-align: center; }
/* 转换页进度/完成提示显隐过渡 */
.cv-enter-active, .cv-leave-active { transition: opacity var(--motion-base) var(--ease-out), transform var(--motion-base) var(--ease-spring); }
.cv-enter-from, .cv-leave-to { opacity: 0; transform: translateY(6px); }
.ve-card { margin-top: 0; padding: 18px; min-width: 0; }
.ve-form-grid { grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); min-width: 0; }
.ve-form-grid .field-row { min-width: 0; }
.ve-head { display: flex; flex-direction: column; gap: var(--sp-1); }
.ve-head b { font-size: var(--fs-lg); color: var(--ink); }
.ve-preview-wrap { position: relative; width: 100%; background: var(--surface-soft); border: 1px solid var(--hairline); border-radius: var(--r-md); overflow: hidden; }
.ve-preview-wrap.ve-tpl-landscape { aspect-ratio: 16 / 9; }
.ve-preview-wrap.ve-tpl-portrait { aspect-ratio: 9 / 16; max-width: 320px; }
.ve-preview-wrap.ve-tpl-subtitle { aspect-ratio: 16 / 10; }
.ve-timeline { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; margin-block: var(--sp-2); }
.ve-timeline input { flex: 1 1 140px; min-width: 0; accent-color: var(--accent); }
.ve-preview-canvas { width: 100%; height: 100%; display: block; }
.ve-preview-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--stone); font-size: var(--fs-sm); pointer-events: none; padding:var(--sp-4); text-align:center; background:var(--surface-soft); }
/* 背景控件：跟「可视化」页的 .viz-bg-bar 同一套语言（chip-btn + 细滑杆） */
.ve-bg-modes { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.ve-bg-sliders { display: flex; align-items: center; gap: var(--sp-2); margin-top: 6px; }
.ve-bg-sliders input[type=range] { flex: 1; min-width: 60px; accent-color: var(--accent); }
.ve-opts { display: flex; flex-wrap: wrap; gap: var(--sp-4); font-size: var(--fs-md); color: var(--slate); }
.ve-opts label { display: inline-flex; align-items: center; gap: var(--sp-1); cursor: pointer; }
.ve-opts input[type=checkbox] { accent-color: var(--ink); }
.num-input { width: 100%; padding: 6px 8px; font-size: var(--fs-sm); background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--r-md); color: var(--ink); outline: none; box-sizing: border-box; }

/* 转换页双栏：音频导出 / 视频导出并排，窄屏回退单栏 */
.av-source { gap:var(--sp-2); }
.av-segment { display:flex; padding:var(--sp-1); gap:var(--sp-1); border-radius:var(--r-md); background:var(--surface-soft); }
.av-segment .btn { background:transparent; color:var(--steel); border:1px solid transparent; }
.av-segment .btn[aria-pressed=true] { color:var(--ink); background:var(--surface); border-color:var(--hairline); box-shadow:inset 0 -2px var(--accent); }
.conv-duo.local-video { display:block; max-width:1140px; margin-inline:auto; }
.local-video .ve-preview-wrap { width:min(100%, 800px); align-self:center; }
.local-video .ve-preview-wrap.ve-tpl-portrait { width:min(100%, 300px); }
.local-video .ve-timeline { width:min(100%, 800px); align-self:center; }
@media(min-width:1150px){
  .local-video .ve-card {display:grid;grid-template-columns:minmax(0,1.35fr) minmax(380px,1fr);align-items:start;}
  .local-video .ve-head {grid-column:1/-1;}
  .local-video .ve-form-grid {grid-column:2;grid-row:2/span 2;}
  .local-video .ve-preview-wrap {grid-column:1;grid-row:2;}
  .local-video .ve-timeline {grid-column:1;grid-row:3;flex-wrap:wrap;}
   .local-video .ve-opts,.local-video .ve-card>button {grid-column:1/-1;}
}
.conv-duo { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--sp-3); align-items: stretch; }
.conv-col { min-width: 0; display: flex; flex-direction: column; gap: var(--sp-3); height: 100%; }
.conv-col > .conv-form { flex: 1; }
@media (max-width: 980px) { .conv-duo { grid-template-columns: 1fr; } }

.convert-view { container:render-pane / inline-size; }
.conv-form .field-row { min-width:0; }
.conv-form .field-row :is(input,select) { max-width:100%; }
@container render-pane (max-width:840px) {
  .conv-duo { grid-template-columns:minmax(0,1fr); }
  .conv-form .form-grid { grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr)); }
}
@media (max-height:780px), (max-width:1180px) {
  .page.convert-view { padding:var(--sp-2) var(--sp-3); }
  .conv-switch,.conv-info-bar { margin-bottom:var(--sp-2); }
  .conv-switch button { padding:5px 8px; }
  .conv-form { padding:var(--sp-3); gap:var(--sp-2); }
  .conv-form .form-grid { gap:var(--sp-2); }
  .conv-form .field-row { padding:var(--sp-1); gap:var(--sp-1); }
  .conv-est { flex-wrap:wrap; }
}
</style>
