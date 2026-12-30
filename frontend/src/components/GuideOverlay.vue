<script setup>
// Localized task directory and spotlight steps. The music workshop keeps its own progress.
import { computed, onBeforeUnmount, onMounted, ref, watch, nextTick } from 'vue';
import { useListening } from '../stores/listening.js';
import { TOUR_CURSOR, findGuideSteps, restoreTourCursor, spotlightBox, placeGuide } from '../core/guide_navigation.js';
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
    id: 'start', icon: 'home', title: t('认识 FuFumidi'), desc: t('六个入口、曲目标签和 Dot 助手'),
    steps: [
      { id: 'navigate', title: t('从哪里开始'), desc: t('听歌或看谱选「音乐」，修音符或做歌声选「工作台」，把录音转成 MIDI 或导出视频选「创作」。'),
        selector: '.primary-rail .rail-items', fallback: '.primary-rail', route: '#/home' },
      { id: 'tabs', title: t('查找和保留曲目'), desc: t('点顶栏的加号找曲目。双击临时标签可保留，右键可固定或分组。按 Ctrl+Shift+T 恢复刚关掉的标签。'),
        selector: '.topbar', fallback: '.rail-items', route: '#/home' },
      { id: 'dot', title: t('向 Dot 问路'), desc: t('点左下角的 Dot，试试询问如何导入 MIDI。需要执行操作时，先核对目标曲目、修改范围和权限。'),
        selector: '[data-guide="dot"]', fallback: '.rail-items', route: '#/home' },
      { id: 'help', title: t('随时回来继续'), desc: t('点问号或按 F1 打开引导。可搜索具体操作，也可进入音乐工坊，用练习曲边听边学。'),
        selector: '[data-guide="topbar-help"]', fallback: '.rail-items', route: '#/home' },
    ],
  },
  {
    id: 'library', icon: 'music', title: t('音乐与双曲库'), desc: t('导入、播放、音频联动、瀑布流与乐谱'),
    steps: [
      { id: 'source', title: t('先选曲库'), desc: t('在「MIDI 曲库」和「音频曲库」之间切换。两边分别保留歌单、收藏和队列。浏览另一边时，当前曲目会继续播放。'),
        selector: '.music-switch .sources', fallback: '.music-switch', route: '#/music?tab=play', preview: 'midi' },
      { id: 'import', title: t('导入第一首 MIDI'), desc: t('点导入按钮，或把 MIDI 文件拖进曲库。单击选中，双击播放。可以把曲目拖入歌单，也能用右键菜单添加。'),
        selector: '[data-guide="sidebar-import"]', fallback: '[data-guide="rail-sidebar"]', route: '#/music?tab=play', preview: 'sidebar' },
      { id: 'local', title: t('添加本地音频'), desc: t('选「添加文件」或「文件夹」。默认只记录原文件位置，普通音频不参与云同步。移动文件后请在曲库中重新定位。'),
        selector: '[data-audio-import]', fallback: '.music-switch .sources', route: '#/music?tab=play', preview: 'audio' },
      { id: 'link', title: t('音频联动与 MIDI 对齐'), desc: t('打开「MIDI 联动」，选择音频和对应的 MIDI，调整偏移和锚点。选好可视化、练习或音游用途后点「确认关联」。声音只来自音频。'),
        selector: '[data-audio-section="link"]', fallback: '.music-switch .group-tabs', route: '#/music?tab=play', preview: 'link' },
      { id: 'views', title: t('演奏、可视化、卷帘与乐谱'), desc: t('回到 MIDI 曲库。在「演奏」里独奏或静音声部，用「卷帘」检查起音，在「乐谱」中跟随播放。'),
        selector: '.music-switch .group-tabs', fallback: '.music-switch', route: '#/music?tab=play', preview: 'midi' },
      { id: 'viz', title: t('试弹琴键和切换舞台'), desc: t('在瀑布流里单击琴键，或按住鼠标左键划过琴键。查看波形选仪表盘，换舞台选镜头石阶、云上回廊或光尾。'),
        selector: '.viz-page .vc-head', fallback: '.music-switch .group-tabs', route: '#/music?tab=viz', preview: 'midi' },
      { id: 'score', title: t('跟谱练习'), desc: t('选择声部和谱面样式，打开跟随播放。想把滚动乐谱做成视频，可到「创作 → 渲染」选择乐谱模板。'),
        selector: '.score-toolbar', fallback: '.music-switch .group-tabs', route: '#/music?tab=score', preview: 'midi' },
    ],
  },
  {
    id: 'rhythm', icon: 'rhythm', title: t('六键音游'), desc: t('唱片选曲、六键练习、演出与复练'),
    steps: [
      { id: 'pick', title: t('拖动唱片选曲'), desc: t('进入「选曲」，拖动唱片轮盘或用滚轮切歌，W 和 S 也能切换。先选较低难度，再试自动演示。'),
        selector: '#rh-tab-library', fallback: '.rh-tabs', route: '#/rhythm' },
      { id: 'keys', title: t('练短按、和弦和长按'), desc: t('点问号进入「演奏指南」。默认左手 A S D，右手 J K L。两个亮键一起按，长按等进度填满再松开。'),
        selector: '[data-rhythm-guide]', fallback: '.rh-tabs', route: '#/rhythm' },
      { id: 'show', title: t('演出与延迟校准'), desc: t('在齿轮里选择经典竞技、剧院演出或未来光域。先校准设备和输入延迟，再调下落速度。需要时可减少动效。'),
        selector: '[data-rhythm-options]', fallback: '.rh-tabs', route: '#/rhythm' },
      { id: 'retry', title: t('回看成绩和复练'), desc: t('在成绩与回放里查看判定分布。回到薄弱小节慢速复练。需要改音符或编排演出时进入谱面工坊。'),
        selector: '#rh-tab-history', fallback: '.rh-tabs', route: '#/rhythm' },
    ],
  },
  {
    id: 'playedit', icon: 'edit', title: t('编辑与人声'), desc: t('工程、卷帘、歌词、编排和三种人声工具'),
    steps: [
      { id: 'project', title: t('新建或打开工程'), desc: t('点「工程」新建或打开新版 .fufu 工程。旧版工程无法直接打开，改后缀也不能转换。保存时给新工程另取文件名。'),
        selector: '[data-edit-project]', fallback: '[data-view="edit"]', route: '#/views?tab=edit' },
      { id: 'roll', title: t('在大卷帘里编辑'), desc: t('拖动音符改变起点和音高，拖边缘改时值。需要检查器、量化、移调或其他工具时再展开。试完可撤销。'),
        selector: '[data-guide="edit-canvas"]', fallback: '[data-editor-panel="roll"]', route: '#/views?tab=edit' },
      { id: 'inspect', title: t('检查器与轨道'), desc: t('选中音符可精确改力度、起点和长度。打开检查器的轨道页，可给声部改名、换色。'),
        selector: '.edit-view .et-insp', fallback: '[data-editor-panel="roll"]', route: '#/views?tab=edit' },
      { id: 'lyrics', title: t('在编辑里对齐歌词'), desc: t('在编辑器中展开歌词轨，导入 LRC 或输入歌词，拖动歌词对齐音符。导出字幕前先检查第一句和末句。'),
        selector: '.ly-strip, .lyr-toolbar', fallback: '[data-editor-panel="roll"]', route: '#/views?tab=edit&panel=lyrics' },
      { id: 'arrange', title: t('切到编排时间线'), desc: t('点「编排」移动或裁剪片段，拖音频边角调淡入淡出。双击 MIDI 片段可回卷帘。按 Esc 取消拖动。'),
        selector: '[data-editor-panel="arrange"]', fallback: '[data-view="edit"]', route: '#/views?tab=edit&panel=arrange' },
      { id: 'slice', title: t('切片与音 MAD 采样'), desc: t('在编排的「工具」中打开「音 MAD 采样」，选音频轨后拖选波形。按键试听切片，确认后另存或加入轨道。'),
        selector: '.arr-tool-toggle', fallback: '[data-editor-panel="arrange"]', route: '#/views?tab=edit&panel=arrange' },
      { id: 'analysis', title: t('用分析定位难点'), desc: t('查看调性、和弦和密度报告。找到密集小节后回编辑器，缩小练习范围再复听。'),
        selector: '[data-view="analyze"]', fallback: '.studio-heading', route: '#/views?tab=analyze' },
      { id: 'singer', title: t('调教用 DiffSinger'), desc: t('在调教卷帘选歌手，导入 MIDI 或画音符，填词后先试唱一句。音符属性、参数曲线和渲染按需展开。'),
        selector: '[data-guide="roll-choose"], [data-guide="sing-tools"]', fallback: '[data-view="singer"]', route: '#/views?tab=singer&singTab=editor' },
      { id: 'training', title: t('制作和盲听声库'), desc: t('在「歌手与训练 → 本机制库」检查环境和授权的歌唱干声。先做诊断，再训练。盲听时用未参加训练和验证的授权词谱。'),
        selector: '[data-guide="ds-local"]', fallback: '[data-guide="sing-tab-training"], [data-view="singer"]', route: '#/views?tab=singer&singTab=training' },
      { id: 'cover', title: t('翻唱用 RVC'), desc: t('对已有歌声换音色。整首混音先分离人声和伴奏，干声可以跳过分离。选择授权音色，试听短段再混音导出。'),
        selector: '.cv-nav', fallback: '[data-view="cover"]', route: '#/views?tab=cover' },
      { id: 'speech', title: t('台词合成用 GPT-SoVITS'), desc: t('选本机角色，添加有授权的参考语音及原文。输入台词并逐句试听，确认后导出 WAV 或加入编排。'),
        selector: '[data-view="dialogue"]', fallback: '[data-dialogue]', route: '#/views?tab=dialogue' },
    ],
  },
  {
    id: 'create', icon: 'create', title: t('转录与创作'), desc: t('选引擎、复核音符、识谱、渲染和格式转换'),
    steps: [
      { id: 'engines', title: t('按素材选择引擎'), desc: t('混合录音或人声选「通用识别」，纯钢琴选「钢琴专用」。需要先分离或修复时选「音频处理」。'),
        selector: '.tr-modes', fallback: '[data-view="transcribe"]', route: '#/transcode?tab=transcribe' },
      { id: 'queue', title: t('添加录音并运行'), desc: t('把录音拖入队列，选择已下载的模型。先用短片段试跑，按需调节阈值和降噪。切换页面后可在任务中心看进度。'),
        selector: '[data-guide="audio-drop"]', fallback: '.tr-modes', route: '#/transcode?tab=transcribe' },
      { id: 'review', title: t('转录后去哪里校对'), desc: t('转录完成后点「校对与编排」。已有 MIDI 时可点右侧「创作工程」，选择「当前曲目」或打开文件，进入音符复核、速度地图和版本对照。'),
        selector: '[data-creation-open]', fallback: '[data-view="transcribe"]', route: '#/transcode?tab=transcribe' },
      { id: 'score-input', title: t('识别图片或 PDF 乐谱'), desc: t('选择「识谱」，添加乐谱图片或 PDF，核对页序和识别参数。导出 MIDI 或 MusicXML 前检查节拍、反复与声部。'),
        selector: '.sc-dropzone', fallback: '[data-view="score"]', route: '#/transcode?tab=score' },
      { id: 'render', title: t('渲染音频和视频'), desc: t('渲染页可导出音频、分轨或视频。「可视化模板」中可以选择瀑布流、仪表盘、石阶、光尾或滚动乐谱。先预览短段再导出。'),
        selector: '#ve-visual, #ve-spectrum', fallback: '[data-render-tab="single"], [data-view="convert"]', route: '#/transcode?tab=convert' },
      { id: 'format', title: t('转换格式并查看记录'), desc: t('添加文件，选择目标格式和输出位置。原文件保留，完成后点「本次记录」查找结果。'),
        selector: '[data-fc-choose]', fallback: '[data-view="format"]', route: '#/transcode?tab=format' },
    ],
  },
  {
    id: 'resources', icon: 'box', title: t('资源与存储'), desc: t('下载模型、声库和音色，管理插件与磁盘'),
    steps: [
      { id: 'models', title: t('找到对应的模型'), desc: t('模型管理按用途分类。先看模型的适用范围、大小和安装状态，再按需下载。缺少依赖时先查看提示。'),
        selector: '.vm-tab', fallback: '.rc-tab.on', route: '#/resources?tab=model' },
      { id: 'bank', title: t('歌声、变声与台词资源'), desc: t('选 DiffSinger 歌手、RVC 音色或 GPT-SoVITS 角色。打开来源查看许可和使用条件，按需安装，先用短句试听。'),
        selector: '[data-guide="vm-tab-ds"]', fallback: '.rc-tab.on', route: '#/resources?tab=model&m=ds' },
      { id: 'instruments', title: t('更换 MIDI 播放音色'), desc: t('音色工坊提供内置合成器和 SoundFont 音色库。试听后再应用，播放同一小节比较变化。'),
        selector: '.sf-card.active-card', fallback: '.rc-tab.on', route: '#/resources?tab=soundfonts' },
      { id: 'plugins', title: t('查看插件权限'), desc: t('在插件中心核对来源、版本和权限，只启用可信插件。发生异常时先停用最近加入的插件，再查看日志。'),
        selector: '[data-guide="rc-plugins-tab"]', fallback: '.rc-tabs', route: '#/resources?tab=plugins' },
      { id: 'space', title: t('检查磁盘占用'), desc: t('打开存储治理查看各类占用。优先清理可重建缓存，先确认文件归属，再处理模型或草稿。'),
        selector: '[data-guide="rc-storage-tab"]', fallback: '.rc-tabs', route: '#/resources?tab=storage' },
    ],
  },
  {
    id: 'appearance', icon: 'palette', title: t('外观、任务与设置'), desc: t('调整界面、追踪任务、设置关闭行为'),
    steps: [
      { id: 'look', title: t('调整界面与壁纸'), desc: t('点调色板设置主题、字号、密度和界面缩放。使用壁纸时可调整背景强度，想少些动画可打开减弱动态。'),
        selector: '[data-guide="topbar-wallpaper"]', fallback: '.primary-rail', route: '#/home' },
      { id: 'tasks', title: t('跟踪后台任务'), desc: t('点底部任务中心查看转录、渲染、下载和训练。展开任务能看进度与日志，已完成的任务可查看输出。'),
        selector: '[data-guide="task-center-btn"]', fallback: '[data-guide="topbar-settings"]', route: '#/home' },
      { id: 'exit', title: t('选关闭窗口后的行为'), desc: t('默认每次询问。点关闭后可选最小化到托盘或退出应用，勾选「记住我的选择」后一直沿用。可在「设置 → 功能 → 关闭主窗口时」改回每次询问。'),
        selector: '[data-guide="topbar-settings"]', fallback: '.primary-rail', route: '#/home' },
      { id: 'shortcuts', title: t('查找设置和快捷键'), desc: t('在设置里搜索功能或录制快捷键。保存后试一次新按键。忘记引导快捷键时，点问号也能继续。'),
        selector: '[data-guide="topbar-settings"]', fallback: '.primary-rail', route: '#/home' },
    ],
  },
]);
const entry = restoreGuideEntry(CHAPTERS.value.map(c => c.id), getLang(), resumeId.value);
const cursor=ref(null);
try { cursor.value=restoreTourCursor(CHAPTERS.value, localStorage.getItem(TOUR_CURSOR)); } catch {}
const mode = ref(!resumeId.value && cursor.value ? 'catalog' : entry.mode);
const query=ref(''), mask=ref(null), lessonCard=ref(null), search=ref(null), cardStyle=ref({});
const matches=computed(()=>findGuideSteps(CHAPTERS.value,query.value,guideKeys));
const resumeLabel=computed(()=>cursor.value && CHAPTERS.value[cursor.value.chapter]?.steps[cursor.value.step]?.title);
const library=useListening();
let stay=false;
const doneChapters = ref(entry.done);
const chapter = computed(() => CHAPTERS.value[chapterIdx.value] || CHAPTERS.value[0]);
const step = computed(() => chapter.value.steps[stepIdx.value] || chapter.value.steps[0]);
const overallDone = computed(() => doneChapters.value.length);
const overallPct = computed(() => Math.round((overallDone.value / CHAPTERS.value.length) * 100));
const isDone = (id) => doneChapters.value.includes(id);

