<script setup>
import { useUpdateGuard } from '../../core/updateGuard';
// P0-3b MIDI 键盘录音面板：设备选择 / 预备拍 / 量化 / 叠加或替换 / 延迟校准 / take 采用丢弃。
// MIDI 事件录制、节拍换算及非破坏合并见 core/midi_take750.js。
import { ref,computed,onMounted,onBeforeUnmount,onDeactivated,watch } from 'vue';
import Icon from '../Icon.vue';
import { t } from '../../core/i18n.js';
import { useAppStore } from '../../stores/app';
import { ensureAudio,getSynth } from '../../audio.js';
import { listMidiInputs,selectMidiInput,watchMidiInputs } from '../../core/midiin.js';
import { midiAllOff } from '../../core/midiout.js';
import { createMidiCapture,midiTakeSize } from '../../core/midi_take750.js';
import { midiLanesLocked } from '../../core/studio_tracks.js';
import { recordingText as tr } from './recording_words.js';
import { calibrateLatency } from '../../core/recorder.js';

const props = defineProps({
  song: { type: Object, default: null },
  trackIndex: { type: Number, default: 0 },
});
const emit = defineEmits(['apply', 'close', 'locked']);
const app = useAppStore();
const bridge = window.fuBridge;

const devices = ref([]);
const deviceId = ref('');
const preRollBars = ref(1);
const quantize = ref('off');
const mode = ref('overdub');
const offsetMs = ref(0);
const recording = ref(false);
const lastTake = ref(null);
useUpdateGuard(() => (recording.value || pending.value) ? 'RECORDING' : lastTake.value ? 'UNSAVED' : null);
const preRollLeft = ref(0);
const calibrateOpen = ref(false);
const calibrating = ref(false);
const clicks = ref([]);
const taps = ref([]);
const calResult = ref(null);

let recorder = null, target = null, ownerSong = null;
let pollTimer = 0, recStartWall = 0, generation = 0, unwatchDevices;
let releaseTransport = null;
const cues = new Set();
const channel = ref(-1);
const pending = ref(false);
watch(() => !!(recording.value || pending.value || lastTake.value),locked => emit('locked',locked));
const notice = ref('');
const received = ref(0);
const selectedDevice = computed(() => devices.value.some(x => x.id === deviceId.value));
const trackLocked=computed(()=>midiLanesLocked(props.song,[lastTake.value?props.song?.tracks?.indexOf(target):props.trackIndex]));
const canRecord = computed(() => !trackLocked.value && !!props.song?.tracks?.[props.trackIndex] && selectedDevice.value &&
  !pending.value && !lastTake.value && !calibrating.value);
const canApply = computed(() => !trackLocked.value && !!lastTake.value && props.song === ownerSong && props.song?.tracks?.includes(target));
const monitor = ref('');
let mounted = false;

const PREF_KEY = 'fufumidi_record_prefs';
onMounted(async () => {
  mounted = true;
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || 'null');
    if (p) {
      if ([0,1,2].includes(p.preRollBars)) preRollBars.value = p.preRollBars;
      if (p.quantize) quantize.value = p.quantize;
      if (p.mode) mode.value = p.mode;
      if (Number.isInteger(p.channel) && p.channel >= -1 && p.channel < 16) channel.value = p.channel;
      if (typeof p.deviceId === 'string') deviceId.value = p.deviceId;
    }
  } catch {}
  try {
    const s = await bridge?.getSettings?.();
    if (s?.midiInputOffsetMs != null) offsetMs.value = Number(s.midiInputOffsetMs) || 0;
  } catch {}
  if (!mounted) return;
  unwatchDevices = watchMidiInputs(refreshDevices);
  await refreshDevices();
});
onBeforeUnmount(() => {
  mounted = false;
  emit('locked',false);
  unwatchDevices?.();
  if (recording.value || pending.value) stopRec();
});
onDeactivated(() => { if (recording.value || pending.value) stopRec(); });
watch(() => props.song, () => {
  if (recording.value || pending.value) stopRec();
});
async function refreshDevices() {
  const list = await listMidiInputs();
  if (!mounted) return;
  devices.value = list;
  if (!selectedDevice.value) {
    if (recording.value || pending.value) {
      stopRec();
      notice.value = '设备已断开，录制已停止';
    }
    deviceId.value = list[0]?.id || '';
  }
}
function savePrefs() {
  try { localStorage.setItem(PREF_KEY,JSON.stringify({
    deviceId:deviceId.value,channel:channel.value,preRollBars:preRollBars.value,
    quantize:quantize.value,mode:mode.value,
  })); } catch {}
}
async function saveOffset() {
  offsetMs.value = Math.min(200,Math.max(-200,Number(offsetMs.value)||0));
  try { await bridge?.saveSettings?.({midiInputOffsetMs:offsetMs.value}); } catch {}
}

