'use strict';
// swarm-exportbatch: checklist L79/L81 real Electron isolated GUI E2E.
// Uses scripts/e2e/lib.mjs launchApp (fresh dataRoot + Chromium userData per launch).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const EVIDENCE = path.join(ROOT, '_artifacts', 'transfer-700', 'swarm-export-ui');
const HISTORY_KEY = 'fufumidi_export_history_v1';
let lib = null, midi = null;
async function loadModules() {
  if (!lib) lib = await import(pathToFileURL(path.join(ROOT, 'scripts', 'e2e', 'lib.mjs')).href);
  if (!midi) midi = await import(pathToFileURL(path.join(ROOT, 'frontend', 'src', 'core', 'midi.js')).href);
}

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); return p; }
function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function midiBytes(note) {
  return Array.from(midi.encodeMidi([{
    name: 'Piano', ch: 0, program: 0,
    notes: [
      { start: 0, end: 480, midi: note, vel: 100, ch: 0 },
      { start: 480, end: 960, midi: note + 4, vel: 90, ch: 0 },
    ],
    ccs: [], events: [],
  }], { division: 480 }));
}

async function setVal(app, selector, value) {
  const got = await app.eval('(() => { const el = document.querySelector(' + JSON.stringify(selector) + ');'
    + ' if (!el) return "__missing__";'
    + ' const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;'
    + ' Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ' + JSON.stringify(String(value)) + ');'
    + ' el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));'
    + ' return el.value; })()');
  assert.equal(got, String(value), 'setVal ' + selector);
  await lib.sleep(60);
}

async function clickButton(app, scope, text) {
  const ok = await app.eval('(() => { const root = document.querySelector(' + JSON.stringify(scope) + ') || document;'
    + ' const b = [...root.querySelectorAll("button")].find((x) => (x.innerText || "").trim() === ' + JSON.stringify(text) + ');'
    + ' if (!b) return false; b.click(); return true; })()');
  assert.equal(ok, true, 'button not found: ' + text);
  await lib.sleep(80);
}

async function importSongs(app, songs) {
  // Finish the actual first-run screen before importing into a fresh profile.
  await app.waitFor('!!document.querySelector(".lang-welcome-mask .lw-item") || localStorage.getItem("fufumidi_first_run_done")==="1"',
    { timeout: 20000, message: '等待首次启动语言选择' });
  await app.eval('document.querySelector(".lang-welcome-mask .lw-item")?.click()');
  await app.waitFor('!document.querySelector(".lang-welcome-mask") && !!document.querySelector(".app-main > *")');
  await dismissOverlays(app);
  await app.eval('[...document.querySelectorAll(".academy button")].find(b => b.innerText.trim() === "稍后再说")?.click()');
  await app.waitFor('!document.querySelector(".academy")');
  for (const s of songs) {
    const before = await app.eval('window.__fufumidiE2E.songCount()');
    await app.eval('window.__fufumidiE2E.importMidi(' + JSON.stringify(s.name) + ', ' + JSON.stringify(midiBytes(s.note)) + ')');
    await app.waitFor('window.__fufumidiE2E.songCount() >= ' + (before + 1), { timeout: 10000, message: 'import ' + s.name });
  }
}

async function openScoreExport(app) {
  await app.waitFor('!!document.querySelector(".score-menu-button")', { timeout: 15000, message: '乐谱导出菜单出现' });
  await app.eval('(() => { const button = document.querySelector(".score-menu-button"); if (button.getAttribute("aria-expanded") !== "true") button.click(); return true; })()');
  await app.waitFor('!!document.querySelector(".score-output")', { timeout: 5000, message: '乐谱导出菜单展开' });
}

async function closeBatchAndOpenHistory(app) {
  await clickButton(app, '.xbe-card', '完成');
  await app.waitFor('!document.querySelector(".xbe-card")', { timeout: 5000 });
  await dismissOverlays(app);
  await openScoreExport(app);
  await app.waitFor('!!document.querySelector(".export-history summary")', { timeout: 10000 });
}

