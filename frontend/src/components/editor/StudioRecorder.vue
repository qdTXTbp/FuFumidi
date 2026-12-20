<script setup>
import { computed,ref, onDeactivated, onBeforeUnmount, watch } from 'vue';
import { useAppStore } from '../../stores/app';
import { useSingerStore } from '../../stores/singer';
import { capturedWav, saveWavBlocks } from '../../core/wav_export.js';
import { useUpdateGuard, protectWrite } from '../../core/updateGuard';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';

const props = defineProps({ target:Object });
const emit = defineEmits(['close']);
const app = useAppStore(), singer = useSingerStore();
const devices = ref([]), input = ref(''), phase = ref('ready');
const level = ref(0), elapsed = ref(0), rate = ref(0);
let stream, ctx, node, generation = 0, chunks = [], count = 0, timeout;
const warn = msg => app.toast(msg,'warn');
const native = ref([]), driver = ref(-1), scanning = ref(false), block = ref(256), channels = ref(1);
const device = computed(() => native.value.find(d=>d.device === driver.value));
const exclusive = ref(false), latency = ref(0), dropped = ref(0);
const api = window.fuBridge;
const punch = ref(false), offset = ref(0), countIn = ref(0), monitor = ref(false);
const takePosition = ref(0), remaining = ref(0);
let monitorGain;
function takeStart() {
  const song = singer.studio?.song;
  takePosition.value = punch.value && song ? song.secToTick(app.curSec || 0)/song.tpb : 0;
  offset.value = Math.max(0, Math.min(1000,Number(offset.value) || 0));
}
async function countDown(context,token) {
  if (!countIn.value) return;
  const step = 60/Math.max(20,Number(singer.bpm) || 120);
  const when = context.currentTime+.04;
  for (let i=0; i<countIn.value; i++) {
    const beep = context.createOscillator(), gain = context.createGain();
    beep.frequency.value = i ? 740 : 990;
    const at = when+i*step;
    gain.gain.setValueAtTime(.08,at);
    gain.gain.exponentialRampToValueAtTime(.0001,at+.07);
    beep.connect(gain).connect(context.destination);
    beep.start(at); beep.stop(at+.08);
  }
  while (token === generation && context.currentTime < when+countIn.value*step) {
    remaining.value = Math.min(countIn.value, Math.ceil((when+countIn.value*step-context.currentTime)/step));
    await new Promise(resolve=>setTimeout(resolve,16));
  }
  remaining.value = 0;
}
watch(monitor,on => { if (monitorGain) monitorGain.gain.value = on ? .25 : 0; });
let unmeter, nativeJob = false;
const errors = {
  CAPTURE_UNAVAILABLE:'未检测到原生录音组件，可使用 Web Audio。',
  CAPTURE_DEST_EXISTS:'请选择新的 WAV 文件名，原文件不会被覆盖。',
  CAPTURE_NO_FRAMES:'未收到录音数据，请检查输入设备。',
  CAPTURE_DEVICE_CHANGED:'输入设备已变化，请重新扫描。',
  CAPTURE_INCOMPLETE:'录音文件不完整，请检查保存位置。',
  CAPTURE_BUSY:'其他录音正在进行。',
};
async function scan() {
  if (scanning.value) return;
  scanning.value = true;
  try {
    const result = await api.studioInputs();
    native.value = result?.inputs || [];
    driver.value = -1;
    if (!native.value.length) warn(t('未检测到原生录音组件，可使用 Web Audio。'));
  } catch { warn(t('未检测到原生录音组件，可使用 Web Audio。')); }
  finally { scanning.value = false; }
}
async function nativeRecord() {
  const selected = device.value;
  if (!selected) return;
  nativeJob = true;
  phase.value = 'request';
  const token = ++generation;
  unmeter = api.onStudioMeter(update => {
    if (token !== generation || phase.value === 'stopping') return;
    phase.value = 'live';
    elapsed.value = update.frames/update.rate;
    rate.value = update.rate;
    level.value = update.peak;
    dropped.value = update.dropped;
    latency.value = update.latencyMs;
  });
  try {
    const result = await api.studioStartInput({
      ...selected, channels:Math.min(channels.value,selected.channels), block:block.value,
      exclusive:exclusive.value, rate:singer.sampleRate || ([44100,48000,96000,192000].includes(selected.rate) ? selected.rate : 48000)
    });
    if (token !== generation || result?.canceled) return;
    if (!result?.ok) return warn(t(errors[result?.error] || '无法启动录音，请检查输入设备和麦克风权限。') +
      (errors[result?.error] ? '' : ' ' + (result?.error || '')));
    if (!isTarget() || !singer.bindAudioToTrack(props.target.id,result.path,result.path.split(/[\\/]/).pop(),result.frames/result.rate*1000,takePosition.value,offset.value)) {
      warn(t('录音已另存，原轨道已更改。'));
    } else if (result.dropped || result.warning) warn(t('录音出现中断或丢帧，已保留录到的音频。'));
    else app.toast(t('录音已加入工程'),'ok');
    emit('close');
  } catch (e) { warn(String(e.message || e)); }
  finally { unmeter?.(); unmeter = null; nativeJob = false; phase.value = 'ready'; level.value = 0; }
}
useUpdateGuard(() => phase.value === 'live' ? 'RECORDING' : phase.value === 'take' ? 'UNSAVED' :
  phase.value !== 'ready' ? 'WORK_ACTIVE' : null);
