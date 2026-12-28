<script setup>
// 新手引导 v5：章节式学习（6 章），首次打开自动出现；完成进度持久化。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { TOUR_PROGRESS, restoreGuideEntry } from '../core/startup_profile.js';
import { takePractice } from '../core/guide_practice.js';
import Icon from './Icon.vue';
import { useShortcutHints } from '../core/shortcut_hints.js';
import { useAppStore } from '../stores/app';
import LearningCenter from './LearningCenter.vue';
import { getLang, t } from '../core/i18n.js';

const state = useAppStore();
const { keys: shortcutKeys } = useShortcutHints();
function guideKeys(text) {
  return text.replaceAll('Ctrl+Shift+T', shortcutKeys.value.tabReopen || t('最近关闭'))
    .replaceAll('F1', shortcutKeys.value.guide || t('帮助'));
}
const SEEN_KEY = 'fufumidi_guide_ui4_seen';
const DONE_KEY = 'fufumidi_guide_done';
const resumeId = ref(takePractice(state));
const chapterIdx = ref(0);
const stepIdx = ref(0);
const targetRect = ref(null);
const targetMissing = ref(false);

const CHAPTERS = computed(() => [
  {
    id: 'start', icon: 'home', title: t('第一章 · 入门'), desc: t('五项左轨、顶栏标签、首页入口与外观抽屉。'),
    steps: [
      { title: t('欢迎使用 FuFumidi'), desc: t('一处完成播放、转录、编辑与导出。跟着走一遍，知道每块在哪里。'), selector: '', route: '#/home' },
      { title: t('左侧导航的六个入口'), desc: t('首页 / 音乐 / 音游 / 工作台 / 创作 / 资源。底部是命令面板、外观、帮助、设置、侧栏与播放栏开关。'), selector: '.primary-rail', route: '#/home' },
      { title: t('顶栏与曲目标签'), desc: t('点加号选曲，连播共用一个临时标签。双击保留，右键固定或分组。按 Ctrl+Shift+T 恢复关闭的标签。'), selector: '.topbar', route: '#/home' },
      { title: t('首页：继续或开始'), desc: t('继续上次工程；右上角小立绘旁边是当前曲目卡片，右侧是系统状态与最近项目。'), selector: '.home-view', route: '#/home' },
      { title: t('外观与帮助'), desc: t('左侧底部的调色板打开外观抽屉；问号随时重开本引导，F1 也可以。'), selector: '[data-guide="topbar-wallpaper"]', route: '#/home' },
    ],
  },
  {
    id: 'library', icon: 'music', title: t('第二章 · 音乐与曲库'), desc: t('导入、歌单、曲目操作、演奏、可视化与乐谱。'),
    steps: [
      { title: t('曲库：导入与整理'), desc: t('图标导入；搜索、整理方式、筛选都在左侧。'), selector: '[data-guide="sidebar-import"]', preview: 'sidebar', route: '#/home' },
      { title: t('歌单与快捷视图'), desc: t('歌单独立滚动；右键重命名 / 删除，拖动排序；全部 / 收藏 / 最近 / 最常用切换。'), selector: '[data-guide="sidebar-playlists"]', preview: 'sidebar', route: '#/home' },
      { title: t('曲目：点击与右键'), desc: t('单击选中、双击播放、右键管理；拖动排序，批量管理可多选。'), selector: '.sidebar-songs', preview: 'sidebar', route: '#/home' },
      { title: t('音乐：演奏 / 可视化 / 乐谱'), desc: t('音乐区分成三页：演奏看播放与混音，可视化看瀑布与频谱，乐谱看五线谱 / 总谱 / 简谱 / 六线谱。'), selector: '.group-tabs', route: '#/music?tab=play' },
      { title: t('乐谱：工具栏与分屏'), desc: t('乐谱页不再有页头贴片：轨道、模式、预览 / PDF / 跟随播放 / 导入 / XML / PNG / 分屏都在工具栏；谱面可缩放。'), selector: '.score-toolbar', route: '#/music?tab=score' },
    ],
  },
  {
    id: 'playedit', icon: 'edit', title: t('第三章 · 编辑与工作台'), desc: t('钢琴卷帘、检查器、歌词、分析、编排与聚焦联动。'),
    steps: [
      { title: t('统一工程与工作台'), desc: t('工作台有编辑、分析、调教、翻唱和台词合成五个标签。「编辑」默认打开钢琴卷帘，点顶栏「编排」切换到多轨时间线。'), selector: '.studio-heading .group-tabs', route: '#/views?tab=edit' },
      { title: t('空白轨与录音'), desc: t('点「工程」新建或打开工程、添加 MIDI 轨或鼓组轨。音频轨和伴奏轨可稍后添加素材。再次点击可收起工程栏。'), selector: '[data-edit-project]', route: '#/views?tab=edit' },
      { title: t('编辑器：工具与画布'), desc: t('选择 / 画笔 / 橡皮 / 静音 / 录音 / 步进；拖动移动音符，拖边缘改长度；滚轮缩放平移。'), selector: '[data-guide="edit-canvas"]', fallback: '[data-editor-panel="roll"]', route: '#/views?tab=edit' },
      { title: t('检查器与高级工具'), desc: t('检查器改音高 / 力度 / 起点 / 长度；「更多」展开可拖动的高级工具浮层，里面有量化、移调、逻辑、宏与 CC 泳道。'), selector: '.edit-view .et-insp', fallback: '[data-editor-panel="roll"]', route: '#/views?tab=edit' },
      { title: t('轨道颜色与名称'), desc: t('在检查器「轨道」页用色块区分轨道；点颜色按钮换色，点「自动」恢复。轨道名可直接编辑，保存后写入 MIDI。'), selector: '.ed-insp .insp-tab:nth-child(2)', fallback: '.edit-view .et-insp, [data-edit-project]', route: '#/views?tab=edit' },
      { title: t('保存与自动保存'), desc: t('编辑器里 Ctrl+S 保存工程。直接编辑 MIDI 时可能写回原文件，可用 Ctrl+Shift+S 另行导出 MIDI。'), selector: '[data-edit-save]', route: '#/views?tab=edit' },
      { title: t('歌词：对齐与批量处理'), desc: t('导入 LRC、逐字拆分、拖时间轴对齐、批量替换，然后导出字幕或写回音符。'), selector: '.ly-strip', fallback: '.lyr-toolbar', route: '#/views?tab=edit&panel=lyrics' },
      { title: t('分析：调性、和弦与密度'), desc: t('一首歌的调性、和弦、音高 / 力度 / 密度报告；用统计结果判断改写方向。'), selector: '.page', route: '#/views?tab=analyze' },
      { title: t('编排：时间线与片段'), desc: t('在「编辑」顶栏点「编排」。在「时间线」移动片段、添加标记或区间，切到「校对」逐段检查。'), selector: '[data-editor-panel="arrange"]', route: '#/views?tab=edit&panel=arrange' },
      { title: t('音 MAD 采样'), desc: t('点「工具 → 音 MAD 采样」，选择已有素材的音频轨。拖选波形并切片，按字母键试听，编排后另存 WAV 并加入新轨。'), selector: '.arr-tool-toggle', fallback: '[data-editor-panel="arrange"]', route: '#/views?tab=edit&panel=arrange' },
      { title: t('从片段回到钢琴卷帘'), desc: t('双击可编辑的 MIDI 片段，钢琴卷帘会选中对应范围的音符。也可点顶栏「钢琴卷帘」返回。'), selector: '[data-editor-panel="roll"]', route: '#/views?tab=edit&panel=arrange' },
      { title: t('调教：选歌手与画音符'), desc: t('调教默认打开大卷帘。点「导入 MIDI」或直接画音符，选择 DiffSinger 歌手。工程、乐句和渲染选项在「工具」里。'), selector: '[data-guide="sing-tools"]', fallback: '.sing-page', route: '#/views?tab=singer' },
      { title: t('翻唱：分离到混音'), desc: t('选歌 → 人声分离（可选）→ RVC 变声 → 混音导出；先确认模型与音色。'), selector: '.cv-wrap', route: '#/views?tab=cover' },
      { title: t('台词合成'), desc: t('在「台词合成」选择本机 GPT-SoVITS 角色，添加获授权的参考音频和原文。逐句试听后导出 WAV 或插入编排。'), selector: '[data-dialogue]', route: '#/views?tab=dialogue' },
    ],
  },
  {
    id: 'create', icon: 'create', title: t('第四章 · 创作'), desc: t('创作页支持音频转录、作品渲染、识谱和格式转换。'),
    steps: [
      { title: t('创作页签'), desc: t('音频转 MIDI 选「转录」，导出成品选「渲染」，读谱选「识谱」。日常文件处理可直接打开「格式转换」。'), selector: '.gp-tab', route: '#/transcode?tab=transcribe' },
      { title: t('转录：两栏工作区'), desc: t('左侧队列、右侧引擎与参数；不再三栏硬塞。'), selector: '.tr-view', route: '#/transcode?tab=transcribe' },
      { title: t('转录：队列与运行'), desc: t('队列独立滚动；选模型、性能档和高级参数后，右侧「运行」开始。运行中切页不会打断队列。'), selector: '.tr-drop-card', route: '#/transcode?tab=transcribe' },
      { title: t('转换：音频与视频并排'), desc: t('左边音频导出（格式 / 响度 / 分轨），右边视频导出（比例 / 帧率 / 质量）。'), selector: '.conv-duo', route: '#/transcode?tab=convert' },
    ],
  },
  {
    id: 'resources', icon: 'box', title: t('第五章 · 资源与扩展'), desc: t('模型、插件、音色与存储，四件事都在资源中心。'),
    steps: [
      { title: t('模型管理'), desc: t('模型管理分转录 / 人声分离 / 修复·VR / 调教；调教下再分调教模型 / DiffSinger / UTAU / RVC。'), selector: '.vm-page', route: '#/resources?tab=model' },
      { title: 'DiffSinger', desc: t('选择歌手，核对许可，下载后试听并新建歌声轨。'), selector: '.ds-catalog', route: '#/resources?tab=model&m=ds' },
      { title: t('插件中心'), desc: t('资源 → 插件中心：官方商店、已安装开关、插件日志与安装确认；插件目录可一键打开。'), selector: '.pc', route: '#/resources?tab=plugins' },
      { title: t('音色工坊'), desc: t('选择播放音色库（SF2 / 内置合成器），试听后一键应用；下载与导入也在这里。'), selector: '.sf-card', route: '#/resources?tab=soundfonts' },
      { title: t('音色包多语言'), desc: t('音色包会随界面语言切换名称、简介和分类；搜索也支持当前语言。'), selector: '.sf-card', route: '#/resources?tab=soundfonts' },
      { title: t('存储治理'), desc: t('查看分类占用，一键清理可重建缓存。清理模型、曲库和草稿时，需要再次确认。'), selector: '.storage-panel', route: '#/resources?tab=storage' },
    ],
  },
  {
    id: 'appearance', icon: 'palette', title: t('第六章 · 外观与效率'), desc: t('主题、壁纸、任务中心、设置与快捷键。'),
    steps: [
      { title: t('外观抽屉'), desc: t('主题 / 深浅 / 强调色 / 字号 / 密度 / 缩放 / 语言 / 减弱动态，全部集中在左侧调色板打开的抽屉里。'), selector: '.ap-drawer', route: '#/home', preview: 'appearance' },
      { title: t('统一壁纸库'), desc: t('动态仓库 / 在线静态 / 本地文件夹三类；静态动态同网格，支持直链下载，外链文件夹只登记路径不复制。'), selector: '.ap-tabs > button:nth-child(2)', route: '#/home', preview: 'appearance' },
      { title: t('任务中心'), desc: t('点击工作区底部的任务摘要，在右侧查看进度、日志和输出文件。'), selector: '.tc-dock', route: '#/home' },
      { title: t('设置、音效与快捷键'), desc: t('设置里改 GPU / 功能 / 快捷键 / 更新；音效默认全 100%，可分类调音量；F1 随时重开本引导。'), selector: '[data-guide=\'topbar-settings\']', route: '#/home' },
    ],
  },
]);
const entry = restoreGuideEntry(CHAPTERS.value.map(c => c.id), getLang(), resumeId.value);
const mode = ref(entry.mode);
const doneChapters = ref(entry.done);
const chapter = computed(() => CHAPTERS.value[chapterIdx.value] || CHAPTERS.value[0]);
const step = computed(() => chapter.value.steps[stepIdx.value] || chapter.value.steps[0]);
const overallDone = computed(() => doneChapters.value.length);
const overallPct = computed(() => Math.round((overallDone.value / CHAPTERS.value.length) * 100));
const isDone = (id) => doneChapters.value.includes(id);

