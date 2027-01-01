// 动效覆盖契约：审计补上的「每个操作都有动画」关键面（静态约束，跑得快，不启 Electron）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('页签 / 分段控件都接入 v-slide-tabs 滑动指示器', () => {
  const ap = read('../src/components/AppearancePanel.vue');
  assert.match(ap, /<nav class="ap-tabs"[^>]*v-slide-tabs/);
  assert.equal((ap.match(/class="ap-seg" v-slide-tabs/g) || []).length, 6, '外观抽屉六个分段');
  assert.match(ap, /class="ap-modes"[^>]*v-slide-tabs/);
  assert.match(ap, /class="ap-modes ap-viz-modes"[^>]*v-slide-tabs/);

  assert.match(read('../src/views/ViewEdit.vue'), /class="insp-tabs"[^>]*v-slide-tabs/);
  assert.match(read('../src/views/ViewEdit.vue'), /class="et-group ed-view-switch"[^>]*v-slide-tabs/);
  assert.match(read('../src/views/ViewSing.vue'), /class="sing-nav"[^>]*v-slide-tabs/);
  assert.match(read('../src/views/ViewScoreConvert.vue'), /class="sc-ov-tabs"[^>]*v-slide-tabs/);
  for (const f of ['RhythmCommunity.vue', 'RhythmExport.vue', 'RhythmHistory.vue', 'RhythmLibrary.vue']) {
    assert.match(read('../src/components/rhythm/' + f), /class="rh-seg[^"]*"[^>]*v-slide-tabs/, f);
  }
});

test('motion.css：补齐的面板 / 浮层 / 音游动画规则都在', () => {
  const css = read('../src/styles/motion.css');
  // 分区内容（v-show 重新显示也会重播）
  assert.match(css, /\.ap-sec,\s*\.profiles,\s*\.settings-body > \*[^{}]*\{[^}]*fu-section-in/);
  // Rhythm uses one panel animation, never an additional reveal on each child.
  assert.doesNotMatch(css, /\.rh-body > \*[^{}]*\{[^}]*fu-reveal-up/);
  assert.match(read('../src/views/ViewRhythm.vue'), /!reduceViewMotion\(document\)[\s\S]*?panel\.value\.animate/);
  // 抽屉退场向右滑、弹窗卡片收进 ov 名单
  assert.match(css, /\.ov-leave-to \.ap-drawer\s*\{\s*transform: translate3d\(28px, 0, 0\)/);
  for (const cls of ['.plugin-host-card', '.pc-dlg', '.event-box', '.cl-card', '.lang-welcome-card', '.ime']) {
    assert.ok(css.includes(cls), cls + ' 应在 ov 卡片名单里');
  }
  // 原生 dialog 进出场 + 音游舞台
  assert.match(css, /\.rh-dialog\[open\]\s*\{[^}]*fu-pop-in/);
  assert.match(css, /\.rh-dialog\.is-closing\s*\{[^}]*fu-pop-out/);
  assert.match(css, /\.rh-fade-enter-active/);
  // 原生 checkbox 勾选回弹
  assert.match(css, /input\[type="checkbox"\]:checked[^}]*fu-check-pop/);
});