async function refreshDevices() {
  try { devices.value = (await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audioinput' && d.deviceId); }
  catch { devices.value = []; }
}
refreshDevices();
function release() {
  clearTimeout(timeout);
  monitorGain = null; remaining.value = 0;
  if (node) { node.port.onmessage = null; node.disconnect(); node = null; }
  stream?.getTracks().forEach(tr => { tr.onended = null; tr.stop(); });
  stream = null;
  if (ctx) { void ctx.close().catch(()=>{}); ctx = null; }
  level.value = 0;
}
function finish() {
  generation++;
  release();
  phase.value = count ? 'take' : 'ready';
}
function stop() {
  if (nativeJob) {
    phase.value = 'stopping';
    void api.studioStopInput();
    return;
  }
  if (phase.value === 'request') return finish();
  if (phase.value !== 'live') return;
  phase.value = 'stopping';
  timeout = setTimeout(() => { finish(); warn(t('录音意外中断，可保存已录制的部分。')); },1500);
  node.port.postMessage('stop');
}
function isTarget() {
  return singer.tracks.includes(props.target) && props.target.emptyAudio &&
    app.currentSong?.song === singer.studio?.song;
}
async function record() {
  if (phase.value !== 'ready' || !isTarget()) return;
  takeStart();
  if (device.value) return nativeRecord();
  const token = ++generation;
  phase.value = 'request';
  try {
    const mic = await navigator.mediaDevices.getUserMedia({ audio:{
      ...(input.value ? {deviceId:{ exact:input.value }} : {}),channelCount:1,
      echoCancellation:false, noiseSuppression:false, autoGainControl:false
    }, video:false });
    if (token !== generation) { mic.getTracks().forEach(tr=>tr.stop()); return; }
    stream = mic;
    void refreshDevices();
    const context = new AudioContext({ latencyHint:'interactive', ...(singer.sampleRate ? {sampleRate:singer.sampleRate} : {}) });
    ctx = context;
    await context.audioWorklet.addModule('./studio-capture.js');
    if (token !== generation) return;
    await context.resume();
    if (token !== generation) return;
    rate.value = context.sampleRate;
    const source = context.createMediaStreamSource(mic);
    monitorGain = context.createGain();
    monitorGain.gain.value = monitor.value ? .25 : 0;
    source.connect(monitorGain).connect(context.destination);
    await countDown(context,token);
    if (token !== generation || !isTarget()) return;
    node = new AudioWorkletNode(context,'studio-capture',{channelCount:1,channelCountMode:'explicit'});
    node.port.onmessage = ({data}) => {
      if (token !== generation) return;
      if (data.done) { finish(); if (data.full) warn(t('已达到单次录音上限，请先保存。')); return; }
      chunks.push(data.pcm.subarray(0,data.used));
      count += data.used;
      level.value = data.peak;
      elapsed.value = count / rate.value;
    };
    node.onprocessorerror = () => {
      if (token === generation) { finish(); warn(t('录音意外中断，可保存已录制的部分。')); }
    };
    source.connect(node);
    node.connect(context.destination);
    phase.value = 'live';
    mic.getAudioTracks()[0].onended = stop;
  } catch(e) {
    if (token !== generation) return;
    finish();
    warn(t('无法启动录音，请检查输入设备和麦克风权限。') + ' ' + (e.name || ''));
  }
}
async function save() {
  if (phase.value !== 'take') return;
  phase.value = 'saving';
  try {
    const result = await protectWrite(() => saveWavBlocks(window.fuBridge.saveWavBlock,
      'Take-' + Date.now() + '.wav',capturedWav(chunks,rate.value)));
    if (result?.canceled) return;
    if (!result?.ok || !result.path) throw Error(result?.error || t('保存失败'));
    if (!isTarget() || !singer.bindAudioToTrack(props.target.id,result.path,result.path.split(/[\\/]/).pop(),elapsed.value*1000,takePosition.value,offset.value)) {
      warn(t('录音已另存，原轨道已更改。'));
    } else app.toast(t('录音已加入工程'),'ok');
    chunks = []; count = 0;
    emit('close');
  } catch (e) { warn(String(e.message || e)); }
  finally { phase.value = count ? 'take' : 'ready'; }
}
async function close() {
  if (phase.value === 'take' && !await app.confirmDialog({msg:t('放弃这段尚未保存的录音？')})) return;
  emit('close');
}
watch(isTarget, valid => { if (!valid) stop(); });
onDeactivated(stop);
onBeforeUnmount(() => { if (nativeJob) { stop(); unmeter?.(); } finish(); });
</script>
<template>
  <div class="capture" role="group" :aria-label="t('录音')">
    <Icon name="mic" :size="15" /> <b>{{ target.name }}</b>
    <button v-if="api?.studioInputs" class="btn sm" :disabled="scanning || phase!=='ready'" @click="scan">{{ t('扫描原生输入') }}</button>
    <select v-if="native.length" v-model.number="driver" class="text-input" :disabled="phase!=='ready'" :aria-label="t('输入设备')">
      <option :value="-1">Web Audio</option>
      <option v-for="d in native" :key="d.device" :value="d.device">{{ d.api }} · {{ d.name }}</option>
    </select>
    <template v-if="device">
      <select class="text-input" v-model.number="block" :disabled="phase!=='ready'" :aria-label="t('缓冲帧数')">
        <option v-for="n in [64,128,256,512,1024]" :key="n" :value="n">{{ n }} · {{ t('帧') }}</option>
      </select>
      <select class="text-input" v-model.number="channels" :disabled="phase!=='ready'" :aria-label="t('声道')">
        <option :value="1">{{ t('单声道') }}</option>
        <option v-if="device.channels>=2" :value="2">{{ t('立体声') }}</option>
      </select>
      <label v-if="device.api==='Windows WASAPI'"><input type="checkbox" v-model="exclusive" :disabled="phase!=='ready'" />{{ t('独占输入') }}</label>
      <span v-if="latency">{{ t('输入延迟') }} {{ latency }} ms · {{ t('溢出') }} {{ dropped }}</span>
    </template>
    <select v-else class="text-input" v-model="input" :disabled="phase!=='ready'" :aria-label="t('输入设备')">
      <option value="">{{ t('默认麦克风') }}</option>
      <option v-for="(device,i) in devices" :key="device.deviceId" :value="device.deviceId">{{ device.label || t('输入设备') + ' ' + (i+1) }}</option>
    </select>
    <label v-if="phase==='ready'"><input type="checkbox" v-model="punch" />{{ t('放到播放头') }}</label>
    <label v-if="phase==='ready'">{{ t('录音补偿') }} <input type="number" v-model.number="offset" min="0" max="1000" style="width:62px" /> ms</label>
    <label v-if="!device && phase==='ready'">{{ t('预备拍') }}
      <select v-model.number="countIn" class="text-input"><option v-for="n in [0,2,4,8]" :key="n" :value="n">{{ n }}</option></select>
    </label>
    <label v-if="!device && phase!=='take'"><input type="checkbox" v-model="monitor" />{{ t('耳机监听') }}</label>
    <strong v-if="remaining">{{ remaining }}</strong>
    <button class="btn sm primary" v-if="phase==='ready'" :disabled="!isTarget()" @click="record">{{ t('开始录音') }}</button>
    <button class="btn sm" v-if="phase==='live'||phase==='request'" @click="stop">{{ t('停止录音') }}</button>
    <meter min="0" max="1" high="0.94" optimum="0.5" :value="level" :aria-label="t('输入电平')"></meter>
    <span>{{ elapsed.toFixed(1) }} s · {{ (rate || singer.sampleRate) ? (rate || singer.sampleRate) + ' Hz' : t('自动') }}</span>
    <button v-if="phase==='take'" class="btn sm primary" @click="save">{{ t('保存录音并入轨') }}</button>
    <button v-if="phase==='take'||phase==='ready'" class="btn sm" @click="close">{{ t('关闭') }}</button>
  </div>
</template>
<style scoped>
.capture {display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap;font-size:var(--fs-sm);font-variant-numeric:tabular-nums}
.capture select {max-width:220px}
.capture b {max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
</style>