async function openBatch(app) {
  await openScoreExport(app);
  await app.waitFor('!!document.querySelector("button[title*=批量导出]")', { timeout: 30000, message: '批量导出按钮出现' });
  await app.eval('document.querySelector("button[title*=批量导出]").click(); true');
  await app.waitFor('!!document.querySelector(".xbe-card")', { timeout: 10000, message: '批量导出弹窗出现' });
  await lib.sleep(180);
}

async function waitSummary(app, part) {
  await app.waitFor('(document.querySelector(".xbe-ptxt") ? document.querySelector(".xbe-ptxt").innerText : "").includes(' + JSON.stringify(part) + ')',
    { timeout: 30000, message: '批量导出摘要包含：' + part });
}

async function readHistory(app) {
  const raw = await app.eval('localStorage.getItem(' + JSON.stringify(HISTORY_KEY) + ')');
  return raw == null ? null : JSON.parse(raw);
}

async function shot(app, name) {
  const r = await app.capturePng();
  const p = path.join(EVIDENCE, name + '.png');
  fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
  return p;
}

async function dismissOverlays(app) {
  try {
    await app.eval('(() => { const cl = document.querySelector(".cl-mask"); if (cl) { const b = cl.querySelector("button.btn.primary") || cl.querySelector("button"); if (b) b.click(); } return true; })()');
  } catch (_) {}
  try { await app.waitFor('!document.querySelector(".cl-mask")', { timeout: 3000 }); } catch (_) {}
  await lib.sleep(250);
}

async function reloadApp(app) {
  try { await app.eval('setTimeout(() => location.reload(), 10); true'); } catch (_) { /* navigation may cut evaluation */ }
  await lib.sleep(700);
  await app.waitFor('!!window.__fufumidiE2E', { timeout: 30000, message: 'reload 后 E2E 钩子' });
  await app.waitFor('document.readyState === "complete"', { timeout: 15000 });
  try {
    await app.eval('(() => { const cl = document.querySelector(".cl-mask"); if (cl) { const b = cl.querySelector("button.btn.primary") || cl.querySelector("button"); if (b) b.click(); } return true; })()');
  } catch (_) {}
  await lib.sleep(300);
}

function assertNoUnexpectedErrors(app) {
  const benign = /DevTools|Autofill|GPU stall|WebGL.*fallback|Failed to load resource: net::ERR_FILE_NOT_FOUND|fluidsynth[::\s]|Discarding invalid global zone|fluid_file_test/i;
  const bad = app.exceptions.concat(app.consoleErrors).filter((e) => !benign.test(String((e && e.text) || '')));
  assert.deepEqual(bad, [], 'unexpected renderer errors: ' + JSON.stringify(bad).slice(0, 1200));
}