test('大卡片点击不做整块缩小（卡片是「面」不是按钮）', () => {
  const css = read('../src/styles/motion.css');
  assert.match(css, /:is\(\.card, \[class\*="-card"\], \.tr-mode, \.sf-tile, \.plg-item\):active\s*\{\s*scale:\s*1 !important;/);
  // 组件里旧的手写卡片 :active 缩放也不能漏网
  const sc = read('../src/views/ViewScoreConvert.vue');
  assert.ok(!/\.sc-model:active\s*\{\s*transform:\s*scale/.test(sc), 'sc-model 卡片不再按压缩放');
  assert.ok(!/\.sc-preset:active\s*\{\s*transform:\s*scale/.test(sc), 'sc-preset 卡片不再按压缩放');
  assert.ok(!/\.wp-card:active\s*\{\s*transform:\s*scale/.test(read('../src/components/WallpaperGallery.vue')), 'wp-card 不再按压缩放');
  const styles = read('../src/styles.css');
  assert.ok(!/\.tr-mode:active[^{]*\{[^}]*transform:\s*scale\(0\.97\)/.test(styles), '转录引擎卡不再 transform 缩放');
  assert.match(styles, /\.tr-pill:active\s*\{\s*transform:\s*scale\(0\.97\);\s*\}/, '小胶囊按钮仍保留按压反馈');
});

test('浮层 / 菜单 / 列表增删都有进出场包裹', () => {
  const pcl = read('../src/views/PluginCenter.vue');
  assert.equal((pcl.match(/<Transition name="ov">/g) || []).length, 5, '四个 pc-mask 弹窗 + PluginHost');
  assert.match(read('../src/views/ViewEdit.vue'), /<Transition name="ov">\s*<MidiEvents750/);
  assert.match(read('../src/components/SongTabs.vue'), /<Transition name="mnu">\s*<div v-if="tabMenu"/);
  assert.match(read('../src/components/SongTabs.vue'), /<Transition name="mnu">\s*<div v-if="pane"/);
  assert.match(read('../src/components/SideBar.vue'), /<Transition name="mnu">\s*<div v-if="filterOpen" class="lib-filter-pop"/);
  assert.match(read('../src/views/ViewSing.vue'), /<Transition name="mnu">\s*<div v-if="trackMenu"/);
  assert.match(read('../src/views/ViewSing.vue'), /<Transition name="mnu">\s*<div class="clip-ctx"/);
  assert.match(read('../src/views/ViewArrange.vue'), /<Transition name="mnu">\s*<div class="arr-ctx"/);
  assert.match(read('../src/components/TaskCenter.vue'), /<TransitionGroup v-else name="fade" tag="div" class="tc-list">/);
  assert.match(read('../src/views/ViewTranscribe.vue'), /<TransitionGroup v-if="queue\.length" name="fade" tag="div" class="tr-batch-list">/);
  const dlg = read('../src/components/rhythm/RhythmDialog.vue');
  assert.match(dlg, /is-closing/);
  assert.match(dlg, /setTimeout\(\(\) => emit\('close'\), 190\)/);
});

test('任务中心抽屉：遮罩 tc-fade + 面板 tc-drawer，旧 keyframes 不再叠加', () => {
  const tc = read('../src/components/TaskCenter.vue');
  // 遮罩 / 面板各自包在具名 Transition 里，同由 open 驱动；点遮罩关闭
  assert.match(tc, /<Transition name="tc-fade">\s*<div v-if="open" class="tc-scrim"[^>]*@click="open = false"[^>]*><\/div>\s*<\/Transition>/);
  assert.match(tc, /<Transition name="tc-drawer">\s*<aside v-if="open" id="task-drawer" class="tc-panel"/);
  // 不再用通用 fade 包面板（会和专用过渡抢 transform / opacity / filter）
  assert.doesNotMatch(tc, /<Transition name="fade">\s*<aside/);
  // 覆盖式抽屉：脱离网格列，面板压在遮罩之上
  const panel = tc.match(/\.tc-panel \{([^}]*)\}/);
  const scrim = tc.match(/\.tc-scrim \{([^}]*)\}/);
  assert.ok(panel && scrim, '应有 .tc-panel / .tc-scrim 样式块');
  assert.match(panel[1], /position:\s*absolute/);
  assert.match(scrim[1], /position:\s*absolute/);
  const pz = panel[1].match(/z-index:\s*(\d+)/);
  const sz = scrim[1].match(/z-index:\s*(\d+)/);
  assert.ok(pz && sz && Number(pz[1]) > Number(sz[1]), '面板必须在遮罩之上');

  const css = read('../src/styles/motion.css');
  // 入场：transform 460ms 轻微过冲曲线，opacity / filter 更短
  assert.match(css, /\.tc-drawer-enter-active\s*\{[^}]*transition:\s*transform\s+460ms\s+cubic-bezier\(\.22,\s*1\.16,\s*\.36,\s*1\)/);
  assert.match(css, /\.tc-drawer-enter-active\s*\{[^}]*opacity\s+280ms/);
  assert.match(css, /\.tc-drawer-enter-active\s*\{[^}]*filter\s+320ms/);
  // 退场更快：transform 280ms / opacity 200ms
  assert.match(css, /\.tc-drawer-leave-active\s*\{[^}]*transition:\s*transform\s+280ms/);
  assert.match(css, /\.tc-drawer-leave-active\s*\{[^}]*opacity\s+200ms/);
  assert.match(css, /\.tc-drawer-enter-from\s*\{[^}]*translate3d\(38px,\s*0,\s*0\)\s*scale\(0\.985\)/);
  assert.match(css, /\.tc-drawer-leave-to\s*\{[^}]*translate3d\(26px,\s*0,\s*0\)\s*scale\(0\.992\)/);
  // 遮罩只淡 opacity
  assert.match(css, /\.tc-fade-enter-active\s*\{[^}]*transition:\s*opacity\s+260ms/);
  assert.match(css, /\.tc-fade-leave-active\s*\{[^}]*transition:\s*opacity\s+200ms/);
  assert.match(css, /\.tc-fade-enter-from,\s*\.tc-fade-leave-to\s*\{\s*opacity:\s*0;\s*\}/);
  // 旧 .tc-panel 的 keyframes 入场必须移除：只允许 Vue transition 改 transform
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /\.tc-panel[^{}]*\{[^{}]*animation\s*:/);
});

test('视图切换归零主滚动区 + 外观「减少动态效果」开关真正停掉 CSS 动效', () => {
  const app = read('../src/App.vue');
  // .app-main 才是滚动容器；用 Transition 的 before-enter 在新页插入时瞬时归零（不走 smooth）
  assert.match(app, /<Transition :css="false" @before-enter="resetMainScroll" @enter="showView">/);
  for (const name of ['ViewMusic', 'ViewResources', 'ViewSing']) {
    assert.match(read('../src/views/' + name + '.vue'), /<Transition :css="false" @enter="showView">/);
  }
  assert.match(app, /function resetMainScroll\(\)/);
  assert.match(app, /main\.scrollTo\(\{ top: 0, behavior: 'instant' \}\)/);

  const css = read('../src/styles/motion.css');
  assert.match(css, /html\.reduce-motion \*/);
  assert.match(css, /html\.reduce-motion \*[^{]*\{[^}]*transition-duration:\s*0\.01ms !important/);
  assert.match(css, /html\.reduce-motion \.fu-reveal[^{]*\{[^}]*animation:\s*none !important/);
  assert.match(css, /prefers-reduced-motion: reduce/);
});

test('任务中心空态 / 刷新入口 + 无标签时不显示孤立的「全部标签」箭头', () => {
  const tc = read('../src/components/TaskCenter.vue');
  assert.match(tc, /class="icon-btn tc-refresh"[^>]*@click="tasksStore\.refresh\(\)"/);
  assert.match(tc, /class="tc-empty-ic"/);
  assert.match(tc, /class="tc-empty-hint"/);
  // 没有任务时不再渲染一排孤零零的控制按钮
  assert.match(tc, /<div v-if="cancelable\.length \|\| hidden\.length \|\| finished\.length \|\| tasksStore\.tasks\.length" class="tc-controls">/);
  assert.match(read('../src/components/SongTabs.vue'), /<button v-if="store\.tabs\.length \|\| store\.closed\.length" ref="allBtnEl" class="st-tool st-all"/);
});

test('引导步骤 / 音游舞台切换走 key 重挂载或 Transition', () => {
  assert.match(read('../src/components/GuideOverlay.vue'), /<div class="guide-step" :key="stepIdx">/);
  const view = read('../src/views/ViewRhythm.vue');
  assert.match(view, /<Transition name="rh-fade" mode="out-in" @before-leave="retireOverlay">/);
  assert.match(view, /function retireOverlay\(el\)[\s\S]*?el\.inert=true;[\s\S]*?removeAttribute\('aria-modal'\)/);
  // 外观抽屉支持 Esc 关闭（之前只能点遮罩）
  assert.match(read('../src/components/AppearancePanel.vue'), /if \(\(e\.key === 'Escape' \|\| e\.key === 'Esc'\) && state\.ui\.appearanceOpen\)/);
});

test('可视化方式切换：mode-swap 揭幕动画 + 引擎缓存 / 空闲预热（不每次重算）', () => {
  const viz = read('../src/views/ViewViz.vue');
  assert.match(viz, /'mode-swap': modeAnim/);
  assert.match(viz, /\.viz-page\.mode-swap \.viz-hero > \.vc-body/);
  assert.match(viz, /@keyframes viz-mode-reveal/);
  // 大画布上不要做 filter: blur 揭幕 —— 实测比切换本身还慢（100~300ms/帧）
  const kf = viz.match(/@keyframes viz-mode-reveal \{[\s\S]*?\n\}/);
  assert.ok(kf, 'viz-mode-reveal keyframes 存在');
  assert.doesNotMatch(kf[0], /filter:\s*blur/);
  // Large scores prepare only the selected scene. Hidden workers must stop.
  assert.match(viz, /if \(m !== 'orchestra'\) disposeA\(\)/);
  assert.match(viz, /if \(m !== 'neotrail'\) disposeB\(\)/);
  assert.doesNotMatch(viz, /warmReplicaStages|scheduleWarmStages/);
  assert.match(viz, /liveStage\(song,liveStageOptions\(\),true\)/);
  // 选项 / 视效 / 曲目变化仍必须让缓存失效
  assert.match(viz, /watch\(\[stoneScene, aFocus, aLabels, aVoices, aPulse\], disposeA\)/);
  assert.match(viz, /function disposeA\(\) \{[^]*?vizA\?\.dispose\?\.\(\);[^]*?vizA = vizASong = null;/);
  assert.match(viz, /watch\(\[bTilt, bLinkMode, bSingleArc, bSustain, bBalance\], disposeB\)/);
  assert.match(viz, /function disposeB\(\) \{[^]*?vizB\?\.dispose\?\.\(\);[^]*?vizB = vizBSong = null;/);
  assert.match(viz, /watch\(\(\) => bg\.fx, disposeReplicas, \{deep:true\}\)/);
});

test('侧栏曲目行悬停不撑出横向滚动条（overflow-y:auto 的列表里不能横向 translate）', () => {
  const motion = read('../src/styles/motion.css');
  assert.ok(!/\.song-item:hover[^{]*\{[^}]*translate/.test(motion), 'motion.css 不再给 .song-item:hover 加横向位移');
  assert.ok(!/\.song-item:hover\s*\{\s*transform:\s*translate/.test(read('../src/styles.css')), 'styles.css 不再给 .song-item:hover 加横向位移');
  assert.match(read('../src/components/SideBar.vue'), /\.sidebar-songs \.song-list \{[^}]*overflow-x: hidden/);
});

test('SongTabs：ensureActiveVisible 的 watch 不依赖 overflow（否则自激卡死启动）', () => {
  const tabs = read('../src/components/SongTabs.vue');
  // updateArrows() 会写 overflow.value；回调里又调 ensureActiveVisible → updateArrows。
  // overflow.value 放在 watch 依赖里会 watch→nextTick→改 overflow→watch 无限循环。
  assert.ok(!/watch\(\(\) => \[store\.activeId, store\.tabs\.length, overflow\.value\]/.test(tabs));
  assert.match(tabs, /watch\(\(\) => \[store\.activeId, store\.tabs\.length\], \(\) => \{/);
});

test('资源中心不再有「模型下载设置」卡片', () => {
  const res = read('../src/views/ViewResources.vue');
  assert.ok(!res.includes('vm-download-settings'));
  assert.ok(!res.includes('模型下载设置'));
  assert.ok(!res.includes('HuggingFace Token'));
  assert.ok(!res.includes('importLocalModel'));
  assert.ok(!res.includes('hfTokenVisible'));
  assert.match(res, /!await confirmModelDownload\(app,\s*m,\s*t\)[^;]*return;[\s\S]*bridge\.modelDownload\(m\.id,\s*undefined,\s*!!m\.termsRequired\)/);
});

test('补全缺失动画：ACE 卡片 / 模型中心 / 全局漏网浮层与菜单', () => {
  const css = read('../src/styles/motion.css');
  // 未被 <Transition> 包裹的遮罩 / 原生 dialog / 菜单补上进出场
  for (const cls of ['.st-menu-mask', '.guide-mask', '.arr-ctx-mask', '.tk-menu-mask', '.fc-overlay', '.wp-card-mask', '.vm-scrim']) {
    assert.ok(css.includes(cls), '遮罩名单应含 ' + cls);
  }
  for (const cls of ['.dot-dialog[open]', '.phrase-dialog[open]', '.lv-eject-menu[open]', '.vm-drawer']) {
    assert.ok(css.includes(cls), '弹层卡片名单应含 ' + cls);
  }
  for (const cls of ['.al-menu', '.arr-popover', '.ns-pop', '.score-pop-wrap', '.track-color-pop']) {
    assert.ok(css.includes(cls), '菜单弹出名单应含 ' + cls);
  }
  // 模型中心作曲卡片接入动效体系，并统一到项目 token（不再用不存在的 --text-1 / --ok）
  const acec = read('../src/components/models/AceComposeModels.vue');
  assert.ok(acec.includes('fu-reveal-up') && acec.includes('fu-pop-in') && acec.includes('fu-shimmer'));
  assert.ok(acec.includes('--fu-i'), '三组件卡应错落入场');
  assert.ok(!acec.includes('--text-1') && !acec.includes('--ok,'), '不再用无效颜色变量');
  assert.ok(acec.includes('--t-ok') && acec.includes('--t-err'), '改用语义色 token');
  // 模型中心页签内容 / 卡片入场与详情抽屉
  const vm = read('../src/views/ViewModels.vue');
  assert.ok(vm.includes('class="vm-tab-body"') && vm.includes(':key="curTab"'));
  assert.ok(vm.includes('.vm-tab-body { animation: fu-reveal-up'));
  assert.ok(vm.includes('.vm-grid {') && vm.includes('animation: fu-reveal-up'));
  // 作曲页新增交互（药丸状态、自动时长淡变、操作区 / 错误框入场）
  const vc = read('../src/views/ViewCompose.vue');
  assert.ok(vc.includes('.ace-actions-extra {') && vc.includes('animation: fu-reveal-up'));
  assert.ok(vc.includes('.ace-err-box {') && vc.includes('animation: fu-pop-in'));
  assert.ok(vc.includes('.ace-range, .ace-range-marks { transition: opacity'));
});
