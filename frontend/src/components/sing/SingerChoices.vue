<script setup>
import { computed, onMounted, onBeforeUnmount, onDeactivated, ref } from 'vue';
import { useAppStore } from '../../stores/app';
import { useDiffsingerStore } from '../../stores/diffsinger';
import { useSingerStore, makeNote } from '../../stores/singer';
import { useRouter } from 'vue-router';
import { t } from '../../core/i18n.js';
import { bridge } from '../../api';
import Icon from '../Icon.vue';
import OpenUtauSinger from './OpenUtauSinger.vue';
import { AUDITION_STEPS, previewLevel, auditionWindow, diagnosticLyric } from '../../core/singer_quality.js';

const props = defineProps({ compact: Boolean, embedded: Boolean });
const emit = defineEmits(['manage', 'selected', 'template']);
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
let player = null, url = '', revision = 0;

async function refresh() {
  ready.value = false;
  await Promise.all([ds.loadStatus(!props.compact), store.loadBanks()]);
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
async function audition(voice) {
  const same = playing.value === voice.dir;
  stop();
  if (same) return;
  const ticket = revision;
  busy.value = voice.dir;
  try {
    if (!bridge) throw new Error(t('桌面版不可用'));
    const req = {
      voicebank: voice.dir, bpm: 90, language: language.value,
      notes: [{ startBeat: 0, durBeat: 1.5, pitch: 62,
        lyric: diagnosticLyric(language.value) }],
    };
    const r = await bridge.diffsingerRender(auditionWindow({ ...req, device: device.value,
      params: { language: language.value, steps: AUDITION_STEPS, vocoder: ds.vocoderPick, speaker: ds.speakerPick,
        rawOutput: !store.protectOutput } }));
    if (revision !== ticket) return;
    if (!r?.ok || !r.bytes) throw new Error(r?.error || t('试听失败'));
    url = URL.createObjectURL(new Blob([new Uint8Array(r.bytes)], { type: 'audio/wav' }));
    player = new Audio(url);
    if (store.levelAuditions) player.volume = previewLevel(r.bytes);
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

function selectVoice(voice, template = false) {
  stop();
  if (store.busy) return;
  const track = current.value;
  let target;
  const empty = track?.kind === 'voice' && !track.singer && !track.notes.length;
  if (empty || (track?.kind === 'voice' && !template && (!track.singer || props.compact))) {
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
  if (error) app.toast(error, 'err');
  await refresh();
}
</script>

<template>
  <div class="singers" :class="{ compact }">
    <article class="singer">
      <div class="identity">
        <div class="sigil"><Icon name="spark" :size="20" /></div>
        <div><strong>DiffSinger</strong><small>{{ t('已装声库') }} · {{ store.banks.length }}</small></div>
      </div>
      <div class="actions">
        <button type="button" class="btn sm primary" data-guide="sing-ds-download"
          @click="router.push('/resources?tab=model&m=ds')">
          <Icon name="download" :size="12" /> {{ t('下载歌手') }}
        </button>
        <button v-if="ready && !ds.depsOk" type="button" class="btn sm" :disabled="ds.runtimeInstalling || !bridge" @click="repair">{{ ds.runtimeInstalling ? ds.runtimePct + '%' : t('修复依赖') }}</button>
        <button v-if="compact" type="button" class="btn sm" @click="emit('manage','training')">{{ t('导入声库') }}</button>
      </div>
    </article>
    <OpenUtauSinger v-if="!compact" :busy="!!busy" :playing="playing" @use="useLocal" @try="tryLocal"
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
.compact { grid-template-columns:repeat(auto-fit,minmax(min(188px,100%),1fr));gap:var(--sp-2); }
.compact .singer { padding:var(--sp-2);gap:var(--sp-2); }
.compact .sigil { width:36px;height:36px; }
</style>