function metronome(ctx,when,strong) {
  const osc = ctx.createOscillator(), gain = ctx.createGain();
  osc.frequency.value = strong ? 1200 : 880;
  gain.gain.setValueAtTime(.08,when);
  gain.gain.exponentialRampToValueAtTime(.0001,when+.045);
  osc.connect(gain);
  gain.connect(ctx.destination);
  cues.add(osc);
  osc.onended = () => cues.delete(osc);
  osc.start(when);
  osc.stop(when+.05);
}

async function startRec() {
  if (!canRecord.value || recording.value) return;
  pending.value = true;
  const token = ++generation;
  const s = ownerSong = props.song;
  target = s.tracks[props.trackIndex];
  received.value = 0;
  notice.value = monitor.value = '';
  savePrefs();
  try {
    const {player,ctx} = ensureAudio();
    if (ctx.state === 'suspended') await ctx.resume();
    if (generation !== token) return;
    const connected = await selectMidiInput(deviceId.value,{
      channel:channel.value,
      onEvent(event,ms) {
        if (!recorder || generation !== token) return;
        if (!recorder.input(event,ms)) {
          stopRec();
          notice.value = '达到录制上限，请先采用本段';
          return;
        }
        received.value++;
        const label = {cc:'CC'+event.cc,program:'PC',bend:'PB',chaintouch:'AT',polytouch:'Poly AT',on:'ON',off:'OFF'};
        monitor.value = 'CH '+(event.ch+1)+' · '+label[event.type]+' '+(event.cv ?? event.program ?? event.val ?? event.midi);
      },
    });
    if (generation !== token) return;
    if (!connected || !selectedDevice.value) {
      stopRec();
      notice.value = '无法打开 MIDI 输入设备';
      return;
    }
    const loop = !!player.loop && player.loopEnd > player.loopStart;
    const startTick = Math.round(loop ? player.loopStart : player.currentTick());
    const tpb = s.tpb || 480;
    const sig = s.sigMap?.filter(p=>p.tick<=startTick).at(-1) || {num:4,den:4};
    const speed = 1 / (player.scale || 1);
    const us = s.tempoMap?.filter(p=>p.tick<=startTick).at(-1)?.us || 60000000 / (s.initialBpm || 120);
    const interval = us * 4 / (sig.den || 4) / 1e6 / speed;
    const beats = preRollBars.value * sig.num;
    const preroll = beats * interval;
    recorder = createMidiCapture({
      song:s, startTick, loopEnd:loop ? Math.round(player.loopEnd) : 0,
      mode:mode.value, quantize:quantize.value, speed,
      offsetMs:Math.min(200,Math.max(-200,Number(offsetMs.value)||0)),
    });
    pending.value = false;
    recording.value = true;
    if (player.playing) { player.pause(); app.playing = false; }
    // Recording must not jump over silent measures or automatically open
    // the next song at the end of a short backing track.
    const originalEnd = player.onEnd, skip = player.skipSilence;
    const end = () => {
      if (generation === token && props.song === s) app.playing = false;
      else originalEnd?.();
    };
    player.onEnd = end;
    player.skipSilence = false;
    releaseTransport = () => {
      if (player.onEnd === end) player.onEnd = originalEnd;
      player.skipSilence = skip;
      if (props.song === s && player.playing) { player.pause(); app.playing = false; }
    };
    app.seekSec(s.baseSec(startTick));
    const at = ctx.currentTime;
    for (let i=0;i<beats;i++) metronome(ctx,at+i*interval,i%sig.num===0);
    recStartWall = performance.now() + 1000*preroll;
    let started = false;
    function tick() {
      if (generation !== token) return;
      preRollLeft.value = Math.max(0,Math.ceil((recStartWall-performance.now())/1000));
      if (!started && ctx.currentTime >= at + preroll - .05) {
        started = true;
        player.play();
        app.playing = !!player.playing;
        recStartWall = performance.now() + 1000 * Math.max(0,player.startSec - ctx.currentTime);
        recorder.begin(recStartWall);
      }
    }
    tick();
    pollTimer = setInterval(tick,15);
  } catch {
    if (generation === token) { stopRec(); notice.value = '无法打开 MIDI 输入设备'; }
  }
}

