// E2E：存储治理页的分类占用、总计、重要数据保护标识和刷新。

export default async function (app) {
  await app.waitFor('!!(window.__fufumidiE2E)', { timeout: 20000, message: 'E2E 测试钩子已注册' });
  // 路由初始化可能与首次导航竞争（首屏 overlay/恢复流程也会写 hash）：导航后确认，被覆盖就再导航一次
  let hashOk = false;
  for (let i = 0; i < 12 && !hashOk; i++) {
    await app.navigate('#/resources?tab=storage');
    await new Promise((r) => setTimeout(r, 250));
    hashOk = !!(await app.eval('location.hash.indexOf("storage") >= 0'));
  }
  app.assert(hashOk, '导航到资源中心存储页签');
  await app.waitFor('!!document.querySelector("[data-guide=storage-panel]")', { timeout: 30000, message: '存储面板出现' });
  await app.waitFor('document.body.innerText.indexOf("存储治理") >= 0', { timeout: 15000 });
  // 面板首帧先出现、分类行异步加载；短过渡下必须等数据行就绪再断言。
  await app.waitFor('document.querySelectorAll("[data-area]").length >= 8', { timeout: 30000, message: '分类行加载' });
  const info = JSON.parse(await app.eval('JSON.stringify({ rows: document.querySelectorAll(".st-row").length, areas: document.querySelectorAll("[data-area]").length, text: document.querySelector("[data-guide=storage-panel]").innerText })'));
  app.assert(info.areas >= 8, '分类行数 >= 8，实际 ' + info.areas);
  app.assert(info.text.indexOf('总计') >= 0, '有总计');
  app.assert(info.text.indexOf('曲库') >= 0, '曲库类别出现');
  app.assert(await app.eval('document.querySelector("[data-area=midi] .st-kind.k-protected")?.innerText.trim()==="重要数据"'), '曲库标为重要数据');
  app.assert(await app.eval('document.querySelector(".st-note")?.innerText.includes("保留模型、声库、草稿和曲库")'), '快速清理保留曲库');
  const before = info.text;
  await app.eval("(() => { const b = [...document.querySelectorAll('[data-guide=storage-panel] button')].find((x) => x.innerText.trim() === '刷新'); if (b) b.click(); return !!b; })()");
  await new Promise((r) => setTimeout(r, 500));
  const after = await app.eval('document.querySelector("[data-guide=storage-panel]").innerText');
  app.assert(after.length > 50, '刷新后仍有内容');
  await app.screenshot('storage-governance');
  app.assert(true, '存储治理页通过：' + info.areas + ' 个分类，刷新前后 ' + before.length + '/' + after.length + ' 字符');
}