// Vue Router：视图哈希路由（Electron file:// 下使用 hash 历史）
import { createRouter, createWebHashHistory, RouteRecordRaw } from 'vue-router';
import { tabParent, opensLyrics, opensArrangement } from './core/workspace_tabs.js';
import { singerSection } from './core/nav_history.js';

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/home' },
  { path: '/home', name: 'home', component: () => import('./views/ViewHome.vue') },
  { path: '/play', name: 'play', component: () => import('./views/ViewPlay.vue') },
  { path: '/lyrics', name: 'lyrics', redirect: to => ({ path: '/views', query: { ...to.query, tab: 'edit', panel: 'lyrics' }, hash: to.hash }) },
  { path: '/edit', name: 'edit', redirect: to => ({ path: '/views', query: { ...to.query,
      tab: 'edit', panel: opensLyrics('edit', to.query.tab) ? 'lyrics' : opensArrangement('edit', to.query.tab) ? 'arrange' : to.query.panel
  }, hash: to.hash }) },
  { path: '/viz', name: 'viz', component: () => import('./views/ViewViz.vue') },
  { path: '/analyze', name: 'analyze', component: () => import('./views/ViewAnalyze.vue') },
  { path: '/score', name: 'score', component: () => import('./views/ViewScore.vue') },
  { path: '/transcribe', name: 'transcribe', component: () => import('./views/ViewTranscribe.vue') },
  { path: '/convert', name: 'convert', component: () => import('./views/ViewConvert.vue') },
  { path: '/music', name: 'music', component: () => import('./views/ViewMusic.vue') },
  { path: '/rhythm', name: 'rhythm', component: () => import('./views/ViewRhythm.vue') },
  { path: '/views', name: 'views', component: () => import('./views/ViewViews.vue') },
  // Old arrangement links share the editor, including the song and clip context.
  { path: '/arrange', redirect: to => ({ path: '/views', query: { ...to.query, tab: 'edit', panel: 'arrange' }, hash: to.hash }) },
  { path: '/transcode', name: 'transcode', component: () => import('./views/ViewTranscode.vue') },
  // P1-7 关于与许可（从设置-关于进入，也可直接开 #/about）
  { path: '/about', name: 'about', component: () => import('./views/ViewAbout.vue') },
  { path: '/resources', name: 'resources', component: () => import('./views/ViewResources.vue') },
  { path: '/models', redirect: { path: '/resources', query: { tab: 'model' } } },
  { path: '/soundfonts', redirect: { path: '/resources', query: { tab: 'soundfonts' } } },
  // 工作台是唯一的歌声页面宿主。旧书签保留内层页签和其他查询参数。
  { path: '/singer', name: 'singer', redirect: to => ({
    path: '/views', query: { ...to.query, tab: 'singer', singTab: singerSection(to.query.singTab || to.query.tab) },
  }) },
  { path: '/dialogue', name: 'dialogue', redirect: to => ({ path: '/views', query: { ...to.query, tab: 'dialogue' } }) },
  { path: '/cover', name: 'cover', redirect: to => ({ path: '/views', query: { ...to.query, tab: 'cover' } }) },
  // 插件中心：应用内浏览/安装官方平台上的插件（不唤起浏览器）
  { path: '/plugins', name: 'plugins', component: () => import('./views/PluginCenter.vue') },
  // 声库原为独立页，已并入「调教」；旧地址保留为重定向，老书签 / 外部链接继续可用。
  { path: '/banks', redirect: { path: '/singer', query: { tab: 'banks' } } },
  // 旧声库入口统一进入 DiffSinger。
  { path: '/utau', redirect: { path: '/singer', query: { tab: 'banks' } } },
  { path: '/diffsinger', redirect: { path: '/singer', query: { tab: 'diffsinger' } } },
  { path: '/:pathMatch(.*)*', redirect: '/home' },
];

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
});

// 已迁移的页签仍保留曲目、声库分区等查询参数。
router.beforeEach((to) => {
  const raw = to.path.slice(1);
  const tab = String(to.query.tab || '');
  if (tab === 'singer' && (raw === 'views' || raw === 'transcode') && to.query.singTab !== undefined && !singerSection(to.query.singTab)) {
    return { path: '/views', query: { ...to.query, singTab: undefined }, hash: to.hash };
  }
  if (opensLyrics(raw, tab)) return { path: '/views', query: { ...to.query, tab: 'edit', panel: 'lyrics' }, hash: to.hash };
  if (opensArrangement(raw, tab)) return { path: '/views', query: { ...to.query, tab:'edit', panel:'arrange' }, hash: to.hash };
  const parent = tabParent(raw, tab);
  const path = '/' + parent;
  if (path !== to.path) return { path, query: { ...to.query }, hash: to.hash };
  return true;
});

/* ---------------- 空闲预取重视图（2026-10-17 性能）----------------
   路由是懒加载的，**首次点击**才下载并解析分包。安装版实测：
     「调教」首次进入 2586ms、同一会话再进 4ms —— 成本全在这一次（CDP 采样显示主线程 93% 空闲，
     说明不是算得慢，而是在等分包加载与首次构建）。
   首屏可交互之后、浏览器空闲时把它们预热掉，用户点过去就是即时的。
   只预取"重且常用"的 5 个：全部预取会把首屏的解析/磁盘抢走，反而拖慢启动。 */
const PREFETCH_VIEWS = [
  () => import('./views/ViewSing.vue'),        // 208 KB
  () => import('./views/ViewEdit.vue'),        // 190 KB
  () => import('./views/ViewViz.vue'),         // WebGL 初始化也在这条路径上
  () => import('./views/ViewTranscribe.vue'),  // 155 KB
  () => import('./views/ViewMusic.vue'),
];
export function prefetchHeavyViews(): void {
  const run = () => {
    for (const load of PREFETCH_VIEWS) {
      // 失败无所谓：真点击时路由自己还会再加载一次
      try { void load(); } catch (e) { /* 忽略 */ }
    }
  };
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (typeof ric === 'function') ric(run, { timeout: 3000 });
  else setTimeout(run, 1500);
}

export function viewFromPath(path: string): string {
  const seg = path.replace(/^\/+/, '').split('/')[0] || 'home';
  return seg;
}

export default router;