function stopRec() {
  generation++;
  clearInterval(pollTimer);
  for (const osc of cues) { try { osc.stop(); } catch {} }
  cues.clear();
  if (recorder) {
    const take = recorder.stop(performance.now());
    lastTake.value = midiTakeSize(take) ? take : null;
    if (!lastTake.value) notice.value = '没有录到 MIDI 事件';
  }
  recorder = null;
  pending.value = recording.value = false;
  preRollLeft.value = 0;
  void selectMidiInput('',{});
  releaseTransport?.();
  releaseTransport = null;
}
function panic() {
  if (recording.value || pending.value) stopRec();
  if (app.playing || app.studioPlaying) app.stopPlay();
  getSynth()?.allStop();
  midiAllOff();
  notice.value = '已紧急止音';
}
function discardTake() { lastTake.value = null; target = ownerSong = null; }
function applyTakeNow() {
  if (!canApply.value) return;
  // A late lock or song change must leave the take available for another attempt.
  emit('apply',{take:lastTake.value,trackIndex:props.song.tracks.indexOf(target),accept:discardTake});
}

/* ---- 延迟校准：播 4 下 click，邀请用户跟着敲；中位偏移写入输入延迟 ---- */
function clickOnce() {
  try {
    const { ctx } = ensureAudio();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 1200; g.gain.value = 0.12;
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.03);
  } catch (e) {}
}
async function startCalibration() {
  calibrating.value = true; calResult.value = null; clicks.value = []; taps.value = [];
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, i === 0 ? 300 : 600));
    if (!mounted || !calibrating.value) return;
    clickOnce();
    clicks.value.push(performance.now());
  }
}
function tapCalibration() {
  if (!calibrating.value) return;
  taps.value.push(performance.now());
  if (taps.value.length >= 4) {
    calResult.value = calibrateLatency(clicks.value, taps.value);
    calibrating.value = false;
    // 采用中位偏移（夹到 ±200ms），保存到设置
    offsetMs.value = Math.max(-200, Math.min(200, Math.round(calResult.value.medianMs)));
    void saveOffset();
  }
}
</script>

