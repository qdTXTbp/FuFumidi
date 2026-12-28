<script setup>
import { computed, onMounted, onBeforeUnmount, onDeactivated, ref, watch } from 'vue';
import { bankOptions, bankPathKey, bankFolder } from '../../core/voicebank_links.js';
import { useAppStore } from '../../stores/app';
import { useDiffsingerStore } from '../../stores/diffsinger';
import { useSingerStore, makeNote } from '../../stores/singer';
import { useRouter } from 'vue-router';
import { t } from '../../core/i18n.js';
import { bridge } from '../../api';
import Icon from '../Icon.vue';
import OpenUtauSinger from './OpenUtauSinger.vue';
import { AUDITION_STEPS, previewLevel, auditionWindow, diagnosticLyric } from '../../core/singer_quality.js';

const props = defineProps({ compact:Boolean, embedded:Boolean, importOnly:Boolean, locked:Boolean, labelFor:Function });
const emit = defineEmits(['manage', 'selected', 'template', 'pick']);
const app = useAppStore();
const store = useSingerStore();
const ds = useDiffsingerStore();
const router = useRouter();
const current = computed(() => store.activeTrack);
const busy = ref('');
const playing = ref('');
const language = ref('zh');
const device = ref(store.device || 'auto');
const ready = ref(false);
const importing = ref(false);
const installed = computed(() => bankOptions(store.banks, 'diffsinger'));
const picked = ref('');
const choice = computed(() => installed.value.find(voice => voice.dir===picked.value));
const locked = computed(() => props.locked || store.busy || importing.value);
const fullName = voice => voice ? [voice.name,voice.dir].filter(Boolean).join(' · ') : '';
const optionLabel = voice => props.labelFor?.(voice) || voice.label;
function pickInstalled() {
  if (!choice.value || locked.value) return;
  stop();
  emit('pick',choice.value.dir);
}
async function importBank() {
  if (locked.value) return;
  stop();
  importing.value = true;
  const before = new Set(installed.value.map(v => bankPathKey(v.dir)));
  const vocoder = ds.vocoderPick;
  try {
    const error = await ds.importZip();
    if (error) throw new Error(error);
    // Cancel also returns an empty string. Refresh without claiming an import
    // unless the bank list or the selected dependency actually changed.
    const scanError = await store.loadBanks();
    if (scanError) throw new Error(scanError);
    store.syncRenderEnv();
    const added = installed.value.find(v => !before.has(bankPathKey(v.dir)));
    if (added) {
      if (props.compact) picked.value = added.dir;
      await ds.loadSpeakers();
      app.toast(t('已导入') + ' · ' + optionLabel(added), 'ok');
    } else if (ds.vocoderPick!==vocoder) app.toast(t('已导入') + ' · ' + t('声码器'), 'ok');
  } catch (error) {
    app.toast(t(error?.message || '导入失败'), 'error');
  } finally {
    importing.value = false;
  }
}
let player = null, url = '', revision = 0;

