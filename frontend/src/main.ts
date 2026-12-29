import { createApp } from 'vue';
import App from './App.vue';
import { vFocusTrap } from './directives/focusTrap.js';
import { vSlideTabs } from './directives/slideTabs.js';
import { pinia } from './stores/pinia';
import { useAppStore } from './stores/app';
import { useTasksStore } from './stores/tasks';
import { bridge } from './api';
import { installMcpService } from './core/mcp-service.js';
import { router, prefetchHeavyViews } from './router';
import { installTauriBridge } from './bridge/tauri';
// ★ token 层必须在 styles.css **之前**：深色映射用属性选择器覆盖 :root，靠的就是后加载 + 更高优先级
import './styles/tokens.css';
import './styles.css';
// ★ 字体覆盖层必须在 styles.css **之后**：styles.css 自己定义了 --mono 与 body 的 font-family，
//   同优先级下后加载者赢（详见文件头注释里的实测记录）
import './styles/typography.css';
// ★ 控件契约层最后加载：它定义 9 类控件的形状（.fu-ctl/.fu-field/.fu-chip…），
//   视图里只保留语义偏差。详见 docs/DESIGN.md 第 3.5 节。
import './styles/controls.css';
// 品牌层：只做皮肤，不改变布局与业务逻辑
import './styles/brand.css';
// 自定义标题栏（Zilux2 Frost 无边框窗口）：顶栏拖拽区、玻璃窗口按钮胶囊、沉浸态悬停通栏
import './styles/window-chrome.css';
// 全局动效层：关键帧 / 全元素交互反馈 / 页面与浮层过渡 / 滑动胶囊（必须在所有皮肤之后）
import './styles/motion.css';
import './styles/surfaces.css';
// 全局动效：把阻尼弹簧参数写成内联 CSS 变量（必须在样式加载后、挂载前）
import { applyMotionVars } from './core/motion.js';
import { initWindowChrome } from './core/windowChrome.js';

applyMotionVars();
// 自定义标题栏：订阅主进程最大化/全屏状态（写 html[data-maximized]），无边框窗口按钮据此切换图标与圆角
initWindowChrome();

// 画布刻度 / 音名用 Mochi Mono 画（ctx.font 不会像 DOM 那样触发字重就绪后再重绘首帧）：
// 挂载前把两个字重预热好，避免编辑器第一帧画布回退到系统等宽字体。
try {
  if (typeof document !== 'undefined' && document.fonts && document.fonts.load) {
    void document.fonts.load('400 12px "FuFumidi Mochi"');
    void document.fonts.load('700 12px "FuFumidi Mochi"');
  }
} catch (e) { /* 旧内核没有 FontFaceSet.load：忽略，CSS 仍会按需加载 */ }

// 首次启动的默认深色由 theme.js 读取，避免在设置恢复前写入默认值。
// Tauri 环境：注入等价 window.fuBridge（分阶段迁移，未移植 IPC 返回占位）
installTauriBridge();

// Electron 渲染进程桥接（preload 注入 window.fuBridge）；浏览器预览时为空实现
// SideBar 等组件通过 window.fuBridge 直接读取
const app = createApp(App);
app.use(pinia);
app.use(router);
app.directive('focus-trap', vFocusTrap);
app.directive('slide-tabs', vSlideTabs);
if (bridge?.mcp) {
  const disposeMcp = installMcpService(bridge.mcp, () => ({
    app: useAppStore(pinia), tasks: useTasksStore(pinia), router,
  }));
  app.onUnmount(disposeMcp);
}
app.mount('#app');

/* 首屏已经可交互了，剩下的带宽/解析余量拿去预热重视图（见 router.ts 的注释）。
   实测收益：安装版「调教」页首次进入从 2586ms 降到百毫秒级 —— 用户点过去时分包已经在了。 */
prefetchHeavyViews();