<template>
  <div class="card rec-panel" data-guide="edit-record">
    <div class="rec-head">
      <Icon name="music" :size="14" />
      <b>{{ t('MIDI 键盘录音') }}</b>
      <span class="rec-grow"></span>
      <button class="btn sm" @click="panic">{{ tr('紧急止音') }}</button>
      <button class="btn sm" :disabled="pending || recording || !!lastTake" @click="emit('close')">{{ t('关闭') }}</button>
    </div>
    <div class="rec-row">
      <label>{{ t('输入设备') }}</label>
      <select v-model="deviceId" :disabled="pending || recording || !devices.length" @change="savePrefs">
        <option v-if="!devices.length" value="">{{ t('未检测到设备') }}</option>
        <option v-for="d in devices" :key="d.id" :value="d.id">{{ d.name }}</option>
      </select>
      <label>{{ tr('输入通道') }}</label>
      <select v-model="channel" :disabled="pending || recording || !selectedDevice" @change="savePrefs">
        <option :value="-1">{{ tr('全部通道') }}</option>
        <option v-for="n in 16" :value="n-1" :key="n">CH {{ n }}</option>
      </select>
      <button class="btn sm" @click="refreshDevices" :disabled="pending || recording">{{ t('刷新') }}</button>
      <small v-if="!selectedDevice" class="rec-hint">{{ tr('连接 MIDI 设备并允许访问后才可录制') }}</small>
      <small v-else class="rec-hint">{{ tr('录入音符、控制器、音色切换、弯音和触后') }}</small>
    </div>
    <div class="rec-row">
      <label>{{ t('预备拍') }}</label>
      <select v-model.number="preRollBars" :disabled="recording" @change="savePrefs">
        <option :value="0">{{ t('关') }}</option>
        <option :value="1">1 {{ t('小节') }}</option>
        <option :value="2">2 {{ t('小节') }}</option>
      </select>
      <label>{{ t('量化') }}</label>
      <select v-model="quantize" :disabled="recording" @change="savePrefs">
        <option value="off">{{ t('关') }}</option>
        <option value="1/4">1/4</option>
        <option value="1/8">1/8</option>
        <option value="1/16">1/16</option>
        <option value="1/32">1/32</option>
      </select>
      <label>{{ t('录制模式') }}</label>
      <select v-model="mode" :disabled="recording" @change="savePrefs">
        <option value="overdub">{{ t('叠加 (overdub)') }}</option>
        <option value="replace">{{ t('替换 (replace)') }}</option>
      </select>
    </div>
    <div class="rec-row">
      <label>{{ t('输入延迟') }}</label>
      <input type="number" v-model.number="offsetMs" min="-200" max="200" step="1" class="num-input rec-num" :disabled="recording" @change="saveOffset" />
      <span class="rec-hint">ms</span>
      <button class="btn sm" :disabled="pending || recording" @click="calibrateOpen = !calibrateOpen">{{ t('校准…') }}</button>
      <span class="rec-grow"></span>
      <button v-if="!recording" class="btn sm primary" @click="startRec" :disabled="!canRecord">
        <Icon name="record" :size="12" />{{ t('开始录音') }}
      </button>
      <button v-else class="btn sm" @click="stopRec"><Icon name="stop" :size="12" />{{ t('停止录音') }}</button>
      <span v-if="recording" class="rec-live">● {{ t('录音中') }}<template v-if="preRollLeft > 0"> · {{ t('预备拍') }} {{ preRollLeft }}</template></span>
      <span v-else-if="lastTake" class="rec-hint">{{ t('已录制') }} {{ lastTake.notes.length }} {{ t('个音符') }}</span>
    </div>
    <small class="rec-hint" v-if="recording">{{ received }} · {{ monitor }}</small>
    <small class="rec-hint" role="status" v-if="notice">{{ tr(notice) }}</small>
    <small class="rec-hint" role="status" v-if="trackLocked">{{ t('轨道已锁定') }}</small>
    <div v-if="lastTake" class="rec-row rec-take">
      <span class="rec-grow">{{ t('已录制') }} {{ lastTake.notes.length }} {{ t('个音符') }} · {{ lastTake.events.length + lastTake.ccs.length }} {{ tr('其他事件') }} · {{ lastTake.quantize }} · {{ lastTake.mode }}</span>
      <small v-if="!canApply&&!trackLocked" class="rec-hint">{{ tr('请返回录制时的工程与音轨') }}</small>
      <button class="btn sm" @click="discardTake">{{ t('丢弃') }}</button>
      <button class="btn sm primary" :disabled="!canApply" @click="applyTakeNow">{{ t('采用') }}</button>
    </div>
    <div v-if="calibrateOpen && !pending && !recording" class="rec-cal">
      <div class="rec-row">
        <b>{{ t('延迟校准') }}</b>
        <span class="rec-grow"></span>
        <button class="btn sm" @click="calibrateOpen = false">{{ t('关闭') }}</button>
      </div>
      <p class="rec-hint">{{ t('播放 4 下节拍，跟着每一下点「敲击」；取中位偏移写入输入延迟。') }}</p>
      <div class="rec-row">
        <button class="btn sm" @click="startCalibration" :disabled="calibrating">{{ calibrating ? t('播放中…') : t('开始校准') }}</button>
        <button class="btn sm primary" @click="tapCalibration" :disabled="!calibrating">{{ t('敲击') }} ({{ taps.length }}/4)</button>
        <span v-if="calResult" class="rec-hint">
          {{ t('中位偏移') }} {{ calResult.medianMs.toFixed(1) }} ms · {{ t('离散') }} {{ calResult.spreadMs.toFixed(1) }} ms · {{ calResult.ok ? t('通过') : t('需重试') }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rec-panel { display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-3); margin-bottom: 8px; }
.rec-head { display: flex; align-items: center; gap: var(--sp-2); }
.rec-row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.rec-row label { color: var(--muted); }
.rec-row select { min-width: 120px; }
.rec-grow { flex: 1; }
.rec-num { width: 72px; }
.rec-hint { color: var(--muted); }
.rec-live { color: var(--brand-coral); }
.rec-take { border-top: 1px solid var(--hairline); padding-top: var(--sp-2); }
.rec-cal { border-top: 1px solid var(--hairline); padding-top: var(--sp-2); display: flex; flex-direction: column; gap: var(--sp-2); }
</style>
