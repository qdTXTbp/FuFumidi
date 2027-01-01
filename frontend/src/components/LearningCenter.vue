<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useListening } from '../stores/listening.js';
import { useAppStore } from '../stores/app';
import { t } from '../core/i18n.js';
import { getAppVersion } from '../core/version.js';
const appVersion = ref('');
onMounted(async () => { appVersion.value = await getAppVersion(); });
import { lessons, morning, restoreCourse, stageOf, stages, welcome } from '../core/guide_lessons.js';
import { COURSE_PROGRESS as KEY } from '../core/startup_profile.js';
import { LESSON_STEPS } from '../core/guide_actions.js';
import { startPractice } from '../core/guide_practice.js';
import { studioLabs, matchesLab, explainShortcut, lessonMatches } from '../core/guide_studio.js';
import Icon from './Icon.vue';
import { useShortcutHints } from '../core/shortcut_hints.js';
const { keys: shortcutKeys } = useShortcutHints();

const props = defineProps({ resumeId: String });
const emit = defineEmits(['tour', 'close']);
const state = useAppStore();
const library = useListening();
const saved = ref(true);
function restore() {
  try { return restoreCourse(localStorage.getItem(KEY)); }
  catch { saved.value = false; return restoreCourse(null); }
}
const progress = ref(restore());
if (lessons.some(l => l.id === props.resumeId)) progress.value.id = props.resumeId;
const selected = ref(lessons.findIndex(l => l.id === progress.value.id));
const lesson = computed(() => lessons[selected.value]);
const lab = computed(() => studioLabs[lesson.value.id]);
const picks = ref([]);
const solved = computed(() => matchesLab(lab.value, picks.value));
function togglePick(index) {
  picks.value = picks.value.includes(index) ? picks.value.filter(item => item !== index) : [...picks.value, index];
}
function openLab() {
  stop();
  emit('close');
  location.hash = startPractice(state, lesson.value, lab.value.route);
}
const done = computed(() => progress.value.done);
const search = ref('');
const filtered = computed(() => lessons.map((l, i) => ({ ...l, i })).filter(l =>
  lessonMatches(l, stages[stageOf(l.i)], search.value, shortcutKeys.value)));