test('batch MusicXML/MIDI UI: same-name numbering, existing conflict rename/skip, retry-only-failed and history', async () => {
  await loadModules();
  ensureDir(EVIDENCE);
  const work = ensureDir(path.join(EVIDENCE, 'batch'));
  const out1 = path.join(work, 'xml-conflict');
  const out2 = path.join(work, 'midi-skip');
  const retryOut = path.join(work, 'retry');
  for (const d of [out1, out2, retryOut]) rmrf(d);
  ensureDir(out1); ensureDir(out2);
  fs.writeFileSync(path.join(out1, '独奏.musicxml'), 'SENTINEL-MUSICXML');
  fs.writeFileSync(path.join(out2, '独奏.mid'), 'SENTINEL-MIDI');
  let app = null;
  const ud = path.join(os.tmpdir(), 'fufumidi-swarm-export-ui-ud-batch-' + process.pid);
  rmrf(ud);
  try {
    app = await lib.launchApp({ args: ['--lang=zh-CN'], port: await freePort(), userDataDir: ud });
    await app.waitFor('!!window.__fufumidiE2E', { timeout: 30000, message: 'E2E 钩子已注册' });
    assert.equal(await app.eval('window.__fufumidiE2E.songCount()'), 0, 'isolated launch must start with an empty library');
    await importSongs(app, [
      { name: '同曲.mid', note: 60 },
      { name: '同曲.mid', note: 64 },
      { name: '独奏.mid', note: 67 },
    ]);
    assert.equal(await app.eval('window.__fufumidiE2E.songCount()'), 3);
    await app.navigate('#/score');
    await app.waitFor('location.hash.indexOf("score") >= 0', { timeout: 10000 });
    await openBatch(app);

    // 1) MusicXML score mode, conflict=rename, one pre-existing file.
    await setVal(app, '#xbe-mode', 'score');
    await setVal(app, '#xbe-conflict', 'rename');
    await setVal(app, '#xbe-dir', out1);
    await clickButton(app, '.xbe-card', '全选');
    assert.equal(await app.eval('[...document.querySelectorAll(".xbe-item input")].filter((x) => x.checked).length'), 3);
    await clickButton(app, '.xbe-card', '开始导出');
    await waitSummary(app, '成功 3 个，失败 0 个');
    assert.deepEqual(new Set(fs.readdirSync(out1)), new Set(['同曲.musicxml', '同曲 (2).musicxml', '独奏.musicxml', '独奏 (2).musicxml']));
    assert.equal(fs.readFileSync(path.join(out1, '独奏.musicxml'), 'utf8'), 'SENTINEL-MUSICXML', 'existing file must be preserved under conflict=rename');
    for (const f of ['同曲.musicxml', '同曲 (2).musicxml', '独奏 (2).musicxml']) {
      const txt = fs.readFileSync(path.join(out1, f), 'utf8');
      assert.match(txt, /<score-partwise version="3\.1">/, f + ' must be MusicXML');
      assert.ok(txt.includes('<part id='), f + ' must contain a part');
    }
    assert.notEqual(
      sha(fs.readFileSync(path.join(out1, '同曲.musicxml'))),
      sha(fs.readFileSync(path.join(out1, '同曲 (2).musicxml'))),
      'two same-named songs must produce distinct numbered MusicXML files');
    let history = await readHistory(app);
    assert.ok(Array.isArray(history));
    assert.equal(history.length, 3, 'three successful batch jobs must be recorded');
    assert.ok(history.every((e) => e.kind === 'MusicXML'));
    assert.ok(history.some((e) => e.name === '独奏 (2).musicxml' && e.path.endsWith('独奏 (2).musicxml')), 'history must point to the actual auto-numbered file');
    assert.ok(!history.some((e) => e.name === '独奏.musicxml'), 'history must not record the pre-existing file that was preserved');
    await shot(app, 'batch-01-xml-conflict');

    // 2) MIDI mode, conflict=skip: same-named songs numbered; pre-existing song is skipped and not recorded.
    await setVal(app, '#xbe-mode', 'midi');
    await setVal(app, '#xbe-conflict', 'skip');
    await setVal(app, '#xbe-dir', out2);
    await clickButton(app, '.xbe-card', '开始导出');
    await waitSummary(app, '成功 2 个，失败 0 个，跳过 1 个');
    assert.deepEqual(new Set(fs.readdirSync(out2)), new Set(['同曲.mid', '同曲 (2).mid', '独奏.mid']));
    assert.equal(fs.readFileSync(path.join(out2, '独奏.mid'), 'utf8'), 'SENTINEL-MIDI', 'skip must leave existing file untouched');
    for (const f of ['同曲.mid', '同曲 (2).mid']) {
      const b = fs.readFileSync(path.join(out2, f));
      assert.equal(b.subarray(0, 4).toString('latin1'), 'MThd', f + ' must be MIDI');
    }
    assert.notEqual(sha(fs.readFileSync(path.join(out2, '同曲.mid'))), sha(fs.readFileSync(path.join(out2, '同曲 (2).mid'))));
    history = await readHistory(app);
    assert.equal(history.length, 5, 'skipped existing file must not be recorded in history');
    assert.deepEqual(history.slice(0, 2).map((e) => e.name), ['同曲 (2).mid', '同曲.mid']);
    assert.deepEqual(history.slice(0, 2).map((e) => e.kind), ['MIDI', 'MIDI'], 'MIDI batch history must be labelled MIDI, not MusicXML');
    assert.ok(!history.slice(0, 2).some((e) => e.name.includes('独奏')), 'skip must not create a history entry');
    await shot(app, 'batch-02-midi-skip');

    // 3) Retry only failed: first run uses a missing output dir so every write fails; create dir and retry.
    await clickButton(app, '.xbe-card', '完成');
    await app.waitFor('!document.querySelector(".xbe-card")', { timeout: 5000 });
    await openBatch(app);
    await clickButton(app, '.xbe-card', '全选');
    await setVal(app, '#xbe-mode', 'score');
    await setVal(app, '#xbe-conflict', 'rename');
    await setVal(app, '#xbe-dir', retryOut);
    await clickButton(app, '.xbe-card', '开始导出');
    await waitSummary(app, '成功 0 个，失败 3 个');
    assert.ok(!fs.existsSync(retryOut), 'failed run must not create files');
    history = await readHistory(app);
    assert.equal(history.length, 5, 'failed exports must not be recorded');
    assert.ok(await app.eval('!!document.querySelector(".xbe-fails") && document.querySelector(".xbe-fails").innerText.trim().length > 0'), 'failure details shown');
    assert.equal(await app.eval('[...document.querySelectorAll(".xbe-card button")].some((b) => b.innerText.trim() === "仅重试失败项")'), true, 'retry-only-failed button visible');
    await shot(app, 'batch-03-retry-failed');
    ensureDir(retryOut);
    await clickButton(app, '.xbe-card', '仅重试失败项');
    await waitSummary(app, '成功 3 个，失败 0 个');
    assert.deepEqual(new Set(fs.readdirSync(retryOut)), new Set(['同曲.musicxml', '同曲 (2).musicxml', '独奏.musicxml']));
    history = await readHistory(app);
    assert.equal(history.length, 8, 'retry success must be recorded');
    for (const f of ['同曲.musicxml', '同曲 (2).musicxml']) {
      assert.equal(sha(fs.readFileSync(path.join(retryOut, f))), sha(fs.readFileSync(path.join(out1, f))), f + ' content after retry must equal first successful run');
    }
    await closeBatchAndOpenHistory(app);
    const summary = await app.eval('document.querySelector(".export-history summary").innerText');
    assert.match(summary, /导出历史/);
    assert.ok(summary.includes('8'), 'score-page history count should be 8: ' + summary);
    await shot(app, 'batch-04-retry-success');
    assertNoUnexpectedErrors(app);
  } catch (e) {
    if (app) { try { await shot(app, 'batch-failure'); } catch (_) {} }
    throw e;
  } finally {
    if (app) await app.close();
    if (app && app.dataRoot) rmrf(app.dataRoot);
    rmrf(ud);
  }
});

