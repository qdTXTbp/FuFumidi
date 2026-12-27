<script setup>
import { computed, onMounted, onBeforeUnmount, onDeactivated, ref } from 'vue';
import { useAppStore } from '../../stores/app';
import { useDiffsingerStore } from '../../stores/diffsinger';
import { useSingerStore, makeNote } from '../../stores/singer';
import { FORMANT_BANKS } from '../../core/vocal_edition.js';
import { t } from '../../core/i18n.js';
import { bridge } from '../../api';
import Icon from '../Icon.vue';
import OpenUtauSinger from './OpenUtauSinger.vue';
import { starterVowel } from '../../core/openutau_lyrics.js';

const props = defineProps({ compact: Boolean, embedded: Boolean });
const emit = defineEmits(['manage', 'selected', 'template']);
const app = useAppStore();
const store = useSingerStore();
const ds = useDiffsingerStore();
const id = 'chiaki_183';
const bank = computed(() => ds.registry.find(x => x.id === id));
const progress = computed(() => ds.vbProgress[id]);
const downloading = computed(() => progress.value && !progress.value.done && !progress.value.error && !progress.value.canceled);
const current = computed(() => store.activeTrack);
const busy = ref('');
const playing = ref('');
const language = ref('zh');
const device = ref(store.device || 'auto');
const ready = ref(false);
let player = null, url = '', revision = 0;

async function refresh() {
  ready.value = false;
  await Promise.all([ds.loadStatus(!props.compact), ds.refreshRegistry(), store.loadBanks()]);
  ready.value = true;
}
defineExpose({ refresh });
onMounted(refresh);
function stop() {
  revision++;
  if (player) { player.pause(); player.onended = null; player.onerror = null; player = null; }
  if (url) URL.revokeObjectURL(url);
  url = playing.value = busy.value = '';
}
onDeactivated(stop);
onBeforeUnmount(stop);
async function audition(voice, neural = false) {
  const same = playing.value === voice.dir;
  stop();
  if (same) return;
  const ticket = revision;
  busy.value = voice.dir;
  try {
    if (!bridge) throw new Error(t('桌面版不可用'));
    const req = {
      voicebank: voice.dir, bpm: 90, language: neural ? language.value : voice.language,
      notes: [{ startBeat: 0, durBeat: 1.65, pitch: voice.dir === 'fuform:reed' ? 53 : 62, lyric: neural ? starterVowel(language.value) : 'la', vibrato: true }],
    };
    const r = neural ? await bridge.diffsingerRender({ ...req, device: device.value, params: { language: language.value, steps: 12 } })
      : await bridge.utauRenderTrack(req);
    if (revision !== ticket) return;
    if (!r?.ok || !r.bytes) throw new Error(r?.error || t('试听失败'));
    url = URL.createObjectURL(new Blob([new Uint8Array(r.bytes)], { type: 'audio/wav' }));
    player = new Audio(url);
    player.onended = stop;
    player.onerror = () => { stop(); app.toast(t('试听失败'), 'err'); };
    playing.value = voice.dir;
    await player.play();
  } catch (e) {
    if (ticket === revision) { stop(); app.toast(e.message || t('试听失败'), 'err'); }
  } finally {
    if (ticket === revision) busy.value = '';
  }
}

function selectVoice(voice, engine, template = false) {
  stop();
  if (store.busy) return;
  const track = current.value;
  let target;
  const empty = track?.kind === 'voice' && !track.singer && !track.notes.length;
  if (empty || (track?.kind === 'voice' && !template && (!track.singer || props.compact) && track.engine === engine)) {
    store.pushUndo();
    target = track.id;
    if (track.engine !== engine) store.patchTrack(target, { engine });
  } else {
    target = store.addTrack(engine);
    store.selectTrack(target);
  }
  store.patchTrack(target, {
    singer: voice.dir, singerName: engine === 'formant' ? t(voice.name) : voice.name,
    language: engine === 'formant' ? voice.language : language.value,
  });
  if (engine === 'diffsinger') store.device = device.value;
  if (template) {
    // A vowel drill exercises articulation without changing the song tempo.
    const syllables = engine==='diffsinger' ? [starterVowel(language.value)] : ['a', 'i', 'u', 'e', 'o'];
    const notes = syllables.map((v, index) => ({
      ...makeNote(store.activeTrack, index, voice.dir === 'fuform:reed' ? 53 : 62),
      lyric: v, durBeat: engine==='diffsinger' ? 1.65 : .9,
    }));
    store.patchTrack(target, { notes });
    store.select(notes[0].id);
  }
  emit(template ? 'template' : 'selected');
  if (!props.compact && !props.embedded) app.setView('singer');
}
function useLocal(voice,lang,backend,template) {
  language.value=lang;device.value=backend;
  selectVoice(voice,'diffsinger',template);
}
function tryLocal(voice,lang,backend) {
  language.value=lang;device.value=backend;
  return audition(voice,true);
}
async function download() {
  const ok = await app.confirmDialog({ title: 'CHiAKi 1.8.3', msg: t(bank.value.license) + '\n' + t('从作者主页下载') + ' · 430 MiB' });
  if (!ok) return;
  const error = await ds.downloadVoicebank(id);
  if (error) app.toast(error, 'err');
  await refresh();
}
async function repair() {
  const error = await ds.installRuntime();
  if (error) app.toast(error, 'err');
  await refresh();
}
</script>