async function refresh() {
  ready.value = false;
  try {
    const [,error] = await Promise.all([ds.loadStatus(!props.compact), store.loadBanks()]);
    if (error) app.toast(t(error), 'error');
  } catch (error) {
    app.toast(t(error?.message || '声库检查失败，请刷新重试'), 'error');
  } finally {
    ready.value = true;
  }
}
defineExpose({ refresh });
if (!props.importOnly) onMounted(refresh);
if (props.compact) {
  watch([installed, () => current.value?.id, () => current.value?.singer], ([voices,id,dir], [,prevId,prevDir] = []) => {
    const previous = id===prevId && dir===prevDir && voices.find(v => v.dir===picked.value);
    const bound = voices.find(v => bankPathKey(v.dir)===bankPathKey(dir));
    picked.value = (previous || bound || voices[0])?.dir || '';
  }, {immediate:true});
  watch([picked, () => current.value?.id, () => current.value?.language],stop);
}
function stop() {
  revision++;
  if (player) { player.pause(); player.onended = null; player.onerror = null; player = null; }
  if (url) URL.revokeObjectURL(url);
  url = playing.value = busy.value = '';
}
onDeactivated(stop);
onBeforeUnmount(stop);
async function audition(voice) {
  const same = playing.value === voice.dir;
  stop();
  if (same) return;
  const ticket = revision;
  busy.value = voice.dir;
  try {
    if (!bridge) throw new Error(t('桌面版不可用'));
    const lang = props.compact ? current.value?.language || 'zh' : language.value;
    const req = {
      voicebank: voice.dir, bpm: 90, language:lang,
      notes: [{ startBeat: 0, durBeat: 1.5, pitch: 62, lyric: diagnosticLyric(lang) }],
    };
    const r = await bridge.diffsingerRender(auditionWindow({ ...req, device: device.value,
      params: { language: req.language, steps: AUDITION_STEPS, vocoder: ds.vocoderPick, speaker: ds.speakerPick,
        rawOutput: !store.protectOutput } }));
    if (revision !== ticket) return;
    if (!r?.ok || !r.bytes) throw new Error(r?.error || t('试听失败'));
    url = URL.createObjectURL(new Blob([new Uint8Array(r.bytes)], { type: 'audio/wav' }));
    player = new Audio(url);
    if (store.levelAuditions) player.volume = previewLevel(r.bytes);
    player.onended = stop;
    player.onerror = () => { stop(); app.toast(t('试听失败'), 'error'); };
    playing.value = voice.dir;
    await player.play();
  } catch (e) {
    if (ticket === revision) { stop(); app.toast(e?.message || t('试听失败'), 'error'); }
  } finally {
    if (ticket === revision) busy.value = '';
  }
}

function selectVoice(voice, template = false) {
  stop();
  if (store.busy) return;
  const track = current.value;
  let target;
  const empty = track?.kind === 'voice' && !track.singer && !track.notes.length;
  if (empty || (track?.kind === 'voice' && !template && !track.singer)) {
    store.pushUndo();
    target = track.id;
  } else {
    target = store.addTrack();
    store.selectTrack(target);
  }
  store.patchTrack(target, {
    singer: voice.dir, singerName: voice.name, language: language.value,
  });
  store.device = device.value;
  if (template) {
    // A vowel drill exercises articulation without changing the song tempo.
    const note = { ...makeNote(store.activeTrack, 0, 62),
      lyric: diagnosticLyric(language.value), durBeat: 1.5 };
    store.patchTrack(target, { notes: [note] });
    store.select(note.id);
  }
  emit(template ? 'template' : 'selected');
  if (!props.compact && !props.embedded) app.setView('singer');
}
function useLocal(voice,lang,backend,template) {
  language.value=lang;device.value=backend;
  selectVoice(voice,template);
}
function tryLocal(voice,lang,backend) {
  language.value=lang;device.value=backend;
  return audition(voice);
}
async function repair() {
  const error = await ds.installRuntime();
  if (error) app.toast(error, 'error');
  await refresh();
}
</script>