const answer = ref(-1);
const voicePack = !document.querySelector('meta[name="fufumidi-guide"][content="text-only"]');
const hasNarration = computed(() => voicePack && !lesson.value.textOnly);
const intro = ref(hasNarration.value && !props.resumeId && !done.value.length && selected.value === 0);
const caption = computed(() => intro.value ? welcome : lesson.value.caption);
const recording = computed(() => './guide-voice/' + (intro.value ? 'welcome' : lesson.value.id) + '.ogg');
const audio = ref(null);
const speaking = ref(false);
const failed = ref(false);
const volume = ref(.65);
const message = ref('');
const article = ref(null);
const panel = ref(null);
const busy = ref(false);
const tick = ref(540);
const solo = ref(false);
const beat = ref(0);
const listening = ref(false);
const listenFailed = ref(false);
let context = null;
function silencePreview() {
  const old = context;
  context = null;
  listening.value = false;
  if (old) void old.close().catch(() => { /* already closed */ });
}
async function demo() {
  if (listening.value) { silencePreview(); return; }
  if (state.playing) return;
  stop();
  listenFailed.value = false;
  try {
    const audioCtx = context = new AudioContext();
    listening.value = true;
    await audioCtx.resume();
    if (audioCtx !== context) return;
    const base = audioCtx.currentTime + .04;
    function play(pitch, at, length, gain) {
      const osc = audioCtx.createOscillator();
      const amp = audioCtx.createGain();
      osc.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
      amp.gain.setValueAtTime(0, at);
      amp.gain.linearRampToValueAtTime(gain * volume.value, at + .012);
      amp.gain.exponentialRampToValueAtTime(.0001, at + length);
      osc.connect(amp).connect(audioCtx.destination);
      osc.start(at);
      osc.stop(at + length);
      return osc;
    }
    if (lesson.value.id === 'play' && !solo.value) play(48, base, 2.4, .24);
    [60, 64, 67, 69].forEach((pitch, i) => {
      const at = base + .6 * i;
      const edit = lesson.value.id === 'edit';
      if (edit) play(86, at, .07, .10);
      const note = play(pitch, edit && i === 1 ? base + tick.value / 800 : at, .48, .18);
      if (i === 3) note.onended = () => { if (context === audioCtx) silencePreview(); };
    });
  } catch (err) {
    silencePreview();
    listenFailed.value = true;
  }
}
watch([solo, tick], silencePreview);
const practice = computed(() => {
  switch (lesson.value.id) {
    case 'edit': return tick.value === 480;
    case 'play': return solo.value;
    case 'lyrics': return beat.value === 1;
    default: return true;
  }
});
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(progress.value));
    saved.value = true;
  } catch { saved.value = false; }
}
function stop() {
  silencePreview();
  audio.value?.pause();
  speaking.value = false;
}
function switchVoice() {
  stop();
  failed.value = false;
  intro.value = !intro.value;
}
async function speak() {
  silencePreview();
  if (speaking.value) { stop(); return; }
  if (state.playing) return;
  if (!intro.value && audio.value?.ended) audio.value.currentTime = 0;
  failed.value = false;
  const el = audio.value;
  el.volume = volume.value;
  try { await el.play(); }
  catch (err) { if (err.name !== 'AbortError') failed.value = true; }
}
watch(() => state.playing, playing => { if (playing) stop(); });
watch(volume, v => { if (audio.value) audio.value.volume = v; });
function select(i) {
  stop();
  if (audio.value) audio.value.currentTime = 0;
  intro.value = false;
  failed.value = false;
  message.value = '';
  listenFailed.value = false;
  tick.value = 540;
  solo.value = false;
  beat.value = 0;
  picks.value = [];
  selected.value = i;
  progress.value.id = lessons[i].id;
  answer.value = -1;
  save();
  nextTick(() => {
    if (!article.value || !panel.value) return;
    article.value.scrollTop = 0;
    article.value.focus({ preventScroll: true });
    panel.value.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'nearest' });
  });
}
function choose(i) {
  if (!practice.value) return;
  answer.value = i;
  nextTick(() => article.value?.querySelector('.quiz [role=status]')?.scrollIntoView({ block: 'nearest' }));
  if (i === lesson.value.correct && !done.value.includes(lesson.value.id)) {
    progress.value.done.push(lesson.value.id);
    save();
  }
}
async function exportStudy() {
  if (busy.value) return;
  stop();
  busy.value = true;
  message.value = '';
  try {
    const r = await window.fuBridge?.saveBinary?.({ name: 'Morning.mid', data: Array.from(morning()) });
    if (!r?.canceled) message.value = r?.ok ? '练习曲已保存，请从曲库导入。' : '保存失败，请检查目录是否可写。';
  } catch { message.value = '练习曲需要在桌面应用内保存。'; }
  finally { busy.value = false; }
}
function openPage() {
  stop();
  emit('close');
  location.hash = startPractice(state, lesson.value, undefined, library);
}
function trap(e) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'F1') e.preventDefault();
  if (e.key !== 'Tab') return;
  const nodes = [...panel.value.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
  const idx = nodes.indexOf(document.activeElement);
  if (idx < 0 || (e.shiftKey ? idx === 0 : idx === nodes.length - 1)) {
    e.preventDefault();
    nodes[e.shiftKey ? nodes.length - 1 : 0]?.focus();
  }
}
const previous = document.activeElement;
onMounted(() => {
  panel.value.querySelector('[aria-current="step"]')?.focus();
});
onBeforeUnmount(() => {
  stop();
  previous?.focus?.({ preventScroll: true });
});
</script>

