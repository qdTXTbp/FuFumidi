'use strict';
// L44 真实 Electron 隔离 GUI：键盘焦点（详情弹窗 Tab 循环/Esc 还原；插件 UI 弹窗聚焦与 Esc 还原）、
// 长中英日名称不横向溢出、1280×720 与 1920×1080、界面缩放 100–130%（应用上限）、英文/日文界面。
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
delete process.env.ELECTRON_RUN_AS_NODE;
const libUrl = pathToFileURL(path.resolve(__dirname, '..', 'scripts', 'e2e', 'lib.mjs')).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitValue(app, expr, timeoutMs = 15000, interval = 150) {
  const start = Date.now(); let last;
  while (Date.now() - start < timeoutMs) {
    try { const v = await app.eval(expr); if (v) return v; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error('waitValue timeout: ' + expr + (last ? ' (' + last.message + ')' : ''));
}
const ROW_METRICS = `JSON.stringify((() => {
  const de = document.documentElement; const pc = document.querySelector('.pc');
  const rows = [...document.querySelectorAll('.pc-inst')].map((r) => {
    const b = r.getBoundingClientRect(); const info = r.querySelector('.pc-inst-info'); const ib = info ? info.getBoundingClientRect() : null;
    return { left: b.left, right: b.right, width: b.width, height: b.height, sw: r.scrollWidth, cw: r.clientWidth, infoLeft: ib ? ib.left : null, infoRight: ib ? ib.right : null };
  });
  const pb = pc ? pc.getBoundingClientRect() : null;
  return { vw: innerWidth, vh: innerHeight, zoom: window.fuBridge.getZoomFactor(), deSW: de.scrollWidth, deCW: de.clientWidth,
    rows, pc: pb ? { left: pb.left, right: pb.right, sw: pc.scrollWidth, cw: pc.clientWidth } : null };
})())`;
const DIALOG_METRICS = `JSON.stringify((() => {
  const d = document.querySelector('.pc-dlg'); if (!d) return null; const r = d.getBoundingClientRect(); const bad = [];
  for (const el of d.querySelectorAll('*')) { const er = el.getBoundingClientRect(); if (er.width > 0 && (er.right > r.right + 1 || er.left < r.left - 1)) bad.push(String(el.className || el.tagName)); }
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight, sw: d.scrollWidth, cw: d.clientWidth, bad: bad.slice(0, 5) };
})())`;
function assertRowsFit(m, label, minWidth = 150) {
  assert.ok(m.deSW <= m.deCW + 1, label + ': 页面横向溢出 ' + m.deSW + ' > ' + m.deCW);
  assert.ok(m.rows.length >= 1, label + ': 应至少有一行已安装插件');
  for (const row of m.rows) {
    assert.ok(row.left >= -1 && row.right <= m.vw + 1, label + ': 行超出视口 ' + JSON.stringify(row));
    assert.ok(row.width >= minWidth && row.height > 0, label + ': 行宽度/高度异常 ' + JSON.stringify(row));
    assert.ok(row.sw <= row.cw + 1, label + ': 行内容横向溢出 ' + row.sw + ' > ' + row.cw);
    assert.ok(row.infoLeft >= -1 && row.infoRight <= m.vw + 1, label + ': 信息区超出视口');
  }
  if (m.pc) { assert.ok(m.pc.right <= m.vw + 1, label + ': 插件中心容器超出视口'); assert.ok(m.pc.sw <= m.pc.cw + 1, label + ': 插件中心容器横向溢出'); }
}
function assertDialogFits(m, label) {
  assert.ok(m, label + ': 弹窗不存在');
  assert.ok(m.left >= -1 && m.top >= -1 && m.right <= m.vw + 1 && m.bottom <= m.vh + 1, label + ': 弹窗超出视口 ' + JSON.stringify(m));
  assert.ok(m.sw <= m.cw + 1, label + ': 弹窗横向溢出');
  assert.deepEqual(m.bad, [], label + ': 弹窗子元素横向溢出 ' + JSON.stringify(m.bad));
}
test('plugin center GUI: focus trap/restore, long zh/en/ja names, viewport/zoom and language layouts', async (t) => {
  const { launchApp } = await import(libUrl);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-plugin-a11y-'));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} });
  const userDataDir = path.join(root, 'userData');
  const dataRoot = path.join(root, 'dataRoot');
  const pluginsDir = path.join(userDataDir, 'fufumidi', 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  const longName = '超长名称插件 — 用于验证插件中心换行与不溢出的很长名称 Very Long Plugin Name 日本語の長いプラグイン名テスト';
  const longDesc = '中文简介 / English description / 日本語の説明。'.repeat(3);
  const pdir = path.join(pluginsDir, 'longplug');
  fs.mkdirSync(pdir, { recursive: true });
  fs.writeFileSync(path.join(pdir, 'plugin.json'), JSON.stringify({
    id: 'longplug', name: longName, version: '1.0.0', author: '作者 Author 作者名', description: longDesc,
    entry: 'index.js', renderer: 'ui.js', apiVersion: 1, permissions: ['commands', 'settings', 'ui'], commands: ['hello'],
  }));
  fs.writeFileSync(path.join(pdir, 'index.js'), "module.exports = ctx => { ctx.commands.register('hello', () => 'hi'); };");
  fs.writeFileSync(path.join(pdir, 'ui.js'), "(function(){ window.addEventListener('load', function(){ document.getElementById('plugin-panel').textContent = 'Plugin UI OK'; }); })();");
  const server = http.createServer((req, res) => {
    if ((req.url || '').includes('/api/store/manifest/stable')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ channel: 'stable', plugins: [{
        slug: 'long-catalog', name: longName, version: '1.0.0', summary: longDesc,
        manifest: { id: 'long-catalog', name: longName, version: '1.0.0', author: '作者 Author 作者名', description: longDesc, apiVersion: 1, permissions: ['commands'] },
      }] }));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  fs.writeFileSync(path.join(userDataDir, 'fufumidi', 'settings.json'), JSON.stringify({
    plugins_enabled: ['longplug'], plugins: {}, guide_done: true, plugin_platform_url: base,
  }, null, 2));
  const env = { FUFUMIDI_E2E_DATA_ROOT: dataRoot };
  const app = await launchApp({ userDataDir, env, args: ['--lang=zh-CN'] });
  try {
    await waitValue(app, "window.fuBridge && window.fuBridge.plugins ? window.fuBridge.plugins.list().then(l => l.length === 1 && l[0].status === 'ready') : false", 20000);
    await sleep(1000);
    await app.navigate('#/plugins');
    await app.waitFor("document.querySelector('.pc-tabs .pc-tab:nth-child(2)')");
    // --- 商店页长名称（中英日）在 1280×720 下不溢出 ---
    await app.waitFor("document.querySelector('.pc-card')", { timeout: 20000 });
    await sleep(400);
    await app.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await sleep(350);
    const store = JSON.parse(await app.eval(`JSON.stringify((() => {
      const de = document.documentElement; const cards = [...document.querySelectorAll('.pc-grid .pc-card')];
      return { vw: innerWidth, vh: innerHeight, deSW: de.scrollWidth, deCW: de.clientWidth, cards: cards.map((c) => {
        const r = c.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, height: r.height, sw: c.scrollWidth, cw: c.clientWidth, text: c.innerText };
      }) };
    })())`));
    assert.equal(store.vw, 1280); assert.equal(store.vh, 720);
    assert.ok(store.deSW <= store.deCW + 1, '商店页横向溢出');
    assert.equal(store.cards.length, 1);
    const card = store.cards[0];
    assert.ok(card.left >= -1 && card.right <= store.vw + 1 && card.width > 200 && card.height > 60, '商店卡片超出视口 ' + JSON.stringify(card));
    assert.ok(card.sw <= card.cw + 1, '商店卡片横向溢出');
    for (const token of ['超长名称插件', 'Very Long Plugin Name', '日本語の長いプラグイン名テスト', '中文简介', 'English description', '日本語の説明']) {
      assert.ok(card.text.includes(token), '商店卡片应显示多语言文本：' + token);
    }
    // --- 已安装行长名称在 1280×720 不溢出 ---
    await app.click('.pc-tabs .pc-tab:nth-child(2)');
    await app.waitFor("document.querySelector('[data-plugin=longplug]')");
    await sleep(400);
    const rowText = await app.eval("document.querySelector('[data-plugin=longplug]').innerText");
    for (const token of ['超长名称插件', 'Very Long Plugin Name', '日本語の長いプラグイン名テスト']) assert.ok(rowText.includes(token), '已安装行应显示多语言名称：' + token);
    assertRowsFit(JSON.parse(await app.eval(ROW_METRICS)), '1280x720');
    // --- 详情弹窗：初始焦点、Tab 循环、Esc 还原、长文本不溢出 ---
    await app.eval("(() => { const b = document.querySelector('[data-plugin=longplug] .pc-local-details'); b.focus(); b.click(); return true; })()");
    await app.waitFor("!!document.querySelector('.pc-dlg')");
    await sleep(450);
    assert.equal(await app.eval("document.querySelector('.pc-dlg')?.contains(document.activeElement) === true"), true, '详情打开后焦点应进入弹窗');
    await app.key('Shift+Tab'); await sleep(80);
    assert.equal(await app.eval("document.querySelector('.pc-dlg')?.contains(document.activeElement) === true"), true, 'Shift+Tab 从首个控件应循环到弹窗内最后一个控件');
    let trapped = true;
    for (let i = 0; i < 14; i += 1) {
      await app.key('Tab');
      const inside = await app.eval("document.querySelector('.pc-dlg')?.contains(document.activeElement) === true");
      if (!inside) { trapped = false; break; }
    }
    assert.equal(trapped, true, 'Tab 焦点应限制在详情弹窗内');
    assertDialogFits(JSON.parse(await app.eval(DIALOG_METRICS)), '1280x720 详情弹窗');
    await app.key('Escape');
    await app.waitFor("!document.querySelector('.pc-dlg')");
    await sleep(180);
    assert.equal(await app.eval("document.activeElement?.classList?.contains('pc-local-details') === true && document.activeElement.closest('[data-plugin=longplug]') !== null"), true, 'Esc 关闭详情后焦点应回到触发按钮');
    // --- 插件 UI 弹窗：焦点进入/还原、Esc 关闭、视口内 ---
    await app.eval("(() => { const b = document.querySelector('[data-plugin=longplug] .pc-inst-open'); b.focus(); b.click(); return true; })()");
    await app.waitFor("!!document.querySelector('.plugin-host-frame')");
    await sleep(450);
    const host = JSON.parse(await app.eval(`JSON.stringify((() => {
      const c = document.querySelector('.plugin-host-card'); const r = c.getBoundingClientRect(); const a = document.activeElement;
      const head = c.querySelector('.plugin-host-head'); const hb = head.getBoundingClientRect(); const close = c.querySelector('.plugin-host-head .icon-btn').getBoundingClientRect();
      return { inHost: c.contains(a), tag: a.tagName, cls: String(a.className || ''), label: a.getAttribute('aria-label'), left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight, headSW: head.scrollWidth, headCW: head.clientWidth, headRight: hb.right, closeLeft: close.left, closeRight: close.right };
    })())`));
    assert.equal(host.inHost, true, '打开插件 UI 后焦点应进入插件弹窗');
    assert.equal(host.label, '关闭');
    assert.ok(host.left >= -1 && host.top >= -1 && host.right <= host.vw + 1 && host.bottom <= host.vh + 1, '插件 UI 弹窗应位于视口内 ' + JSON.stringify(host));
    assert.ok(host.headSW <= host.headCW + 1, '插件 UI 标题栏横向溢出（长名称） ' + host.headSW + ' > ' + host.headCW);
    assert.ok(host.closeLeft >= host.left && host.closeRight <= host.right + 1 && host.closeRight <= host.headRight + 1, '插件 UI 关闭按钮应留在标题栏内');
    await app.key('Shift+Tab'); await sleep(100);
    assert.equal(await app.eval("document.activeElement?.tagName === 'IFRAME' && document.querySelector('.plugin-host-card')?.contains(document.activeElement)"), true, '插件 UI 弹窗首个控件 Shift+Tab 应循环到弹窗内最后的 iframe');
    await app.eval("(() => { const b = document.querySelector('.plugin-host-head .icon-btn'); if (b) b.focus(); return true; })()"); await sleep(60);
    await app.key('Escape');
    await app.waitFor("!document.querySelector('.plugin-host-card')");
    await sleep(180);
    assert.equal(await app.eval("document.activeElement?.classList?.contains('pc-inst-open') === true"), true, 'Esc 关闭插件 UI 后焦点应回到打开按钮');
    // --- 1280×720 下界面缩放 130%（应用上限 1.3）：布局不溢出、详情弹窗仍可见 ---
    await app.eval("window.fuBridge.setZoomFactor(1.3)"); await sleep(400);
    const zoomed = JSON.parse(await app.eval(ROW_METRICS));
    assert.ok(Math.abs(zoomed.zoom - 1.3) < 0.03, 'zoom factor 应为 1.3，实际 ' + zoomed.zoom);
    assert.ok(zoomed.vw < 1100 && zoomed.vw >= 900, '130% 缩放后 CSS 视口应缩小，实际 ' + zoomed.vw);
    assertRowsFit(zoomed, '1280x720@130%');
    await app.click('[data-plugin=longplug] .pc-local-details');
    await app.waitFor("!!document.querySelector('.pc-dlg')");
    await sleep(450);
    assertDialogFits(JSON.parse(await app.eval(DIALOG_METRICS)), '1280x720@130% 详情弹窗');
    await app.key('Escape'); await app.waitFor("!document.querySelector('.pc-dlg')"); await sleep(150);
    await app.eval("window.fuBridge.setZoomFactor(1)"); await sleep(350);
    // --- 大屏 1920×1080：缩放 100/125/130% 均不溢出；150% 显示缩放等效 1280×720 CSS 视口 ---
    await app.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    await sleep(350);
    for (const factor of [1, 1.25, 1.3]) {
      await app.eval('window.fuBridge.setZoomFactor(' + factor + ')'); await sleep(350);
      const m = JSON.parse(await app.eval(ROW_METRICS));
      assertRowsFit(m, '1920x1080@' + Math.round(factor * 100) + '%');
    }
    await app.eval("window.fuBridge.setZoomFactor(1)"); await sleep(300);
    await app.click('[data-plugin=longplug] .pc-local-details'); await app.waitFor("!!document.querySelector('.pc-dlg')"); await sleep(450);
    assertDialogFits(JSON.parse(await app.eval(DIALOG_METRICS)), '1920x1080 详情弹窗');
    await app.key('Escape'); await app.waitFor("!document.querySelector('.pc-dlg')"); await sleep(150);
    await app.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false });
    await sleep(350);
    const dpr = JSON.parse(await app.eval('JSON.stringify({ dpr: devicePixelRatio, vw: innerWidth, vh: innerHeight })'));
    assert.equal(dpr.vw, 1280); assert.equal(dpr.vh, 720); // Electron 保留系统 DPR（本机 2），只需验证 150% 显示缩放等效的 CSS 视口布局
    assertRowsFit(JSON.parse(await app.eval(ROW_METRICS)), '1920x1080@150%等效 1280x720');
    await app.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    // --- 切换英文 / 日文界面（重载后仍保持同一插件中心布局） ---
    for (const [lang, tabText, btnA, btnB] of [['en', 'Installed', 'Details', 'Open'], ['ja', 'インストール済み', '詳細', '開く']]) {
      await app.eval('window.fuBridge.saveSettings({ lang: ' + JSON.stringify(lang) + ' }).then(() => { location.reload(); return true; })');
      await sleep(1000);
      await app.waitFor("document.querySelector('.pc-tabs .pc-tab:nth-child(2)')?.innerText.includes('" + tabText + "')", { timeout: 20000 });
      await app.click('.pc-tabs .pc-tab:nth-child(2)');
      await app.waitFor("!!document.querySelector('[data-plugin=longplug]')");
      await sleep(350);
      const btns = await app.eval("[...document.querySelectorAll('[data-plugin=longplug] button')].map(b => b.innerText).join(' | ')");
      assert.ok(btns.includes(btnA) && btns.includes(btnB), lang + ' 界面按钮应本地化：' + btns);
      const txt = await app.eval("document.querySelector('[data-plugin=longplug]').innerText");
      assert.ok(txt.includes('Very Long Plugin Name') && txt.includes('日本語の長いプラグイン名テスト'), lang + ' 界面仍应显示多语言插件名称');
      assertRowsFit(JSON.parse(await app.eval(ROW_METRICS)), lang + ' 1280x720');
    }
    assert.deepEqual(app.exceptions, []);
  } finally {
    try { await app.send('Emulation.clearDeviceMetricsOverride'); } catch (_) {}
    await app.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