let measureTimer = 0;
function measure() { measureTarget(0); }
function measureTarget(retry) {
  clearTimeout(measureTimer);
  if (mode.value !== 'lesson' || !step.value.selector) { targetRect.value = null; targetMissing.value = false; return; }
  const visibleTarget = selector => Array.from(document.querySelectorAll(selector)).find(node => node.getClientRects().length);
  const el = visibleTarget(step.value.selector) || (step.value.fallback && visibleTarget(step.value.fallback));
  if (!el && retry < 4) {
    measureTimer = setTimeout(() => measureTarget(retry + 1), 200);
    return;
  }
  if (!el) { targetRect.value = null; targetMissing.value = true; return; }
  try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }); } catch (e) {}
  measureTimer = setTimeout(() => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) { targetRect.value = null; targetMissing.value = true; return; }
    targetRect.value = { left: r.left - 6, top: r.top - 6, width: r.width + 12, height: r.height + 12 };
    targetMissing.value = false;
  }, 240);
}
// Restore only panels the tour itself opened, including on Escape and unmount.
const activeStep = computed(() => mode.value === 'lesson' ? step.value : null);
watch(() => activeStep.value?.preview, (preview, _, onCleanup) => {
  if (preview === 'sidebar' && !state.sidebarOpen) {
    state.sidebarOpen = true;
    onCleanup(() => { state.sidebarOpen = false; });
  } else if (preview === 'appearance' && !state.ui.appearanceOpen) {
    state.ui.appearanceOpen = true;
    onCleanup(() => { state.ui.appearanceOpen = false; });
  }
});
watch(activeStep, s => {
  clearTimeout(measureTimer);
  targetRect.value = null;
  targetMissing.value = false;
  if (!s) return;
  if (s.route && location.hash !== s.route) location.hash = s.route;
  measureTimer = setTimeout(measure, 520);
});
function goStep(n) {
  stepIdx.value = Math.max(0, Math.min(chapter.value.steps.length - 1, n));
}
function openChapter(i) {
  chapterIdx.value = i; stepIdx.value = 0; mode.value = 'lesson';
}
function saveProgress() { try { localStorage.setItem(TOUR_PROGRESS, JSON.stringify(doneChapters.value)); } catch (e) {} }
function finishChapter() {
  const id = chapter.value.id;
  if (!doneChapters.value.includes(id)) { doneChapters.value.push(id); saveProgress(); }
  if (doneChapters.value.length >= CHAPTERS.value.length) { mode.value = 'complete'; targetRect.value = null; return; }
  mode.value = 'catalog'; targetRect.value = null;
}
function nextStep() { if (stepIdx.value >= chapter.value.steps.length - 1) finishChapter(); else goStep(stepIdx.value + 1); }
function prevStep() { if (stepIdx.value === 0) { mode.value = 'catalog'; targetRect.value = null; } else goStep(stepIdx.value - 1); }
function markSeen() {
  try { localStorage.setItem(SEEN_KEY, '1'); localStorage.setItem(DONE_KEY, '1'); } catch (e) {}
  try { window.fuBridge && window.fuBridge.saveSettings && window.fuBridge.saveSettings({ guide_done: true }); } catch (e) {}
}
function close() { markSeen(); state.ui.guideOpen = false; }
function startNext() { const i = CHAPTERS.value.findIndex((c) => !doneChapters.value.includes(c.id)); openChapter(i >= 0 ? i : 0); }
function onKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
  if (mode.value === 'academy') return;
  if (mode.value === 'lesson') {
    if (e.key === 'Enter' && e.target?.closest?.('.guide-card button')) return;
    if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowLeft') prevStep(); else nextStep();
    }
  }
}
onMounted(() => { window.addEventListener('keydown', onKey, true); window.addEventListener('resize', measure); });
onBeforeUnmount(() => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', measure); clearTimeout(measureTimer); });
</script>

<template>
  <Teleport to="body">
    <div class="guide-mask" :class="{ 'no-target': mode !== 'lesson' || !targetRect }" @click.self="close">
      <div v-if="mode === 'lesson' && targetRect" class="guide-ring" :style="{ left: targetRect.left + 'px', top: targetRect.top + 'px', width: targetRect.width + 'px', height: targetRect.height + 'px' }"></div>

      <LearningCenter v-if="mode === 'academy'" :resume-id="resumeId" @tour="resumeId = undefined; mode = 'catalog'" @close="close" />
      <section v-else-if="mode === 'catalog'" class="guide-card guide-catalog" role="dialog" aria-modal="true">
        <div class="guide-top">
          <div><span class="guide-eyebrow">FUFUMIDI GUIDE</span><h2>{{ t('新手引导') }}</h2></div>
          <button class="icon-btn" :title="t('跳过')" :aria-label="t('跳过')" @click="close"><Icon name="close" :size="16" /></button>
        </div>
        <p class="guide-lead">{{ t('按章节学习，覆盖全部功能区；随时可以回来继续。') }}</p>
        <div class="guide-overall"><i :style="{ width: overallPct + '%' }"></i></div>
        <div class="guide-overall-txt">{{ t('已完成') }} {{ overallDone }} / {{ CHAPTERS.length }} {{ t('章') }} · {{ overallPct }}%</div>
        <div class="guide-chapters">
          <button v-for="(c, i) in CHAPTERS" :key="c.id" class="guide-ch" :class="{ done: isDone(c.id) }" @click="openChapter(i)">
            <span class="guide-ch-ic"><Icon :name="c.icon" :size="17" /></span>
            <span class="guide-ch-copy"><b>{{ c.title }}</b><small>{{ c.desc }}</small></span>
            <span class="guide-ch-steps">{{ isDone(c.id) ? t('已完成') : c.steps.length + ' ' + t('步') }}</span>
            <Icon :name="isDone(c.id) ? 'check' : 'forward'" :size="13" />
          </button>
        </div>
        <div class="guide-bottom">
          <button class="btn sm" @click="mode = 'academy'">{{ t('音乐工坊 · 中文课程') }}</button>
          <button class="btn ghost sm" @click="close">{{ t('稍后再说') }}</button>
          <button class="btn primary sm" @click="startNext">{{ overallDone ? t('继续学习') : t('开始学习') }} <Icon name="forward" :size="13" /></button>
        </div>
      </section>

      <section v-else-if="mode === 'lesson'" class="guide-card" role="dialog" aria-modal="true">
        <div class="guide-top">
          <button class="guide-back" @click="mode = 'catalog'; targetRect = null"><Icon name="back" :size="13" /> {{ t('章节') }}</button>
          <button class="icon-btn" :title="t('跳过')" :aria-label="t('跳过')" @click="close"><Icon name="close" :size="16" /></button>
        </div>
        <div class="guide-ch-line">{{ chapter.title }}<span>{{ stepIdx + 1 }} / {{ chapter.steps.length }}</span></div>
        <div class="guide-progress"><i v-for="(s, i) in chapter.steps" :key="i" :class="{ on: i === stepIdx, done: i < stepIdx }"></i></div>
        <div class="guide-step" :key="stepIdx">
          <span class="guide-ico"><Icon :name="chapter.icon" :size="20" /></span>
          <div><h2>{{ step.title }}</h2><p>{{ guideKeys(step.desc) }}</p></div>
        </div>
        <div class="guide-hint" v-if="targetMissing">{{ t('这一步的目标当前不在屏幕上，继续即可。') }}</div>
        <div class="guide-bottom">
          <span class="guide-count">{{ chapterIdx + 1 }} / {{ CHAPTERS.length }}</span>
          <div class="guide-actions">
            <button class="btn ghost sm" @click="prevStep">{{ stepIdx === 0 ? t('章节') : t('上一步') }}</button>
            <button v-if="stepIdx < chapter.steps.length - 1" class="btn primary sm" @click="nextStep">{{ t('下一步') }} <Icon name="forward" :size="13" /></button>
            <button v-else class="btn primary sm" @click="finishChapter">{{ t('完成本章') }} <Icon name="check" :size="13" /></button>
          </div>
        </div>
        <div class="guide-foot">{{ guideKeys(t('← → 切换 · Esc 跳过 · F1 随时重开')) }}</div>
      </section>

      <section v-else class="guide-card guide-catalog" role="dialog" aria-modal="true">
        <div class="guide-done-ico"><Icon name="check" :size="28" /></div>
        <h2>{{ t('全部章节已完成') }}</h2>
        <p class="guide-lead">{{ guideKeys(t('你已经把主要功能区走了一遍；F1 可以随时重看任意章节。')) }}</p>
        <div class="guide-bottom"><button class="btn ghost sm" @click="mode = 'catalog'; targetRect = null">{{ t('再看一遍') }}</button><button class="btn primary sm" @click="close">{{ t('开始使用') }}</button></div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.guide-mask { position: fixed; inset: 0; z-index: calc(var(--z-overlay) + 1); background: transparent; }
.guide-mask.no-target { background: color-mix(in srgb, var(--canvas) 58%, transparent); }
.guide-ring { position: fixed; z-index: 1; border: 2px solid var(--accent-sky); border-radius: var(--r-md); pointer-events: none; box-shadow: 0 0 0 9999px color-mix(in srgb, var(--canvas) 58%, transparent), 0 0 0 3px color-mix(in srgb, var(--accent-sky) 16%, transparent), 0 0 30px color-mix(in srgb, var(--accent-sapphire) 28%, transparent); transition: left var(--motion-base) var(--ease-out), top var(--motion-base) var(--ease-out), width var(--motion-base) var(--ease-out), height var(--motion-base) var(--ease-out); }
.guide-card { position: fixed; z-index: 2; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(560px, calc(100vw - var(--sp-6) * 2)); max-height: 86vh; overflow-y: auto; padding: var(--sp-5); border: 1px solid color-mix(in srgb, var(--ornament) 46%, var(--hairline)); border-radius: var(--r-lg); background-color: color-mix(in srgb, var(--surface) 86%, transparent); backdrop-filter: var(--glass-blur); box-shadow: var(--sh-3); color: var(--text); }
.guide-top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); }
.guide-eyebrow { color: var(--accent-sky); font: var(--fs-xs) var(--font-num); letter-spacing: .16em; }
.guide-top h2 { margin: var(--sp-1) 0 0; font-size: var(--fs-xl); letter-spacing: -.02em; }
.guide-lead { margin: var(--sp-3) 0 var(--sp-4); color: var(--text2); font-size: var(--fs-sm); line-height: 1.65; }
.guide-overall { height: 5px; border-radius: var(--r-pill); background: var(--surface-soft); overflow: hidden; }
.guide-overall i { display: block; height: 100%; background: linear-gradient(90deg, var(--accent-sapphire), var(--accent-sky)); border-radius: var(--r-pill); }
.guide-overall-txt { margin: var(--sp-2) 0 var(--sp-3); color: var(--text3); font: var(--fs-xs) var(--font-num); }
.guide-chapters { display: flex; flex-direction: column; gap: var(--sp-2); }
.guide-ch { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-2) var(--sp-3); border: 1px solid var(--hairline); border-radius: var(--r-md); background: color-mix(in srgb, var(--surface) 58%, transparent); color: var(--text); text-align: left; cursor: pointer; }
.guide-ch:hover { border-color: color-mix(in srgb, var(--accent-sky) 35%, var(--hairline)); background: color-mix(in srgb, var(--accent-sapphire) 8%, var(--surface)); }
.guide-ch.done { border-color: color-mix(in srgb, var(--accent-sky) 24%, var(--hairline)); }
.guide-ch-ic { width: 32px; height: 32px; border-radius: var(--r-sm); display: grid; place-items: center; flex: none; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sapphire) 12%, var(--surface)); }
.guide-ch-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.guide-ch-copy b { font-size: var(--fs-sm); }
.guide-ch-copy small { color: var(--text3); font-size: var(--fs-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.guide-ch-steps { flex: none; color: var(--accent-sky); font: var(--fs-xs) var(--font-num); }
.guide-back { display: inline-flex; align-items: center; gap: var(--sp-1); border: 0; background: transparent; color: var(--text3); font-size: var(--fs-xs); cursor: pointer; padding: 0; }
.guide-ch-line { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); margin-top: var(--sp-2); color: var(--text2); font-size: var(--fs-xs); }
.guide-ch-line span { color: var(--text3); font-family: var(--font-num); }
.guide-progress { display: flex; gap: var(--sp-1); margin: var(--sp-3) 0 var(--sp-4); }
.guide-progress i { height: 2px; flex: 1; border-radius: var(--r-pill); background: color-mix(in srgb, var(--hairline) 80%, transparent); }
.guide-progress i.done { background: color-mix(in srgb, var(--accent-sky) 55%, transparent); }
.guide-progress i.on { background: var(--accent-sky); box-shadow: 0 0 10px color-mix(in srgb, var(--accent-sky) 45%, transparent); }
.guide-step { display: flex; align-items: flex-start; gap: var(--sp-3); }
.guide-ico { width: 40px; height: 40px; border-radius: var(--r-md); display: grid; place-items: center; flex: none; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sapphire) 16%, var(--surface)); border: 1px solid color-mix(in srgb, var(--accent-sky) 22%, var(--hairline)); }
.guide-step h2 { margin: 0 0 var(--sp-1); font-size: var(--fs-lg); }
.guide-step p { margin: 0; color: var(--text2); font-size: var(--fs-sm); line-height: 1.7; }
.guide-hint { margin-top: var(--sp-3); padding: var(--sp-2) var(--sp-3); border-radius: var(--r-sm); background: color-mix(in srgb, var(--accent-sky) 8%, var(--surface)); color: var(--text3); font-size: var(--fs-xs); }
.guide-bottom { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); margin-top: var(--sp-5); }
.guide-count { color: var(--text3); font: var(--fs-xs) var(--font-num); }
.guide-actions { display: flex; align-items: center; gap: var(--sp-2); }
.guide-foot { margin-top: var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--hairline); color: var(--text3); font-size: var(--fs-xs); text-align: center; }
.guide-done-ico { width: 56px; height: 56px; margin: var(--sp-4) auto var(--sp-2); border-radius: 50%; display: grid; place-items: center; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sapphire) 16%, var(--surface)); border: 1px solid color-mix(in srgb, var(--accent-sky) 30%, var(--hairline)); }
.guide-catalog h2 { margin: var(--sp-1) 0; font-size: var(--fs-xl); }
@media (max-width: 760px) { .guide-card { width: calc(100vw - var(--sp-4) * 2); max-height: 80vh; padding: var(--sp-4); } }
</style>