<template>
  <section ref="panel" class="academy" role="dialog" aria-modal="true" aria-labelledby="academy-title" lang="zh-CN" @keydown.stop="trap">
    <header>
      <div>
        <small>FUFUMIDI<span v-if="appVersion">　/　{{ appVersion }}</span></small>
        <h2 id="academy-title">音乐工坊</h2>
      </div>
      <div class="progress">
        <b>答题进度　{{ done.length }} / {{ lessons.length }}</b>
        <progress :value="done.length" :max="lessons.length" aria-label="答题进度"></progress>
      </div>
      <button class="btn sm" v-if="LESSON_STEPS[lesson.id]" @click="emit('tour',LESSON_STEPS[lesson.id])">{{ t('去操作') }}</button>
        <button class="btn sm" @click="emit('tour')">{{ t('界面导览') }}</button>
      <button class="icon-btn" :aria-label="t('关闭')" @click="emit('close')"><Icon name="close" :size="18" /></button>
    </header>
    <div class="course">
      <aside>
        <input v-model="search" type="search" placeholder="搜索手册与课程" aria-label="搜索手册与课程" />
        <nav aria-label="课程目录">
          <p v-if="!filtered.length">没有匹配的课程。试试「调教」或「更新」。</p>
          <template v-for="(item,n) in filtered" :key="item.id">
            <small v-if="!n || stageOf(filtered[n-1].i) !== stageOf(item.i)">{{ stages[stageOf(item.i)] }}</small>
            <button :aria-current="selected === item.i ? 'step' : undefined" :data-lesson="item.id" @click="select(item.i)">
              <span>{{ done.includes(item.id) ? '✓' : String(item.i + 1).padStart(2,'0') }}</span>{{ item.title }}
            </button>
          </template>
        </nav>
      </aside>
      <article ref="article" tabindex="0" aria-label="本课内容">
        <small>第 {{ selected + 1 }} 课　·　约 {{ lesson.min }} 分钟　·　{{ lesson.where }}</small>
        <h2>{{ lesson.title }}</h2>
        <div class="voice">
          <p>{{ caption }}</p>
          <audio v-if="hasNarration" :key="recording" ref="audio" :src="recording" preload="none" @playing="speaking = true" @pause="speaking = false" @ended="speaking = false" @error="failed = true"></audio>
          <div v-if="hasNarration" class="row">
            <button class="btn sm" data-voice :disabled="state.playing" @click="speak">{{ speaking ? '暂停讲解' : '听讲解' }}</button>
            <input v-model.number="volume" type="range" min="0" max="1" step="0.05" aria-label="讲解音量" />
            <button v-if="selected === 0" class="btn ghost sm" @click="switchVoice">{{ intro ? '本课提示' : '欢迎语' }}</button>
            <span>芙宁娜音色 · 本地合成</span>
          </div>
          <p v-if="hasNarration && (state.playing || failed)" role="status">{{ state.playing ? '暂停音乐后可听讲解。' : '音频不可用，请阅读上方文字。' }}</p>
        </div>
        <div class="row">
          <button class="btn sm" :disabled="busy" data-study @click="exportStudy">保存练习曲</button>
          <button class="btn sm" data-practice @click="openPage">前往实操 ↗</button>
          <span v-if="shortcutKeys.guide">按 {{ shortcutKeys.guide }} 返回本课</span><span v-else>点击帮助返回本课</span>
        </div>
        <p role="status">{{ message }}</p>
        <ol><li v-for="step in lesson.steps" :key="step">{{ explainShortcut(step, shortcutKeys) }}</li></ol>
        <h3>实操自查</h3><p>{{ lesson.check }}</p>
        <details :key="lesson.id"><summary>遇到问题</summary><p>{{ lesson.help }}</p></details>
        <section v-if="lab" :key="lab.title" class="quiz studio-lab">
          <small>7.5 · 进阶练习</small>
          <h3>{{ lab.title }}</h3>
          <ol><li v-for="step in lab.steps" :key="step">{{ step }}</li></ol>
          <p>{{ lab.task }}</p>
          <div class="row" role="group" :aria-label="lab.task">
            <button v-for="(choice,i) in lab.choices" :key="choice" type="button"
              class="btn sm" :class="{ primary: picks.includes(i) }" :aria-pressed="picks.includes(i)"
              @click="togglePick(i)">{{ choice }}</button>
          </div>
          <p role="status">{{ solved ? '完成！' + lab.feedback : picks.length ? '已选 ' + picks.length + ' 项，请对照目标调整。' : '仅在这里模拟，不调用设备、不改动工程。' }}</p>
          <div class="row">
            <button class="btn sm ghost" @click="picks = []">重置</button>
            <button class="btn sm" @click="openLab">{{ lab.route.startsWith('resources') ? '查看对应资源' : '打开练习页面' }} ↗</button>
          </div>
        </section>
        <div class="quiz">
          <h3>随堂挑战</h3>
          <div v-if="lesson.id === 'edit'">
            <label>移动第二个音，对准第二拍 · {{ tick }} tick
              <input v-model.number="tick" type="range" min="360" max="600" step="10" />
            </label>
            <div class="ruler"><i :style="{left: ((tick - 360) / 240 * 100) + '%'}"></i></div>
          </div>
          <div v-if="lesson.id === 'play'" class="row">
            <button class="btn sm" :aria-pressed="solo" @click="solo = !solo">Melody · S</button>
            <span>{{ solo ? '旋律独奏　▮▮▮　伴奏静音' : '试试独奏，只听旋律' }}</span>
          </div>
          <div v-if="lesson.id === 'lyrics'" class="row">
            将「光」落到第二拍
            <button v-for="b in 4" :key="b" class="btn sm" :aria-pressed="beat === b-1" @click="beat = b-1">{{ beat === b-1 ? '光' : b }}</button>
          </div>
          <div v-if="['edit','play'].includes(lesson.id)" class="row">
            <button class="btn sm" :disabled="state.playing" data-demo @click="demo">{{ listening ? '停止试听' : '试听四拍' }}</button>
            <label v-if="!hasNarration">{{ t('试听音量') }}
              <input v-model.number="volume" data-demo-volume type="range" min="0" max="1" step="0.05" />
            </label>
            <span>{{ listenFailed ? '试听不可用，仍可完成练习。' : lesson.id === 'edit' ? '听第二个音与节拍器是否对齐。' : '切换独奏后再听一次。' }}</span>
          </div>
          <p>{{ lesson.question }}</p>
          <div class="row">
            <button v-for="(choice,i) in lesson.answers" :key="choice" class="btn sm" :data-answer="i" :disabled="!practice"
              :aria-pressed="answer === i" @click="choose(i)">{{ choice }}</button>
          </div>
          <p role="status" aria-live="polite">{{ !practice ? '先试试上面的模拟操作。' : answer === -1 ? '模拟练习不会修改工程或提交任务。' : (answer === lesson.correct ? '答对了！' : '再试一次。') + lesson.why }}</p>
        </div>
        <p v-if="done.length === lessons.length">全部答题完成！请按毕业课的实操自查独立复核作品。</p>
      </article>
    </div>
    <footer>
      <span>{{ saved ? '答题进度仅保存在本机' : '无法保存进度，本次学习仍可继续。' }}</span>
      <button class="btn ghost sm" @click="emit('close')">稍后再说</button>
      <button class="btn primary sm" @click="search = ''; select((selected + 1) % lessons.length)">{{ selected + 1 === lessons.length ? '回到第一课' : '下一课' }}</button>
    </footer>
  </section>
