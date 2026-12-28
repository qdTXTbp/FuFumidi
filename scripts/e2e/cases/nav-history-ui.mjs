// E2E：P1-14 B3 导航历史（后退/前进）+ 会话恢复（上次视图）。

import { expectArrangement, pressControl } from '../workbench-ui.mjs';

export default async function (app) {
  await app.completeFirstRun();
  await app.waitFor('!!document.querySelector("[data-guide=nav-back]")', { timeout: 20000, message: '后退按钮存在' });
  // 等首屏路由稳定（启动早期直接改 hash 会被初始化中的路由合并掉）
  await app.waitFor('location.hash.indexOf("home") >= 0 && !!document.querySelector(".home-view .home-head")', { timeout: 20000, message: '首屏就绪' });
  app.assert(await app.eval('[...document.querySelectorAll(".home-view button")].filter(b=>b.innerText.trim()==="导入 MIDI").length===1'), '空白首页只有一个导入 MIDI 按钮');
  await app.navigate('#/views');
  await app.waitFor('location.hash.indexOf("views") >= 0 && !!document.querySelector(".group-tabs")', { timeout: 25000, message: '视图页就绪' });
  await new Promise((r) => setTimeout(r, 700));   // 等路由 watcher 落到历史栈（连续两次 hash 变更会被合并成一次）
  await app.navigate('#/resources');
  await app.waitFor('location.hash.indexOf("resources") >= 0 && !!document.querySelector(".rc-tabs")', { timeout: 25000, message: '资源中心就绪' });
  await new Promise((r) => setTimeout(r, 500));   // 等历史栈写入
  await pressControl(app,'[data-guide=nav-back]');
  await app.waitFor('location.hash.indexOf("views") >= 0 && location.hash.indexOf("resources") < 0', { timeout: 15000, message: '后退回到视图' });
  await pressControl(app,'[data-guide=nav-forward]');
  await app.waitFor('location.hash.indexOf("resources") >= 0', { timeout: 15000, message: '前进回到资源中心' });
  // 会话恢复：回到首页 → 写入自定义会话 → 重载（启动时从首页恢复上次视图）
  await app.navigate('#/home');
  await app.waitFor('location.hash.indexOf("home") >= 0', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 900));   // 让首帧会话写入先发生，避免覆盖我们的测试值
  await app.eval("localStorage.setItem('fufumidi.session.v1', JSON.stringify({ hash: '#/views?tab=arrange', songId: '', at: Date.now() })); true");
  await app.send('Page.reload');
  await expectArrangement(app);
  await app.screenshot('nav-history-session');
  app.assert(true, '导航历史与会话恢复通过');
}