let measureTimer=0, raf=0, observer, anchor, until=0;
function detach() {
  clearTimeout(measureTimer);
  cancelAnimationFrame(raf);
  observer?.disconnect();
  anchor=null;
}
function layout() {
  const root=mask.value, card=lessonCard.value;
  if (!anchor || !root || !card || mode.value!=='lesson') return;
  if(!anchor.isConnected || !anchor.getClientRects().length){
    detach();
    targetRect.value=null;
    until=performance.now()+2300;
    measureTarget();
    return;
  }
  const w=root.clientWidth, h=root.clientHeight;
  const box=spotlightBox(anchor.getBoundingClientRect(), w, h, root.getBoundingClientRect().width/w);
  if(!box && performance.now()<until){
    clearTimeout(measureTimer);
    measureTimer=setTimeout(layout,130);
    return;
  }
  targetRect.value=box;
  targetMissing.value=!box;
  // Do not slide the controls away from a pointer while a slow page finishes
  // mounting or its model counts change. Always move if they cover the target.
  const cur=cardStyle.value, x=parseFloat(cur.left),y=parseFloat(cur.top);
  const cw=card.offsetWidth,ch=Math.ceil(card.getBoundingClientRect().height/(root.getBoundingClientRect().width/w));
  if(box && x>=0 && y>=0 && x+cw<=w && y+ch<=h &&
    (x+cw+8<=box.left || y+ch+8<=box.top || x>=box.left+box.width+8 || y>=box.top+box.height+8))return;
  cardStyle.value=placeGuide(box,{width:w,height:h},{width:cw,height:ch});
}
function queueLayout() {
  cancelAnimationFrame(raf);
  raf=requestAnimationFrame(layout);
}
function measureTarget() {
  if (mode.value!=='lesson') return;
  const visible=selector=>[...document.querySelectorAll(selector)].find(node=>
    node.getClientRects().length && node.offsetWidth>=2 && node.offsetHeight>=2 &&
    !node.closest('[inert]') && getComputedStyle(node).visibility!=='hidden');
  const item=step.value;
  const primary=visible(item.selector);
  if (!primary && performance.now()<until) {
    measureTimer=setTimeout(measureTarget,130);
    return;
  }
  anchor=primary || (item.fallback && visible(item.fallback));
  if (!anchor) { targetRect.value=null;targetMissing.value=true;return; }
  anchor.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  layout();
  if (typeof ResizeObserver==='function' && lessonCard.value) {
    observer ||= new ResizeObserver(queueLayout);
    observer.observe(anchor);
    observer.observe(lessonCard.value);
  }
  // Re-measure after the page transition. Scroll and resize use live bounds.
  measureTimer=setTimeout(layout,350);
}
const activeStep=computed(()=>mode.value==='lesson'?step.value:null);
watch(()=>activeStep.value?.preview, (preview,_,cleanup)=>{
  if(!preview)return;
  const before={mode:library.prefs.mode,tab:library.prefs.tab,sidebar:state.sidebarOpen};
  const audio=preview==='audio'||preview==='link';
  // A preview is temporary. Do not start playback, import files or alter queues.
  library.prefs.mode=audio?'audio':'midi';
  if(audio)library.prefs.tab=preview==='link'?'link':'library';
  if(preview==='sidebar')state.sidebarOpen=true;
  cleanup(()=>{
    if(stay)return;
    library.prefs.mode=before.mode;library.prefs.tab=before.tab;
    if (preview==='sidebar')state.sidebarOpen=before.sidebar;
  });
});
watch(activeStep, s=>{
  detach();
  targetRect.value=null;
  targetMissing.value=false;
  cardStyle.value={};
  if(!s)return;
  cursor.value={chapter:chapterIdx.value,step:stepIdx.value};
  try {localStorage.setItem(TOUR_CURSOR,JSON.stringify({chapter:chapter.value.id,step:s.id}));} catch {}
  if(s.route && location.hash!==s.route)location.hash=s.route;
  nextTick(()=>{
    if(activeStep.value!==s || !lessonCard.value)return;
    lessonCard.value.scrollTop=0;
    until=performance.now()+2300;
    measureTarget();
  });
});
function tryStep() {
  stay=true;
  if (activeStep.value?.preview)library.savePrefs();
  const el=anchor;
  close();
  nextTick(()=>{ if(el?.isConnected) el.focus?.({preventScroll:true}); });
}
function goStep(n) {
  stepIdx.value = Math.max(0, Math.min(chapter.value.steps.length - 1, n));
}
function openChapter(i, at=0) {
  query.value='';
  chapterIdx.value = i; stepIdx.value = at; mode.value = 'lesson';
}
function saveProgress() { try { localStorage.setItem(TOUR_PROGRESS, JSON.stringify(doneChapters.value)); } catch (e) {} }
function finishChapter() {
  const id = chapter.value.id;
  cursor.value=null;
  try {localStorage.removeItem(TOUR_CURSOR);} catch {}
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
function startNext() {
  if (cursor.value) return openChapter(cursor.value.chapter,cursor.value.step);
  const i = CHAPTERS.value.findIndex((c) => !doneChapters.value.includes(c.id)); openChapter(i >= 0 ? i : 0); }
function onKey(e) {
  if (e.isComposing || document.querySelector('[data-window-close][open]'))return;
  if(mode.value==='catalog' && e.key==='Escape' && query.value){
    e.preventDefault();e.stopImmediatePropagation();query.value='';search.value?.focus();return;
  }
  if(mode.value==='catalog' && (e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='f'){
    e.preventDefault();e.stopPropagation();search.value?.focus();search.value?.select();return;
  }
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
onMounted(() => { window.addEventListener('keydown', onKey, true); window.addEventListener('resize', queueLayout); window.addEventListener('scroll',queueLayout,true); });
onBeforeUnmount(() => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('resize',queueLayout);window.removeEventListener('scroll',queueLayout,true);detach(); });
</script>

<template>
  <Teleport to="body">
    <div ref="mask" class="guide-mask" :class="{ 'no-target': mode !== 'lesson' || !targetRect }" @click.self="close">
      <div v-if="mode === 'lesson' && targetRect" class="guide-ring" :style="{ left: targetRect.left + 'px', top: targetRect.top + 'px', width: targetRect.width + 'px', height: targetRect.height + 'px' }"></div>

      <LearningCenter v-if="mode === 'academy'" :resume-id="resumeId" @tour="resumeId = undefined; mode = 'catalog'" @close="close" />
      <section v-else-if="mode === 'catalog'" v-focus-trap class="guide-card guide-catalog" role="dialog" aria-modal="true" aria-labelledby="guide-title" data-guide-directory>
        <div class="guide-top">
          <div><span class="guide-eyebrow">FUFUMIDI GUIDE</span><h2 id="guide-title">{{ t('新手引导') }}</h2></div>
          <button class="icon-btn" :title="t('跳过')" :aria-label="t('跳过')" @click="close"><Icon name="close" :size="16" /></button>
        </div>
        <div class="guide-search">
          <Icon name="search" :size="16"/>
          <input type="text" ref="search" v-model="query" :aria-label="t('搜索引导步骤')" :placeholder="t('搜索操作，例如音频联动、关闭窗口')" data-tour-search
            @keydown.enter.prevent="!$event.isComposing && matches.length && openChapter(matches[0].chapter,matches[0].step)">
          <button v-if="query" type="button" class="icon-btn" :aria-label="t('清除')" @click="query='';search?.focus()"><Icon name="close" :size="15"/></button>
          <kbd v-else>Ctrl F</kbd>
        </div>
        <div class="directory-scroll">
        <div v-if="query.trim()" class="guide-matches">
          <div class="guide-overall-txt" role="status">{{matches.length ? t('匹配的步骤')+' · '+matches.length : t('未找到相关步骤，试试更短的关键词。')}}</div>
          <button type="button" v-for="m in matches" :key="m.key" class="guide-ch" :data-tour-result="m.key" @click="openChapter(m.chapter,m.step)">
            <span class="guide-ch-ic"><Icon :name="CHAPTERS[m.chapter].icon" :size="17"/></span>
            <span class="guide-ch-copy"><b>{{m.title}}</b><small>{{m.group}} · {{m.step+1}} / {{CHAPTERS[m.chapter].steps.length}}</small></span>
            <Icon name="forward" :size="14"/>
          </button>
        </div>
        <template v-else>
        <div class="guide-overall-txt">
          <span>{{ t('已完成') }} {{ overallDone }} / {{ CHAPTERS.length }} {{ t('章') }}</span>
          <div class="guide-overall"><i :style="{ width: overallPct + '%' }"></i></div>
          <span>{{ overallPct }}%</span>
        </div>
        <button type="button" class="guide-resume" data-tour-resume v-if="resumeLabel" @click="startNext">
          <Icon name="play" :size="15"/><strong>{{ t('继续学习') }}</strong><span>{{resumeLabel}}</span>
        </button>
        <div class="guide-chapters">
          <button v-for="(c, i) in CHAPTERS" :key="c.id" :data-tour-chapter="c.id" class="guide-ch" :class="{ done: isDone(c.id) }" @click="openChapter(i)">
            <span class="guide-ch-ic"><Icon :name="c.icon" :size="17" /></span>
            <span class="guide-ch-copy"><b>{{ c.title }}</b><small>{{ c.desc }}</small></span>
            <span class="guide-ch-steps">{{ isDone(c.id) ? t('已完成') : c.steps.length + ' ' + t('步') }}</span>
            <Icon :name="isDone(c.id) ? 'check' : 'forward'" :size="13" />
          </button>
        </div>
        </template>
        </div>
        <div class="guide-bottom directory-footer">
          <button class="btn sm" data-tour-workshop @click="mode = 'academy'">{{ t('音乐工坊 · 中文课程') }}</button>
          <button class="btn ghost sm" @click="close">{{ t('稍后再说') }}</button>
          <button class="btn primary sm" data-tour-start @click="startNext">{{ cursor || overallDone ? t('继续学习') : t('开始学习') }} <Icon name="forward" :size="13" /></button>
        </div>
      </section>

      <section v-else-if="mode === 'lesson'" ref="lessonCard" class="guide-card guide-lesson" :style="cardStyle" v-focus-trap
        role="dialog" aria-modal="true" aria-labelledby="guide-step-title" :data-tour-step="chapter.id+'-'+step.id">
        <div class="guide-top">
          <button class="guide-back" @click="mode = 'catalog'; targetRect = null"><Icon name="back" :size="13" /> {{ t('章节') }}</button>
          <button class="icon-btn" :title="t('跳过')" :aria-label="t('跳过')" @click="close"><Icon name="close" :size="16" /></button>
        </div>
        <div class="guide-ch-line">{{ chapter.title }}<span>{{ stepIdx + 1 }} / {{ chapter.steps.length }}</span></div>
        <div class="guide-progress">
          <button v-for="(s,i) in chapter.steps" type="button" :key="s.id" :aria-label="s.title" :title="s.title"
            :aria-current="i===stepIdx?'step':undefined" @click="goStep(i)"><i :class="{on:i===stepIdx,done:i<stepIdx}"></i></button>
        </div>
        <div class="guide-step" :key="stepIdx">
          <span class="guide-ico"><Icon :name="chapter.icon" :size="20" /></span>
          <div aria-live="polite"><h2 id="guide-step-title">{{ step.title }}</h2><p>{{ guideKeys(step.desc) }}</p></div>
        </div>
        <div class="guide-hint" v-if="targetMissing">{{ t('当前布局未显示这个控件。可先返回普通视图，再从目录重试。') }}</div>
        <div class="guide-bottom">
          <button type="button" class="btn sm" data-tour-try @click="tryStep">{{ t('去操作') }}</button>
          <div class="guide-actions">
            <button class="btn ghost sm" @click="prevStep">{{ stepIdx === 0 ? t('章节') : t('上一步') }}</button>
            <button v-if="stepIdx < chapter.steps.length - 1" class="btn primary sm" data-tour-next @click="nextStep">{{ t('下一步') }} <Icon name="forward" :size="13" /></button>
            <button v-else class="btn primary sm" data-tour-finish @click="finishChapter">{{ t('完成本章') }} <Icon name="check" :size="13" /></button>
          </div>
        </div>
        <div class="guide-foot">{{ guideKeys(t('← → 切换步骤 · Esc 暂停 · F1 返回引导')) }}</div>
      </section>

      <section v-else class="guide-card guide-catalog" role="dialog" v-focus-trap aria-modal="true" :aria-label="t('全部章节已完成')">
        <div class="guide-done-ico"><Icon name="check" :size="28" /></div>
        <h2>{{ t('全部章节已完成') }}</h2>
        <p class="guide-lead">{{ guideKeys(t('按 F1 可重看任意章节，或进入音乐工坊练习。')) }}</p>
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

.guide-card { background:var(--ui-popover,var(--canvas)); color:var(--ink); border:1px solid var(--ui-edge,var(--hairline)); overscroll-behavior:contain; }
.guide-catalog { width:min(676px,calc(100vw - 32px)); padding:var(--sp-4); }
.guide-search,.guide-resume,.guide-overall-txt { display:flex;align-items:center;gap:var(--sp-2); }
.guide-search { margin:var(--sp-3) 0; border:1px solid var(--ui-edge); background:var(--ui-field); padding:0 var(--sp-3); min-height:40px; border-radius:var(--r-md); color:var(--ui-muted); }
.guide-search:focus-within { border-color:var(--accent); }
.guide-search input { flex:1;min-width:0;background:none;color:var(--ink);border:0;outline:none;font:inherit; }
.guide-search kbd {font:var(--fs-xs) var(--font-num);white-space:nowrap;}
.guide-overall {flex:1;}
.guide-overall-txt {color:var(--ui-muted);font-variant-numeric:tabular-nums;}
.guide-chapters { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(264px,100%),1fr)); }
.guide-ch { min-width:0; gap:var(--sp-2);min-height:68px;padding:var(--sp-2);background:var(--ui-inset); }
.guide-ch-copy small,.guide-ch-copy b {white-space:normal;line-height:1.45;overflow-wrap:anywhere;}
.guide-ch-copy small,.guide-ch-steps {color:var(--ui-muted);}
.guide-matches {display:grid;gap:var(--sp-1);}
.guide-catalog[data-guide-directory] {display:flex;flex-direction:column;max-height:min(92vh,calc(100vh - var(--sp-5)));overflow:hidden;}
.guide-catalog[data-guide-directory] > :not(.directory-scroll) {flex:none;}
.directory-scroll {min-height:0;overflow:auto;overscroll-behavior:contain;scroll-padding-block:var(--sp-2);padding:var(--sp-1);}
@media (max-height:435px), (max-width:500px) {
  /* Even at a large text scale, all controls remain part of one scroll flow. */
  .guide-catalog[data-guide-directory] {display:block;overflow:auto;}
  .directory-scroll {overflow:visible;}
}
.guide-matches .guide-ch {min-height:54px;}
.guide-resume {padding:var(--sp-2);width:100%;text-align:start;color:var(--ui-link);background:color-mix(in srgb,var(--accent) 9%,var(--ui-inset));border:1px solid var(--ui-edge);border-radius:var(--r-md);cursor:pointer;margin-bottom:var(--sp-2);}
.guide-resume span {color:var(--ink);overflow-wrap:anywhere;}
.guide-bottom,.guide-actions {flex-wrap:wrap;gap:var(--sp-2);}
.directory-footer {padding:var(--sp-3) 0 0;background:var(--ui-popover,var(--canvas));margin-top:var(--sp-3);border-top:1px solid var(--hairline);}
.directory-footer button:first-child {margin-inline-end:auto;}
.guide-lesson {width:min(422px,calc(100vw - 32px)); padding:var(--sp-4);transition:none;animation:none;}
.guide-lesson .guide-progress { display:flex;height:auto;gap:3px;align-items:center;margin:0 0 var(--sp-2); }
.guide-progress button {padding:0;flex:1;min-width:0;display:flex;align-items:center;height:26px;background:none;border:none;cursor:pointer;}
.guide-progress button i {display:block;height:4px;}
.guide-progress button:hover i {background:var(--accent);}
.guide-step>div {min-width:0;overflow-wrap:anywhere;}
.guide-step h2 {margin-bottom:var(--sp-2);}
.guide-step p {line-height:1.7;}
.guide-foot {text-align:center;}
.guide-back,.guide-card button {cursor:pointer;}
.guide-card :focus-visible {outline:2px solid var(--accent);outline-offset:2px;}
.guide-card input:focus-visible {outline:none;}
</style>
