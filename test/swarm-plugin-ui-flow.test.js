'use strict';
// L39/L40/L41/L43 的真实 Electron 隔离 GUI 用例：
// 旧版插件提示/运行命令、打开沙箱 iframe UI、跨插件 invoke 拒绝、重启后启用状态与配置保持。
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
delete process.env.ELECTRON_RUN_AS_NODE;

const libUrl = pathToFileURL(path.resolve(__dirname, '..', 'scripts', 'e2e', 'lib.mjs')).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitValue(app, expr, timeoutMs = 15000, interval = 150) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try { const v = await app.eval(expr); if (v) return v; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error('waitValue timeout: ' + expr + (last ? ' (' + last.message + ')' : ''));
}
function writePlugin(dir, manifest, files) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
}

test('plugin center GUI: legacy hint, run command, iframe isolation and restart persistence', async (t) => {
  const { launchApp } = await import(libUrl);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-plugin-ui-'));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} });
  const userDataDir = path.join(root, 'userData');
  const dataRoot = path.join(root, 'dataRoot');
  const pluginsDir = path.join(userDataDir, 'fufumidi', 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  writePlugin(path.join(pluginsDir, 'legacyplug'), {
    id: 'legacyplug', name: '旧版插件', version: '1.0.0', author: 'Swarm', description: '旧版 API 兼容夹具', entry: 'index.js', commands: ['legacycmd'],
  }, {
    'index.js': [
      'module.exports = ctx => {',
      '  ctx.commands.register("legacycmd", () => { const n = (ctx.settings.get("ran") || 0) + 1; ctx.settings.set("ran", n); return n; });',
      '  ctx.commands.register("count", () => ctx.settings.get("ran") || 0);',
      '};',
    ].join('\n'),
  });
  writePlugin(path.join(pluginsDir, 'swarmui'), {
    id: 'swarmui', name: 'Swarm UI Fixture', version: '1.0.0', author: 'Swarm', description: '沙箱 iframe 夹具', entry: 'index.js', renderer: 'ui.js', apiVersion: 1, permissions: ['commands', 'settings', 'ui'], commands: ['hello', 'save', 'echo'],
  }, {
    'index.js': [
      'module.exports = ctx => {',
      '  ctx.commands.register("hello", (p) => ({ msg: "hello " + ((p && p.name) || "world") }));',
      '  ctx.commands.register("save", (p) => { ctx.settings.set("preset", p); return ctx.settings.get("preset"); });',
      '  ctx.commands.register("echo", () => ctx.settings.get("preset") || null);',
      '  ctx.commands.register("record", (p) => { ctx.settings.set("record", p); return true; });',
      '  ctx.commands.register("results", () => ctx.settings.get("record") || null);',
      '  ctx.commands.register("pulse", () => { ctx.ui.broadcast("progress", { step: 42 }); return true; });',
      '  ctx.commands.register("notice", () => { ctx.ui.notify("worker ready", "ok"); return true; });',
      '  ctx.commands.register("heard", p => ctx.settings.set("heard", p));',
      '  ctx.commands.register("events", () => ctx.settings.get("heard") || []);',
      '};',
    ].join('\n'),
    'ui.js': [
      '(function () {',
      '  var heard = [];',
      '  function receive(ev) { heard.push(ev.detail.step); window.fuBridge.plugins.invoke(null, "heard", heard); toast("panel " + ev.detail.step, "ok"); }',
      '  window.addEventListener("fuplugin:swarmui:progress", receive);',
      '  window.addEventListener("fuplugin:swarmother:progress", receive);',
      '  async function run() {',
      '    var out = { own: null, ownErr: "", ownExplicit: null, explicitErr: "", crossErr: "", crossValue: null };',
      '    try { out.own = await window.fuBridge.plugins.invoke(null, "hello", { name: "iframe" }); } catch (e) { out.ownErr = String((e && e.message) || e); }',
      '    try { out.ownExplicit = await window.fuBridge.plugins.invoke("swarmui", "hello", { name: "explicit" }); } catch (e) { out.explicitErr = String((e && e.message) || e); }',
      '    try { out.crossValue = await window.fuBridge.plugins.invoke("swarmother", "getcount", {}); } catch (e) { out.crossErr = String((e && e.message) || e); }',
      '    try { await window.fuBridge.plugins.invoke("swarmui", "record", out); document.getElementById("plugin-panel").textContent = "ui-done"; } catch (e) { document.getElementById("plugin-panel").textContent = "record-error"; }',
      '  }',
      '  window.addEventListener("load", function () { setTimeout(run, 250); });',
      '})();',
    ].join('\n'),
  });
  writePlugin(path.join(pluginsDir, 'swarmother'), {
    id: 'swarmother', name: 'Swarm Other', version: '1.0.0', entry: 'index.js', apiVersion: 1, permissions: ['commands', 'settings', 'ui'], commands: ['getcount'],
  }, {
    'index.js': [
      'module.exports = ctx => {',
      '  ctx.commands.register("getcount", () => ctx.settings.get("count") || 0);',
      '  ctx.commands.register("pulse", () => { ctx.ui.broadcast("progress", { step: 77 }); return true; });',
      '  ctx.commands.register("secret", () => { ctx.settings.set("count", (ctx.settings.get("count") || 0) + 1); return "secret-called"; });',
      '};',
    ].join('\n'),
  });
  fs.writeFileSync(path.join(userDataDir, 'fufumidi', 'settings.json'), JSON.stringify({
    plugins_enabled: ['legacyplug', 'swarmui', 'swarmother'], plugins: {}, guide_done: true,
    plugin_platform_url: 'http://127.0.0.1:1',
  }, null, 2));
  const env = { FUFUMIDI_E2E_DATA_ROOT: dataRoot };
  let app;
  try {
    app = await launchApp({ userDataDir, env, args: ['--lang=zh-CN'] });
    await waitValue(app, "window.fuBridge && window.fuBridge.plugins ? window.fuBridge.plugins.list().then((l) => l.length === 3 && l.every((p) => p.status === 'ready') ? l : false) : false", 20000);
    await sleep(900);
    await app.navigate('#/plugins');
    await app.waitFor("document.querySelector('.pc-tabs .pc-tab:nth-child(2)')");
    await app.click('.pc-tabs .pc-tab:nth-child(2)');
    await app.waitFor("document.querySelector('[data-plugin=legacyplug]')");
    const listBefore = await app.eval("window.fuBridge.plugins.list().then(l => l.map(p => ({id:p.id,name:p.name,status:p.status,enabled:p.enabled,legacyApi:p.legacyApi,apiVersion:p.apiVersion,userCommands:p.userCommands})))");
    const uiRow = listBefore.find((p) => p.id === 'swarmui');
    assert.equal(uiRow.status, 'ready');
    assert.equal(uiRow.enabled, true);
    const legacyRow = listBefore.find((p) => p.id === 'legacyplug');
    assert.equal(legacyRow.legacyApi, true);
    assert.equal(legacyRow.apiVersion, null);
    assert.deepEqual(legacyRow.userCommands, ['legacycmd']);

    // 目录详情里的旧版提示 + 运行命令 + 焦点管理与 Esc 关闭。
    await app.eval("(() => { const b = document.querySelector('[data-plugin=legacyplug] .pc-local-details'); b.focus(); b.click(); })()");
    await app.waitFor("document.querySelector('.pc-dlg')");
    const legacyDetailText = await app.eval("document.querySelector('.pc-dlg').innerText");
    assert.match(legacyDetailText, /旧版兼容接口/);
    assert.match(legacyDetailText, /旧版插件未声明 API 版本，按兼容模式加载/);
    assert.match(legacyDetailText, /未声明权限，宿主按旧版兼容模式允许调用/);
    const focusInDialog = await app.eval("(document.querySelector('.pc-dlg')?.contains(document.activeElement)) === true");
    assert.equal(focusInDialog, true, '打开详情后焦点应进入弹窗');
    const detailOpenDir = await app.eval("[...document.querySelectorAll('.pc-dlg-foot button')].some((b) => b.innerText.includes('打开插件目录'))");
    assert.equal(detailOpenDir, true, '详情弹窗应提供「打开插件目录」入口');
    await app.eval("(() => { const b = Array.from(document.querySelectorAll('.pc-dlg-foot button')).find(x => x.innerText.includes('运行') && x.innerText.includes('legacycmd')); if (b) b.click(); })()");
    await waitValue(app, "document.querySelector('.toast-wrap') && document.querySelector('.toast-wrap').innerText.includes('运行完成') ? true : false");
    const ran = await waitValue(app, "window.fuBridge.plugins.invoke('legacyplug','count',{}).then(r => r.result === 1 ? r : false)");
    assert.equal(ran.result, 1);
    await app.key('Escape');
    await app.waitFor("!document.querySelector('.pc-dlg')");
    const focusRestored = await app.eval("(() => { const a = document.activeElement; return !!a && a.classList && a.classList.contains('pc-local-details') && a.closest('[data-plugin=legacyplug]'); })()");
    assert.ok(focusRestored, 'Esc 关闭详情后焦点回到触发按钮');

    // 打开 UI：sandbox iframe 内的 fuBridge 只能调用自身命令；跨插件 invoke 被拒绝且未触达对方。
    await app.click('[data-plugin=swarmui] .pc-inst-open');
    await app.waitFor("!!document.querySelector('.plugin-host-frame')");
    const frameAttrs = await app.eval("(() => { const f = document.querySelector('.plugin-host-frame'); const c = document.querySelector('.plugin-host-card'); return { sandbox: f.getAttribute('sandbox') || '', sameOrigin: f.sandbox.contains('allow-same-origin'), topNav: f.sandbox.contains('allow-top-navigation'), srcdocLen: (f.getAttribute('srcdoc') || '').length, role: c && c.getAttribute('role'), ariaModal: c && c.getAttribute('aria-modal') }; })()");
    assert.equal(frameAttrs.sandbox, 'allow-scripts allow-forms');
    assert.equal(frameAttrs.sameOrigin, false);
    assert.equal(frameAttrs.topNav, false);
    assert.ok(frameAttrs.srcdocLen > 200);
    assert.equal(frameAttrs.role, 'dialog');
    assert.equal(frameAttrs.ariaModal, 'true');
    const record = await waitValue(app, "window.fuBridge.plugins.invoke('swarmui','results',{}).then(r => r.result || false)", 15000);
    assert.equal(record.own && record.own.ok, true, JSON.stringify(record));
    assert.equal(record.own.result.msg, 'hello iframe');
    assert.equal(record.ownErr, '');
    assert.equal(record.ownExplicit && record.ownExplicit.result.msg, 'hello explicit');
    assert.equal(record.explicitErr, '');
    assert.match(record.crossErr, /不能调用其他插件的命令/);
    assert.equal(record.crossValue, null);
    const otherCount = await app.eval("window.fuBridge.plugins.invoke('swarmother','getcount',{}).then(r => r.result)");
    assert.equal(otherCount, 0, 'iframe 的跨插件 invoke 被拒绝，不应执行对方命令');
    // 应用宿主本身可以调用另一个插件，证明该插件存在且可用。
    const directOther = await app.eval("window.fuBridge.plugins.invoke('swarmother','getcount',{}).then(r => r.ok)");
    assert.equal(directOther, true);
    const invoke = (id, command) => app.eval("window.fuBridge.plugins.invoke(" + JSON.stringify(id) + "," + JSON.stringify(command) + ",{})");
    assert.equal((await invoke('swarmother', 'pulse')).ok, true);
    assert.equal((await invoke('swarmui', 'pulse')).ok, true);
    await waitValue(app, "document.querySelector('.toast-wrap')?.innerText.includes('[swarmui] panel 42')");
    assert.deepEqual((await invoke('swarmui', 'events')).result, [42], '另一插件的同名消息不得送进当前窗口');
    assert.equal((await invoke('swarmui', 'notice')).ok, true);
    await waitValue(app, "document.querySelector('.toast-wrap')?.innerText.includes('[swarmui] worker ready')");
    await app.click('.plugin-host-head .icon-btn');
    await app.waitFor("!document.querySelector('.plugin-host-frame')");

    const saved = await app.eval("window.fuBridge.plugins.invoke('swarmui','save','persisted-preset')");
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.result, 'persisted-preset');
  } finally { if (app) await app.close(); }

  // 重启同一数据根/userData：启用状态与配置保持。
  let app2;
  try {
    app2 = await launchApp({ userDataDir, env, args: ['--lang=zh-CN'] });
    const afterList = await waitValue(app2, "window.fuBridge && window.fuBridge.plugins ? window.fuBridge.plugins.list().then((l) => l.length === 3 && l.every((p) => p.status === 'ready') ? l : false) : false", 20000);
    const uiAfter = afterList.find((p) => p.id === 'swarmui');
    assert.equal(uiAfter.enabled, true, '重启后启用状态保持');
    assert.equal(uiAfter.status, 'ready');
    const echo = await app2.eval("window.fuBridge.plugins.invoke('swarmui','echo',{}).then(r => r.result)");
    assert.equal(echo, 'persisted-preset', '重启后插件配置保持');
    const legacyCount = await app2.eval("window.fuBridge.plugins.invoke('legacyplug','count',{}).then(r => r.result)");
    assert.equal(legacyCount, 1, '重启后旧版插件设置保持');
    await sleep(900);
    await app2.navigate('#/plugins');
    await app2.waitFor("document.querySelector('.pc-tabs .pc-tab:nth-child(2)')");
    await app2.click('.pc-tabs .pc-tab:nth-child(2)');
    await app2.waitFor("document.querySelector('[data-plugin=swarmui] .pc-badge.on')");
    const rowText = await app2.eval("document.querySelector('[data-plugin=swarmui]').innerText");
    assert.match(rowText, /Swarm UI Fixture/);
    assert.match(rowText, /可用/);
  } finally { if (app2) await app2.close(); }
});