test('export history UI: visible on score/home, persists across reload, clear persists, broken/unavailable storage does not block export', async () => {
  await loadModules();
  ensureDir(EVIDENCE);
  const work = ensureDir(path.join(EVIDENCE, 'history'));
  const outA = path.join(work, 'out-a');
  const outB = path.join(work, 'out-b');
  for (const d of [outA, outB]) rmrf(d);
  ensureDir(outA); ensureDir(outB);
  let app = null;
  const ud = path.join(os.tmpdir(), 'fufumidi-swarm-export-ui-ud-history-' + process.pid);
  rmrf(ud);
  try {
    app = await lib.launchApp({ args: ['--lang=zh-CN'], port: await freePort(), userDataDir: ud });
    await app.waitFor('!!window.__fufumidiE2E', { timeout: 30000, message: 'E2E 钩子已注册' });
    await importSongs(app, [{ name: '历史测试.mid', note: 62 }]);
    assert.equal(await app.eval('window.__fufumidiE2E.songCount()'), 1);
    // Corrupt history JSON must not block an export; recordExport repairs it.
    await app.eval('localStorage.setItem(' + JSON.stringify(HISTORY_KEY) + ', "{broken json"); true');
    await app.navigate('#/score');
    await app.waitFor('location.hash.indexOf("score") >= 0', { timeout: 10000 });
    await openBatch(app);
    await clickButton(app, '.xbe-card', '全选');
    await setVal(app, '#xbe-mode', 'score');
    await setVal(app, '#xbe-conflict', 'rename');
    await setVal(app, '#xbe-dir', outA);
    await clickButton(app, '.xbe-card', '开始导出');
    await waitSummary(app, '成功 1 个，失败 0 个');
    assert.ok(fs.existsSync(path.join(outA, '历史测试.musicxml')), 'export must succeed despite broken history JSON');
    let history = await readHistory(app);
    assert.ok(Array.isArray(history) && history.length === 1, 'history JSON must be repaired with the new entry');
    assert.equal(history[0].name, '历史测试.musicxml');

    // History is visible and expandable after returning to the score export menu.
    await closeBatchAndOpenHistory(app);
    await app.eval('document.querySelector(".export-history summary").click(); true');
    await app.waitFor('document.querySelector(".export-history").open && document.querySelectorAll(".export-history li").length === 1', { timeout: 5000 });
    assert.match(await app.eval('document.querySelector(".export-history li").innerText'), /历史测试\.musicxml/);
    assert.ok(await app.eval('document.querySelector(".export-history").getBoundingClientRect().height > 0'), 'score history visible');
    await shot(app, 'history-01-score-visible');

    // History visible on the home/project page.
    await app.navigate('#/home');
    await app.waitFor('location.hash.indexOf("home") >= 0 && !!document.querySelector(".home-hero") && !!document.querySelector(".export-history summary")', { timeout: 15000 });
    await lib.sleep(350);
    await dismissOverlays(app);
    await app.eval('document.querySelector(".export-history summary").click(); true');
    await app.waitFor('document.querySelector(".export-history").open && document.querySelectorAll(".export-history li").length === 1', { timeout: 5000 });
    assert.match(await app.eval('document.querySelector(".export-history").innerText'), /历史测试\.musicxml/);
    await shot(app, 'history-02-home-visible');

    // Reload = refresh: song library and history survive via userData localStorage/IndexedDB.
    await reloadApp(app);
    await app.waitFor('window.__fufumidiE2E.songCount() === 1', { timeout: 20000, message: 'songs restored after reload' });
    await app.navigate('#/home');
    await app.waitFor('!!document.querySelector(".home-hero") && !!document.querySelector(".export-history summary")', { timeout: 15000 });
    await lib.sleep(350);
    let summary = await app.eval('document.querySelector(".export-history summary").innerText');
    assert.match(summary, /导出历史/);
    assert.ok(summary.includes('1'), 'history count preserved after reload: ' + summary);
    await app.eval('document.querySelector(".export-history").open = true; true');
    assert.equal(await app.eval('document.querySelectorAll(".export-history li").length'), 1);
    assert.match(await app.eval('document.querySelector(".export-history li").innerText'), /历史测试\.musicxml/);
    await dismissOverlays(app);
    await shot(app, 'history-03-after-reload');

    // History storage unavailable (methods throw for this key) must not block another export.
    await app.eval('(() => { window.__swarmHistoryOrig = { get: Storage.prototype.getItem, set: Storage.prototype.setItem, remove: Storage.prototype.removeItem };'
      + ' Storage.prototype.getItem = function (k) { if (k === ' + JSON.stringify(HISTORY_KEY) + ') throw new DOMException("SecurityError"); return window.__swarmHistoryOrig.get.call(this, k); };'
      + ' Storage.prototype.setItem = function (k, v) { if (k === ' + JSON.stringify(HISTORY_KEY) + ') throw new DOMException("QuotaExceededError"); return window.__swarmHistoryOrig.set.call(this, k, v); };'
      + ' Storage.prototype.removeItem = function (k) { if (k === ' + JSON.stringify(HISTORY_KEY) + ') throw new DOMException("SecurityError"); return window.__swarmHistoryOrig.remove.call(this, k); }; return true; })()');
    await app.navigate('#/score');
    await app.waitFor('location.hash.indexOf("score") >= 0', { timeout: 10000 });
    await openBatch(app);
    await clickButton(app, '.xbe-card', '全选');
    await setVal(app, '#xbe-mode', 'score');
    await setVal(app, '#xbe-conflict', 'rename');
    await setVal(app, '#xbe-dir', outB);
    await clickButton(app, '.xbe-card', '开始导出');
    await waitSummary(app, '成功 1 个，失败 0 个');
    assert.ok(fs.existsSync(path.join(outB, '历史测试.musicxml')), 'export must succeed when history storage methods throw');
    await clickButton(app, '.xbe-card', '完成');
    await app.waitFor('!document.querySelector(".xbe-card")', { timeout: 5000 });
    await app.eval('(() => { Storage.prototype.getItem = window.__swarmHistoryOrig.get; Storage.prototype.setItem = window.__swarmHistoryOrig.set; Storage.prototype.removeItem = window.__swarmHistoryOrig.remove; return true; })()');
    await reloadApp(app);
    await app.waitFor('window.__fufumidiE2E.songCount() === 1', { timeout: 20000 });
    await app.navigate('#/home');
    await app.waitFor('!!document.querySelector(".home-hero") && !!document.querySelector(".export-history summary")', { timeout: 15000 });
    await lib.sleep(350);
    summary = await app.eval('document.querySelector(".export-history summary").innerText');
    assert.ok(summary.includes('1'), 'history kept its last persisted entry after storage failure: ' + summary);

    // Clear via the visible button, then reload and verify it stays cleared.
    await app.eval('document.querySelector(".export-history").open = true; true');
    const cleared = await app.eval('(() => { const b = [...document.querySelectorAll(".export-history button")].find((x) => (x.innerText || "").trim() === "清空"); if (!b) return false; b.click(); return true; })()');
    assert.equal(cleared, true, 'clear button visible');
    await app.waitFor('localStorage.getItem(' + JSON.stringify(HISTORY_KEY) + ') === null', { timeout: 5000 });
    await app.waitFor('!!document.querySelector(".export-history-empty") && document.querySelectorAll(".export-history li").length === 0', { timeout: 5000 });
    summary = await app.eval('document.querySelector(".export-history summary").innerText');
    assert.ok(!summary.includes('·'), 'count removed from summary after clear: ' + summary);
    await shot(app, 'history-04-cleared');
    await reloadApp(app);
    await app.waitFor('!!document.querySelector(".home-hero") && !!document.querySelector(".export-history summary")', { timeout: 15000 });
    assert.equal(await app.eval('localStorage.getItem(' + JSON.stringify(HISTORY_KEY) + ')'), null);
    assert.ok(await app.eval('!!document.querySelector(".export-history-empty")'), 'history stays empty after reload');
    await shot(app, 'history-05-cleared-after-reload');
    assertNoUnexpectedErrors(app);
  } catch (e) {
    if (app) { try { await shot(app, 'history-failure'); } catch (_) {} }
    throw e;
  } finally {
    if (app) await app.close();
    if (app && app.dataRoot) rmrf(app.dataRoot);
    rmrf(ud);
  }
});