<template>
  <div class="singers" :class="{ compact }">
    <article v-for="(v,i) in FORMANT_BANKS" :key="v.dir" :class="['singer', 'timbre-'+i, { chosen: current?.singer === v.dir }]">
      <div class="identity">
        <div class="sigil" aria-hidden="true"><i v-for="(h,n) of [[8,16,28,14,20,11,6],[13,26,17,32,22,19,11],[7,13,19,27,22,13,8]][i]" :key="n" :style="{ height: h + 'px' }" /></div>
        <div><strong>{{ t(v.name) }}</strong><small>{{ t(v.tone) }} · {{ v.language === 'zh' ? t('中文') : '日本語' }}</small></div>
      </div>
      <span v-if="!compact" class="facts">{{ t('共振峰合成') }} · CPU · {{ v.range }} · {{ t('内置') }}</span>
      <div class="actions">
        <button type="button" class="btn sm ghost" :disabled="!!busy || store.busy" @click="audition(v)">
          <Icon :name="playing === v.dir ? 'stop' : 'play'" :size="12"/>
          {{ busy === v.dir ? t('合成中') : playing === v.dir ? t('停止') : t('试唱') }}
        </button>
        <button v-if="!compact" type="button" class="btn sm" :disabled="store.busy" @click="selectVoice(v, 'formant', true)">{{ t('起步模板') }}</button>
        <button type="button" class="btn sm primary" :disabled="store.busy" @click="selectVoice(v, 'formant')">{{ t('选用') }}</button>
      </div>
    </article>
    <article v-if="!compact" class="singer neural">
      <div class="identity">
        <div class="sigil"><Icon name="spark" :size="20" /></div>
        <div><strong>CHiAKi 1.8.3</strong><small>DiffSinger · 430 MiB · Chiaki.C</small></div>
      </div>
      <div class="actions">
        <select v-model="language" class="select-input" :aria-label="t('语言')"><option value="zh">{{ t('中文') }}</option><option value="ja">日本語</option><option value="en">English</option></select>
        <select v-model="device" class="select-input" :aria-label="t('推理设备')">
          <option value="auto">{{ t('自动') }}</option><option value="cpu">CPU</option><option value="cuda">CUDA</option><option value="dml">DirectML</option>
        </select>
      </div>
      <div class="facts">{{ !ready ? t('检测中') : !bank ? t('目录不可用') : !ds.depsOk ? t('缺少依赖') + ' ' + ds.depsMissing.join(' · ') : bank.installed ? t('已安装') : t('未安装') }}
        · <button type="button" class="link" @click="bridge?.openExternal?.('https://chiaki.ch/en/character/chiaki')">{{ t('授权条款') }}</button>
      </div>
      <div class="actions">
        <button v-if="ready && !ds.depsOk" type="button" class="btn sm" :disabled="ds.runtimeInstalling || !bridge" @click="repair">{{ ds.runtimeInstalling ? ds.runtimePct + '%' : t('修复依赖') }}</button>
        <button v-if="downloading" type="button" class="btn sm" @click="ds.cancelVoicebankDownload(id)">{{ Math.floor(progress.percent) }}% · {{ t('取消') }}</button>
        <button v-else-if="bank && !bank.installed" type="button" class="btn sm primary" @click="download">{{ t('从作者主页下载') }}</button>
        <template v-else-if="bank?.installed && ds.depsOk">
          <button type="button" class="btn sm" :disabled="!!busy || store.busy" @click="audition(bank, true)">{{ busy === bank.dir ? t('合成中') : playing === bank.dir ? t('停止') : t('试唱') }}</button>
          <button type="button" class="btn sm" :disabled="store.busy" @click="selectVoice(bank, 'diffsinger', true)">{{ t('起步模板') }}</button>
          <button type="button" class="btn sm primary" :disabled="store.busy" @click="selectVoice(bank, 'diffsinger')">{{ t('选用') }}</button>
        </template>
        <button type="button" class="btn sm ghost" @click="emit('manage','ds')">{{ t('详情') }}</button>
      </div>
    </article>
    <OpenUtauSinger v-if="!compact" :busy="!!busy" :playing="playing" @use="useLocal" @try="tryLocal"
      @manage="embedded ? emit('manage','banks') : app.setView('banks')" />
  </div>
</template>

<style scoped>
.singers { display:grid;grid-template-columns:repeat(auto-fit,minmax(min(284px,100%),1fr));gap:var(--sp-3); }
.singer { --tone:var(--accent); display:flex;flex-direction:column;gap:var(--sp-3);min-width:0;padding:var(--sp-4);border-radius:var(--r-lg);border:1px solid var(--hairline);background:linear-gradient(135deg,color-mix(in srgb,var(--tone) 9%,var(--surface)),var(--surface)); }
.chosen { border-color:var(--tone); }
.timbre-1 { --tone:var(--data-2); }
.timbre-2 { --tone:var(--data-3); }
.neural { --tone:var(--data-4); }
.identity,.actions,.sigil { display:flex;align-items:center;gap:var(--sp-2); }
.actions { flex-wrap:wrap;margin-top:auto; }
.identity strong,.identity small { display:block;line-height:1.55; }
.identity small,.facts,.link { font-size:var(--fs-xs);color:var(--text2); }
.sigil { width:48px;height:48px;flex:none;border-radius:var(--r-md);justify-content:center;gap:var(--sp-1);color:var(--tone);background:color-mix(in srgb,var(--tone) 13%,transparent); }
.sigil i { width:2px;border-radius:var(--r-sm);background:currentColor; }
.link { color:var(--accent);cursor:pointer;border:0;background:none;padding:0; }
.compact { grid-template-columns:repeat(auto-fit,minmax(min(188px,100%),1fr));gap:var(--sp-2); }
.compact .singer { padding:var(--sp-2);gap:var(--sp-2); }
.compact .sigil { width:36px;height:36px; }
</style>