<template>
  <div class="singers" :class="{ compact, 'import-only':importOnly }">
    <article class="singer">
      <div v-if="compact" class="picker">
        <div class="voice-select">
          <Icon name="mic" :size="15" />
          <select v-model="picked" class="select-input" :aria-label="t('选择歌手')" :title="fullName(choice) || t('选择歌手')"
                  :disabled="!installed.length || locked" data-guide="sing-ds-bank">
            <option v-if="!installed.length" disabled value="">{{ store.banksLoading ? t('加载中…') : t('还没有声库。') }}</option>
            <option v-for="voice in installed" :key="voice.dir" :value="voice.dir" :title="fullName(voice)">{{ optionLabel(voice) }}</option>
          </select>
        </div>
        <button type="button" class="btn sm icon-only" :title="t('刷新声库列表')" :aria-label="t('刷新声库列表')"
                :disabled="!ready || store.banksLoading || locked" @click="refresh"><Icon name="refresh" :size="14"/></button>
        <button type="button" class="btn sm" data-guide="sing-ds-preview" :aria-busy="!!busy" :aria-pressed="!!playing"
                :disabled="!choice || (!playing && (locked || !!busy || ds.runtimeInstalling || !bridge))"
                :title="busy ? t('正在准备试听…') : playing ? t('停止') : t('试听')" @click="audition(choice)">
          <Icon :name="busy ? 'clock' : playing ? 'stop' : 'play'" :size="13"/>{{ busy ? t('加载中…') : playing ? t('停止') : t('试听') }}
        </button>
        <button type="button" class="btn sm primary" data-guide="sing-ds-use" :disabled="!choice || locked" @click="pickInstalled">
          <Icon name="check" :size="13"/>{{t('选用')}}
        </button>
      </div>
      <div v-else-if="!importOnly" class="identity">
        <div class="sigil"><Icon name="spark" :size="20" /></div>
        <div><strong>DiffSinger</strong><small>{{ t('已装声库') }} · {{ installed.length }}</small></div>
      </div>
      <div class="actions">
        <button type="button" class="btn sm" :disabled="locked || !bridge || store.banksLoading" :aria-busy="importing"
                :title="t('导入声库') + ' · ZIP / OUDEP'" data-guide="sing-ds-import" @click="importBank">
          <Icon name="import" :size="13" /> {{ importing ? t('导入中…') : t('导入声库') }}
        </button>
        <template v-if="!importOnly">
          <button type="button" class="btn sm" :class="{primary:!compact || !installed.length}" data-guide="sing-ds-download"
            @click="router.push('/resources?tab=model&m=ds')">
            <Icon name="download" :size="13" /> {{ t('下载歌手') }}
          </button>
          <button v-if="compact" type="button" class="btn sm" :title="t('选择 OpenUtau 目录')" @click="emit('manage','training')">
            <Icon name="folder" :size="13"/> OpenUtau <span>· {{t('起步模板')}}</span>
          </button>
          <button v-if="ready && !ds.depsOk && !ds.depsSkipped" type="button" class="btn sm" :disabled="ds.runtimeInstalling || !bridge || importing" @click="repair">{{ ds.runtimeInstalling ? ds.runtimePct + '%' : t('修复依赖') }}</button>
        </template>
      </div>
    </article>
    <OpenUtauSinger v-if="!compact && !importOnly" :busy="!!busy" :playing="playing" @use="useLocal" @try="tryLocal"
      @manage="embedded ? emit('manage','banks') : app.setView('banks')" />
  </div>
</template>

<style scoped>
.singers { display:grid;grid-template-columns:repeat(auto-fit,minmax(min(284px,100%),1fr));gap:var(--sp-3); }
.singer { --tone:var(--accent); display:flex;flex-direction:column;gap:var(--sp-3);min-width:0;padding:var(--sp-4);border-radius:var(--r-lg);border:1px solid var(--hairline);background:linear-gradient(135deg,color-mix(in srgb,var(--tone) 9%,var(--surface)),var(--surface)); }
.identity,.actions,.sigil { display:flex;align-items:center;gap:var(--sp-2); }
.actions { flex-wrap:wrap;margin-top:auto; }
.identity strong,.identity small { display:block;line-height:1.55; }
.identity small { font-size:var(--fs-xs);color:var(--text2); }
.sigil { width:48px;height:48px;flex:none;border-radius:var(--r-md);justify-content:center;gap:var(--sp-1);color:var(--tone);background:color-mix(in srgb,var(--tone) 13%,transparent); }
.singers.import-only { margin-inline-start:auto; flex:none; display:block; }
.singers.compact { display:block; min-width:0; container:singer-choice / inline-size; }
.compact .singer, .import-only .singer { padding:0; border:0; border-radius:0; background:none; }
.compact .singer { flex-flow:row wrap; gap:var(--sp-2); align-items:center; }
.picker, .voice-select { display:flex; align-items:center; min-width:0; gap:var(--sp-1); }
.picker { flex:1 1 300px; }
.voice-select { flex:1; color:var(--accent); position:relative; }
.voice-select > svg { position:absolute; left:9px; pointer-events:none; }
.voice-select select { min-width:0; width:100%; text-overflow:ellipsis; padding-inline-start:29px; min-height:28px; }
.compact .actions { margin-top:0; gap:var(--sp-1); }
.compact .btn { min-height:28px; padding:0 var(--sp-2); white-space:nowrap; flex:none; }
.compact .icon-only { width:27px; padding:0; }
.compact .picker .primary { padding-inline:var(--sp-3); }
@container singer-choice (max-width:770px) {
  .compact .actions span { display:none; }
  .compact .singer { gap:var(--sp-1); }
}
@container singer-choice (max-width:420px) {
  .picker .btn { padding-inline:var(--sp-1); }
  .picker .btn:not(.icon-only) svg { display:none; }
}
</style>
