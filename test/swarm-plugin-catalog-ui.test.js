'use strict';
// L38 真实 Electron 隔离 GUI：在线成功目录落盘；关闭服务并重启同一数据根后仍显示缓存目录与离线提示。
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
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try { const v = await app.eval(expr); if (v) return v; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error('waitValue timeout: ' + expr + (last ? ' (' + last.message + ')' : ''));
}
test('plugin center GUI cold-start offline shows last successful cached catalog', async (t) => {
  const { launchApp } = await import(libUrl);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-plugin-cat-ui-'));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} });
  const userDataDir = path.join(root, 'userData');
  const dataRoot = path.join(root, 'dataRoot');
  fs.mkdirSync(path.join(userDataDir, 'fufumidi', 'plugins'), { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  const entry = { slug: 'cached-offline', name: 'Cached Offline Fixture', version: '1.0.0', summary: 'cached summary 离线缓存', manifest: { id: 'cached-offline', name: 'Cached Offline Fixture', version: '1.0.0', apiVersion: 1, permissions: ['commands'] } };
  let catalogRequests = 0;
  const server = http.createServer((req, res) => {
    catalogRequests += 1;
    if ((req.url || '').includes('/api/store/manifest/stable')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ channel: 'stable', plugins: [entry] }));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  fs.writeFileSync(path.join(userDataDir, 'fufumidi', 'settings.json'), JSON.stringify({
    plugins_enabled: [], plugins: {}, guide_done: true, plugin_platform_url: base,
  }, null, 2));
  const env = { FUFUMIDI_E2E_DATA_ROOT: dataRoot };
  let app1;
  try {
    app1 = await launchApp({ userDataDir, env, args: ['--lang=zh-CN'] });
    await app1.waitFor('!!window.__fufumidiE2E', { timeout: 60000, message: '应用挂载完成' });
    await app1.navigate('#/plugins');
    await app1.waitFor("document.querySelector('.pc-card')?.innerText.includes('Cached Offline Fixture')", { timeout: 40000 });
    assert.ok(catalogRequests >= 1);
    assert.equal(await app1.eval("!!document.querySelector('.pc-note[role=status]')"), false, '在线成功时不应显示离线提示');
  } finally { if (app1) await app1.close(); }
  await new Promise((resolve) => server.close(resolve));
  let app2;
  try {
    app2 = await launchApp({ userDataDir, env, args: ['--lang=zh-CN'] });
    await app2.waitFor('!!window.__fufumidiE2E', { timeout: 60000, message: '第二次启动应用挂载完成' });
    await app2.navigate('#/plugins');
    await waitValue(app2, "document.querySelector('.pc-card')?.innerText.includes('Cached Offline Fixture')", 40000);
    const note = await waitValue(app2, "document.querySelector('.pc-note[role=status]')?.innerText || false", 10000);
    assert.match(note, /已离线，显示上次成功刷新的目录/);
    assert.equal(await app2.eval("document.querySelectorAll('.pc-card').length"), 1);
    assert.equal(await app2.eval("!!document.querySelector('.pc-alert')"), false);
    // 离线状态下再次刷新：仍保留上次成功目录与提示。
    await app2.click('.pc-actions button.btn.sm');
    await sleep(600);
    const noteAfter = await waitValue(app2, "document.querySelector('.pc-note[role=status]')?.innerText || false", 10000);
    assert.match(noteAfter, /已离线，显示上次成功刷新的目录/);
    assert.equal(await app2.eval("document.querySelector('.pc-card')?.innerText.includes('Cached Offline Fixture')"), true);
    assert.deepEqual(app2.exceptions, []);
  } finally { if (app2) await app2.close(); }
});