</template>

<style scoped>
.academy {
  position: fixed; inset: 0; margin: auto; width: min(980px,94vw); height: min(800px,90vh);
  display: grid; grid-template-rows: auto minmax(0,1fr) auto; border: 1px solid var(--hairline);
  background: var(--surface); color: var(--text); border-radius: var(--r-lg); box-shadow: var(--sh-3);
  font-size: var(--fs-md); line-height: 1.65; overflow: hidden; user-select: text;
}
header,footer,.row { display: flex; align-items: center; gap: var(--sp-3); }
header,footer { padding: var(--sp-3) var(--sp-5); }
.row { flex-wrap: wrap; gap: var(--sp-2); }
h2,h3,p { margin: 0; }
h2 { font-size: var(--fs-xl); }
h3 { font-size: var(--fs-lg); }
small,span,.progress { font-size: var(--fs-sm); color: var(--slate); }
small { font-weight: 600; }
.progress { margin-left: auto; }
progress { display: block; height: 8px; width: 100%; }
input,progress { accent-color: var(--accent-sky); }
.course { display: grid; min-height: 0; grid-template-columns: clamp(185px,27%,270px) 1fr; border-block: 1px solid var(--hairline); }
aside { min-height: 0; display: flex; flex-direction: column; padding: var(--sp-3); background: var(--surface-soft); }
nav,article { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
nav small { display: block; margin: var(--sp-4) var(--sp-2) var(--sp-1); }
nav button { display: flex; align-items: baseline; gap: var(--sp-2); width: 100%; padding: var(--sp-2); color: inherit; background: transparent; text-align: left; cursor: pointer; font: inherit; border: 0; border-radius: var(--r-md); }
nav span { font-family: var(--font-num); width: 2ch; flex: none; }
nav button:hover { background: var(--surface); }
nav button[aria-current],button[aria-pressed=true] { background: color-mix(in srgb,var(--accent-sky) 18%,var(--surface)); font-weight: 700; }
input[type=search] { width: 100%; padding: var(--sp-2); font: inherit; border-radius: var(--r-md); border: 1px solid var(--hairline); color: inherit; background: var(--surface); }
article { padding: var(--sp-5); }
article:focus { outline: none; }
li,p:not(:empty) { margin-block: var(--sp-2); }
ol { padding-left: 1.5em; }
li::marker { font-weight: bold; }
.voice,.quiz { margin-block: var(--sp-3); padding: var(--sp-3) var(--sp-4); border-radius: var(--r-md); background: var(--surface-soft); }
.voice { border-inline-start: 3px solid var(--accent-sky); background: color-mix(in srgb,var(--accent-sky) 8%,var(--surface)); }
.studio-lab .btn { white-space: normal; height: auto; min-height: 28px; }
.voice input { width: 88px; }
.voice p { margin-top: 0; }
summary { cursor: pointer; font-weight: 600; }
.quiz input { display: block; width: 100%; }
.ruler { position: relative; width: calc(100% - 16px); height: 18px; margin: 0 auto; background: linear-gradient(to right, transparent 49.7%, var(--text) 49.7% 50.3%, transparent 50.3%); }
.ruler i { position: absolute; top: 4px; width: 12px; height: 10px; border-radius: var(--r-sm); transform: translateX(-50%); background: var(--accent-sky); }
footer span { margin-right: auto; }
@media(max-width:680px) {
  .course { grid-template-columns: 1fr; grid-template-rows: 25% 1fr; }
  aside { padding: var(--sp-2); }
  nav { display: flex; white-space: nowrap; }
  nav small,.progress { display: none; }
  header { justify-content: space-between; }
  article { padding: var(--sp-3); }
}
</style>
