'use strict';
// SWARM L84 · 真实 Electron 隔离 GUI E2E：ViewConvert 视频导出（WebCodecs 界面路径）+ 10 秒试听
// 运行：node --test test/swarm-video-ui-e2e.test.js
// 说明：
//  · 只通过现有 scripts/e2e/lib.mjs launchApp（隔离 userData + FUFUMIDI_E2E_DATA_ROOT）驱动真实应用窗口；
//  · 唯一测试缝是 NODE_OPTIONS 注入的保存对话框拦截（原生保存框无法无头驱动），其它全部走产品原链路：
//    页面点击 → renderVideo → WebCodecs VideoEncoder（prefer-hardware H.264 Annex-B）→ IPC 流式落盘 → 主进程 ffmpeg 封装/轨道校验；
//  · 试听用真实 AudioContext 播放（非 mock）：只包装 AudioContext 构造与 AudioBufferSourceNode.start 观察状态/时长；
//  · 输出证据写到 _artifacts/transfer-700/swarm-exportcompat/ui-e2e-*.{mp4,json,png}。不修改任何产品源码。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const EVID = path.join(ROOT, '_artifacts', 'transfer-700', 'swarm-exportcompat');
const HOOK = path.join(EVID, 'swarm-video-save-dialog-hook.cjs');
// launchApp 用 node_modules/electron/dist/electron.exe 启动应用；若外层把 Electron 当 Node 运行（ELECTRON_RUN_AS_NODE=1），必须去掉。
delete process.env.ELECTRON_RUN_AS_NODE;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const USER_AGENT_PROBE = 'navigator.userAgent';

function missingReason() {
  const electron = process.platform === 'win32'
    ? path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
    : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron');
  if (!fs.existsSync(electron)) return '找不到 Electron dev 可执行文件（node_modules/electron/dist）';
  if (!fs.existsSync(path.join(ROOT, 'renderer', 'dist', 'index.html'))) return 'renderer/dist 未构建（先 npm run build:ui）';
  if (!fs.existsSync(HOOK)) return '缺少保存对话框测试缝：' + HOOK;
  return false;
}
const SKIP = missingReason();

function findFfmpeg() {
  const py = path.join(ROOT, 'resources', 'python', 'python.exe');
  if (!fs.existsSync(py)) return null;
  try {
    const r = spawnSync(py, ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    const ff = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
    return r.status === 0 && ff && fs.existsSync(ff) ? { python: py, ffmpeg: ff } : null;
  } catch (_) { return null; }
}
const TOOLS = findFfmpeg();

async function buildFixtureMidi() {
  const { encodeMidi } = await import(pathToFileURL(path.join(ROOT, 'frontend', 'src', 'core', 'midi.js')).href);
  const notes = [];
  for (let i = 0; i < 24; i++) notes.push({ start: i * 480, end: (i + 1) * 480, midi: 60 + (i % 12), vel: 90, ch: 0 });
  // 480 tpb / 120 BPM：24 个四分音符 = 12 s；buildSong 的 totalTicks 末音符后还加一个 tpb → totalSec = 12.5 s
  return Array.from(encodeMidi([{ name: 'SWARM GUI 视频', ch: 0, program: 0, notes, ccs: [], events: [] }], { division: 480 }));
}

async function launchVideoApp(extraEnv) {
  const lib = await import(pathToFileURL(path.join(ROOT, 'scripts', 'e2e', 'lib.mjs')).href);
  return lib.launchApp({ args: ['--lang=zh-CN'], env: extraEnv || {} });
}

async function importFixtureAndOpenConvert(app, midi) {
  await app.waitFor('!!(window.__fufumidiE2E)', { timeout: 60000, message: 'E2E 钩子注册' });
  await app.eval('window.__fufumidiE2E.importMidi("swarm-video.mid", ' + JSON.stringify(midi) + ')');
  await app.waitFor('!!window.__fufumidiE2E.hasSong()', { timeout: 30000, message: '歌曲导入完成' });
  await app.navigate('#/convert');
  await app.waitFor('!!document.querySelector(".ve-card")', { timeout: 40000, message: 'ViewConvert 视频卡片出现' });
  await app.waitFor('!!document.querySelector(".ve-timeline input[type=range]")', { timeout: 20000, message: '视频时间轴出现' });
  await sleep(600);
}

const TIMELINE_TEXT = 'document.querySelector(".ve-timeline").innerText';
const VE_BTN_TEXTS = '[...document.querySelectorAll(".ve-card button")].map(b => (b.innerText || "").trim()).filter(Boolean)';
const TL_BTN_TEXT = '(document.querySelector(".ve-timeline button")?.innerText || "").trim()';
const TL_RANGE = 'document.querySelector(".ve-timeline input[type=range]")?.value';
const TOAST_TEXT = '(document.querySelector(".toast")?.innerText || "")';

function saveEvidence(name, obj) {
  fs.mkdirSync(EVID, { recursive: true });
  fs.writeFileSync(path.join(EVID, name), JSON.stringify(obj, null, 2));
}
function copyScreenshot(shot, name) {
  try { if (shot && fs.existsSync(shot)) fs.copyFileSync(shot, path.join(EVID, name)); } catch (_) {}
}

// =====================================================================================
// 1) 真实界面视频导出（WebCodecs 主路径）
// =====================================================================================
test('E2E SWARM 视频导出：ViewConvert 点击导出 → WebCodecs H.264 硬编 → MP4 轨道 0→1.0s/24 帧/音画非空', { skip: SKIP, timeout: 240000 }, async () => {
  fs.mkdirSync(EVID, { recursive: true });
  const midi = await buildFixtureMidi();
  const out = path.join(EVID, 'ui-e2e-export.mp4');
  const hookLog = path.join(EVID, 'ui-e2e-save-dialog-hook.log');
  for (const f of [out, hookLog]) { try { fs.rmSync(f, { force: true }); } catch (_) {} }
  const result = { name: 'video-ui-export', ok: false, at: new Date().toISOString(), evidenceDir: EVID };
  let app = null; let shot = '';
  const t0 = Date.now();
  try {
    app = await launchVideoApp({
      NODE_OPTIONS: '--require ' + HOOK,
      FUFUMIDI_SWARM_VIDEO_SAVE: out,
      FUFUMIDI_SWARM_HOOK_LOG: hookLog,
    });
    await importFixtureAndOpenConvert(app, midi);
    result.userAgent = await app.eval(USER_AGENT_PROBE);
    result.isolated = { dataRoot: app.dataRoot, logFile: app.logFile };
    const before = JSON.parse(await app.eval('JSON.stringify({ timeline: ' + TIMELINE_TEXT + ', song: document.querySelector(".conv-song")?.innerText || "" })'));
    assert.match(before.timeline, /0:12\.5/, '12.5 s 曲目时间轴：' + before.timeline.replace(/\n/g, ' | '));
    assert.match(before.timeline, /试听当前位置 10 秒/);
    // 通过真实 UI 把「时长」设为 自定义 1 秒（Vue v-model 需要原生 value setter + input/change 事件）
    const setMode = await app.eval('(() => { const card=document.querySelector(".ve-card"); const rows=[...card.querySelectorAll(".field-row")]; const row=rows.find(r => (r.querySelector("label")?.innerText || "").includes("时长")); if (!row) return "no-row"; const sel=row.querySelector("select"); sel.value="custom"; sel.dispatchEvent(new Event("change",{bubbles:true})); return sel.value; })()');
    assert.equal(setMode, 'custom');
    await sleep(300);
    const setVal = await app.eval('(() => { const card=document.querySelector(".ve-card"); const rows=[...card.querySelectorAll(".field-row")]; const row=rows.find(r => (r.querySelector("label")?.innerText || "").includes("时长")); const inp=row.querySelector("input[type=number]"); if (!inp) return "no-input"; const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set; set.call(inp,"1"); inp.dispatchEvent(new Event("input",{bubbles:true})); inp.dispatchEvent(new Event("change",{bubbles:true})); return inp.value; })()');
    assert.equal(setVal, '1');
    await sleep(350);
    const timelineAfter = await app.eval(TIMELINE_TEXT);
    assert.match(timelineAfter, /0:01\.0/, '切为自定义 1 秒后时间轴：' + timelineAfter.replace(/\n/g, ' | '));
    result.timeline = { before: before.timeline, afterCustomDur: timelineAfter };

    // 观察真实 WebCodecs / MediaRecorder 使用情况（只包装构造器统计调用，不改行为）
    const instr = await app.eval("(() => {" +
      " window.__swarmVE={calls:0,configured:0,encoded:0,closed:0,supported:[],cfg:null}; window.__swarmMR={created:0,started:0};" +
      " try { const OE=window.VideoEncoder; if (typeof OE === 'function') { class WVE extends OE {" +
      "   static isConfigSupported(cfg){ window.__swarmVE.calls++; return OE.isConfigSupported(cfg).then(r=>{ if(r&&r.supported) window.__swarmVE.supported.push({codec:cfg.codec, hw:(r.config&&r.config.hardwareAcceleration)||cfg.hardwareAcceleration}); return r; }); }" +
      "   configure(cfg){ window.__swarmVE.configured++; window.__swarmVE.cfg=window.__swarmVE.cfg||cfg; return super.configure(cfg); }" +
      "   encode(f,o){ window.__swarmVE.encoded++; return super.encode(f,o); }" +
      "   close(){ window.__swarmVE.closed++; return super.close(); }" +
      " } window.VideoEncoder=WVE; }" +
      " const OMR=window.MediaRecorder; if (typeof OMR === 'function') { class WMR extends OMR { constructor(...a){ super(...a); window.__swarmMR.created++; } start(...a){ window.__swarmMR.started++; return super.start(...a); } static isTypeSupported(t){ return OMR.isTypeSupported(t); } } window.MediaRecorder=WMR; }" +
      " return 'ok'; } catch(e) { return 'ERR ' + String(e); } })()");
    assert.equal(instr, 'ok');

    const clicked = await app.eval('(() => { const b=[...document.querySelectorAll(".ve-card button")].find(x => (x.innerText || "").includes("导出视频 MP4")); if (!b) return false; b.click(); return true; })()');
    assert.equal(clicked, true, '找到并点击「导出视频 MP4」按钮');
    const stages = []; let prevLabel = ''; let lastToast = ''; let sawBusy = false; let lastState = null;
    const tClick = Date.now();
    while (Date.now() - tClick < 150000) {
      const s = JSON.parse(await app.eval('JSON.stringify({ btns: ' + VE_BTN_TEXTS + ', busy: !!document.querySelector(".ve-card .conv-progress"), toast: ' + TOAST_TEXT + ' })'));
      lastState = s; if (s.toast) lastToast = s.toast;
      if (s.busy) sawBusy = true;
      const label = s.btns.filter((x) => !x.includes('取消导出')).join(' / ');
      if (label && label !== prevLabel) { prevLabel = label; stages.push(label); }
      if (s.toast.includes('视频导出失败')) throw new Error('界面报错：' + s.toast);
      if (fs.existsSync(out) && s.btns.some((x) => x.includes('导出视频 MP4')) && !s.btns.some((x) => x.includes('取消导出'))) break;
      await sleep(200);
    }
    result.ui = { stages, lastToast, sawBusy, lastState, clickToDoneMs: Date.now() - tClick };
    // The transient confirmation can disappear while a hidden window repaints.
    result.toast = lastState?.toast || await app.eval(TOAST_TEXT);
    shot = await app.screenshot('swarm-video-ui-export');
    copyScreenshot(shot, 'ui-e2e-export-done.png');
    assert.ok(fs.existsSync(out), '界面导出后目标 MP4 应存在：' + JSON.stringify(lastState));
    const stat = fs.statSync(out);
    const bytes = fs.readFileSync(out);
    assert.ok(stat.size > 20000, 'MP4 不应为空：' + stat.size + ' B');
    const ve = JSON.parse(await app.eval('JSON.stringify(window.__swarmVE || null)'));
    const mr = JSON.parse(await app.eval('JSON.stringify(window.__swarmMR || null)'));
    result.webcodecs = ve; result.mediaRecorder = mr;
    assert.equal(mr.created, 0, '本次必须走 WebCodecs 路径（MediaRecorder 没被实例化）');
    assert.ok(ve && ve.configured >= 1, 'VideoEncoder.configure 被调用：' + JSON.stringify(ve));
    assert.equal(ve.encoded, 24, '24fps × 1s = 24 帧送入 VideoEncoder（实际 ' + (ve && ve.encoded) + '）');
    assert.equal(ve.closed, 1, '编码器已关闭');
    assert.ok(ve.supported.length >= 1, 'isConfigSupported 命中至少一个 H.264 配置：' + JSON.stringify(ve.supported));
    assert.ok(String(result.toast).includes('视频已导出'), '界面出现导出成功 toast：' + result.toast);
    // 保存对话框只走测试缝：日志必须证明是视频保存框被拦截，而不是跳过保存/直接写文件
    assert.ok(fs.existsSync(hookLog), 'hook 日志存在');
    const hl = fs.readFileSync(hookLog, 'utf8');
    result.hookLog = hl.trim().split(/\r?\n/);
    assert.match(hl, /stub showSaveDialog title="导出视频 MP4" -> /, '拦截的是「导出视频 MP4」保存框：' + hl.slice(0, 400));

    // 独立轨道时长校验（main/video-timing.js，与导出链路同一套解析器）
    const { verifyVideoTiming } = require(path.join(ROOT, 'main', 'video-timing.js'));
    const timing = verifyVideoTiming(out, { audio: true, duration: 1.0, fps: 24 });
    result.timing = timing;
    assert.equal(timing.bytes, stat.size);
    for (const kind of ['vide', 'soun']) {
      const tr = timing.tracks[kind];
      assert.ok(tr, '缺少轨道 ' + kind);
      assert.ok(tr.start < 0.05, kind + ' 起点应≈0：' + tr.start);
      assert.ok(Math.abs(tr.end - 1.0) < 0.05, kind + ' 终点应≈1.0s：' + tr.end);
    }
    // 独立 ffmpeg 解码 + 音画非空统计（仅当本机有随包 imageio_ffmpeg）
    if (TOOLS) {
      const dec = spawnSync(TOOLS.ffmpeg, ['-v', 'error', '-i', out, '-f', 'null', '-'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      assert.equal(dec.status, 0, 'ffmpeg 解码失败：' + String(dec.stderr || '').slice(0, 300));
      assert.equal(String(dec.stderr || '').trim(), '', 'ffmpeg 解码不应有错误：' + String(dec.stderr || '').slice(0, 300));
      const info = spawnSync(TOOLS.ffmpeg, ['-hide_banner', '-i', out], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      const txt = String(info.stderr || '');
      const ff = { durationLine: (txt.match(/Duration: ([0-9:.]+)/) || [])[1] || '', videoLine: (txt.match(/Stream #0:0.*Video: ([^\n]+)/) || [])[1] || '', audioLine: (txt.match(/Stream #0:1.*Audio: ([^\n]+)/) || [])[1] || '' };
      assert.match(ff.durationLine, /^00:00:01\.0/, 'ffmpeg Duration≈1.0s：' + ff.durationLine);
      assert.match(ff.videoLine, /h264/, '视频编码 h264：' + ff.videoLine);
      assert.match(ff.videoLine, /1280x720/, '1280×720：' + ff.videoLine);
      assert.match(ff.videoLine, /24 fps/, '24 fps：' + ff.videoLine);
      assert.match(ff.audioLine, /aac/, '音轨 AAC：' + ff.audioLine);
      // 音频非空：解码 f32le 计算 RMS
      const ar = spawnSync(TOOLS.ffmpeg, ['-v', 'error', '-i', out, '-map', '0:a:0', '-f', 'f32le', '-ac', '1', '-ar', '8000', '-'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 60000, windowsHide: true });
      const ab = ar.stdout; const af = new Float32Array(ab.buffer, ab.byteOffset, Math.floor(ab.byteLength / 4));
      let sum = 0; for (let i = 0; i < af.length; i++) sum += af[i] * af[i];
      const rms = Math.sqrt(sum / Math.max(1, af.length));
      ff.audioSamples = af.length; ff.audioRms = Number(rms.toFixed(5));
      assert.ok(af.length > 4000 && rms > 0.02, '导出 MP4 的配乐音轨应非静音：samples=' + af.length + ' rms=' + rms);
      // 视频非空：取 0.5 s 处 1 帧，计算亮度和颜色种类
      const fr = spawnSync(TOOLS.ffmpeg, ['-v', 'error', '-ss', '0.5', '-i', out, '-map', '0:v:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 60000, windowsHide: true });
      const px = fr.stdout; const n = Math.floor(px.length / 3); let lum = 0, bright = 0; const colors = new Set();
      for (let i = 0; i < n; i++) { const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2]; const l = 0.2126 * r + 0.7152 * g + 0.0722 * b; lum += l; if (l > 20) bright++; colors.add((r >> 4) + ',' + (g >> 4) + ',' + (b >> 4)); }
      const meanLum = lum / Math.max(1, n); ff.framePixels = n; ff.frameMeanLum = Number(meanLum.toFixed(2)); ff.frameBrightFraction = Number((bright / Math.max(1, n)).toFixed(4)); ff.frameColors = colors.size;
      assert.ok(n === 1280 * 720, '取到 1280×720 帧：' + n);
      assert.ok(meanLum > 2 && bright > 1000 && colors.size > 8, '视频帧非黑/有内容：' + JSON.stringify({ meanLum, bright, colors: colors.size }));
      // 独立解码计数：WebCodecs 产物应恰好 24 帧（24fps × 1s）
      const frc = spawnSync(TOOLS.ffmpeg, ['-hide_banner', '-i', out, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      const fms = [...String(frc.stderr || '').matchAll(/frame=\s*(\d+)/g)];
      ff.decodedVideoFrames = fms.length ? Number(fms[fms.length - 1][1]) : null;
      assert.equal(ff.decodedVideoFrames, 24, '解码回 24 帧：' + ff.decodedVideoFrames);
      result.ffmpeg = ff;
    }
    result.file = { path: out, size: stat.size, sha256: sha256(bytes) };
    result.ok = true;
  } catch (e) {
    result.error = String((e && e.stack) || e);
    if (app && !result.appLogTail) { try { result.appLogTail = fs.readFileSync(app.logFile, 'utf8').split(/\r?\n/).slice(-30).join('\n'); } catch (_) {} }
    throw e;
  } finally {
    result.elapsedMs = Date.now() - t0;
    try { saveEvidence('ui-e2e-export-result.json', result); } catch (_) {}
    if (app) await app.close();
  }
});

// =====================================================================================
// 2) 10 秒试听（真实 AudioContext 播放；再测曲尾截断）
// =====================================================================================
test('E2E SWARM 视频试听：真实 AudioContext 播放 10 秒（buffer/start.duration=10s、时间轴同步、自动结束）；曲尾截断 2s', { skip: SKIP, timeout: 180000 }, async () => {
  fs.mkdirSync(EVID, { recursive: true });
  const midi = await buildFixtureMidi();
  const result = { name: 'video-ui-10s-audition', ok: false, at: new Date().toISOString(), runs: [] };
  let app = null; let shot = '';
  const t0 = Date.now();
  try {
    app = await launchVideoApp({});
    await importFixtureAndOpenConvert(app, midi);
    result.userAgent = await app.eval(USER_AGENT_PROBE);
    result.isolated = { dataRoot: app.dataRoot, logFile: app.logFile };
    const timeline0 = await app.eval(TIMELINE_TEXT);
    result.timeline = timeline0;
    assert.match(timeline0, /0:00\.0 \/ 0:12\.5/, '默认整首时长 12.5s：' + timeline0.replace(/\n/g, ' | '));
    assert.equal(await app.eval(TL_BTN_TEXT), '试听当前位置 10 秒');
    // 观察 AudioContext / AudioBufferSourceNode.start（包装构造器与 start，不改变播放行为）
    const instr = await app.eval("(() => {" +
      " window.__swarmAudio={contexts:0,starts:[],ended:0,ctx:null};" +
      " try { const OAC=window.AudioContext; class WAC extends OAC { constructor(...a){ super(...a); window.__swarmAudio.contexts++; window.__swarmAudio.ctx=this; } } window.AudioContext=WAC;" +
      "   const OBS=window.AudioBufferSourceNode; if (OBS) { const orig=OBS.prototype.start; OBS.prototype.start=function(...args){ window.__swarmAudio.starts.push({ when: args[0] ?? null, offset: args[1] ?? null, duration: args[2] ?? null, bufferDur: this.buffer ? this.buffer.duration : null, channels: this.buffer ? this.buffer.numberOfChannels : null, sampleRate: this.buffer ? this.buffer.sampleRate : null }); this.addEventListener('ended', () => { window.__swarmAudio.ended++; }); return orig.apply(this, args); }; }" +
      "   return 'ok'; } catch(e) { return 'ERR ' + String(e); } })()");
    assert.equal(instr, 'ok');

    async function runAudition(startExpect, label) {
      const before = JSON.parse(await app.eval('JSON.stringify({ timeline: ' + TIMELINE_TEXT + ', btn: ' + TL_BTN_TEXT + ', range: ' + TL_RANGE + ' })'));
      assert.equal(before.btn, '试听当前位置 10 秒', label + '：起始按钮文案');
      const clicked = await app.eval('(() => { const b=[...document.querySelectorAll(".ve-timeline button")].find(x => (x.innerText || "").includes("试听当前位置 10 秒")); if (!b) return false; b.click(); return true; })()');
      assert.equal(clicked, true, label + '：点击「试听当前位置 10 秒」');
      const tc = Date.now(); let playingAt = 0; const observed = { label, startExpect, clickedAt: Date.now(), samples: [] };
      let sawPlaying = false; let endedAt = 0; let lastKey = '';
      while (Date.now() - tc < 45000) {
        const s = JSON.parse(await app.eval('JSON.stringify({ btn: ' + TL_BTN_TEXT + ', range: Number(' + TL_RANGE + '), timeline: ' + TIMELINE_TEXT + ', ctxState: (window.__swarmAudio.ctx && window.__swarmAudio.ctx.state) || "", ctxTime: window.__swarmAudio.ctx ? Number(window.__swarmAudio.ctx.currentTime.toFixed(2)) : null, starts: window.__swarmAudio.starts, ended: window.__swarmAudio.ended, toast: ' + TOAST_TEXT + ' })'));
        observed.samples.push({ ms: Date.now() - tc, btn: s.btn, range: s.range, ctxState: s.ctxState, ctxTime: s.ctxTime, ended: s.ended });
        const key = s.btn + '|' + s.ctxState + '|' + s.starts.length + '|' + s.ended;
        if (key !== lastKey) { lastKey = key; observed.samples.push({ ms: Date.now() - tc, transition: key }); }
        if (s.btn.includes('停止试听')) {
          if (!sawPlaying) { sawPlaying = true; playingAt = Date.now(); observed.playingAtMs = tc ? playingAt - tc : 0; }
        }
        if (sawPlaying && s.btn.includes('试听当前位置 10 秒')) { endedAt = Date.now(); break; }
        if (s.toast.includes('配乐预览失败')) throw new Error(label + '：界面报错 ' + s.toast);
        await sleep(200);
      }
      assert.ok(sawPlaying, label + '：未进入「停止试听」播放态；最后状态=' + JSON.stringify(observed.samples.slice(-3)));
      assert.ok(endedAt, label + '：试听未自动回到 idle');
      observed.wallMs = endedAt - playingAt;
      const finalState = JSON.parse(await app.eval('JSON.stringify({ btn: ' + TL_BTN_TEXT + ', range: Number(' + TL_RANGE + '), timeline: ' + TIMELINE_TEXT + ', audio: { contexts: window.__swarmAudio.contexts, starts: window.__swarmAudio.starts, ended: window.__swarmAudio.ended } })'));
      return { observed, finalState };
    }

    // ---- 第 1 次：从 0 s 试听 → 10 s 封顶（曲长 12.5 s） ----
    const r1 = await runAudition(10, '10 秒试听');
    result.runs.push(r1);
    shot = await app.screenshot('swarm-video-ui-preview-ended');
    if (!shot) shot = '';
    // 界面其它音频模块也会创建 AudioContext；这里只要求试听确实有 AudioContext，
    // 精确验证交给下面的 AudioBufferSourceNode.start(duration/offset/bufferDur)。
    assert.ok(r1.finalState.audio.contexts >= 1, '试听必须创建 AudioContext');
    assert.equal(r1.finalState.audio.starts.length, 1, '创建 1 个 AudioBufferSourceNode.start');
    const st1 = r1.finalState.audio.starts[0];
    assert.equal(st1.offset, 0);
    assert.ok(Math.abs(st1.duration - 10) < 0.01, '播放节点 duration 必须封顶 10 s：' + st1.duration);
    assert.ok(st1.bufferDur >= 10 && st1.bufferDur <= 12, 'buffer 时长包含 10s 区间（实际 ' + st1.bufferDur + '）');
    assert.equal(st1.channels, 2); assert.equal(st1.sampleRate, 44100);
    assert.equal(r1.finalState.audio.ended, 1, 'AudioBufferSourceNode ended 事件触发');
    // 实际墙钟约 10 s（允许解码/调度/轮询误差）
    assert.ok(r1.observed.wallMs >= 9000 && r1.observed.wallMs <= 12500, '10 秒试听实际播放时长异常：' + r1.observed.wallMs + ' ms');
    assert.ok(r1.finalState.range >= 9.9 && r1.finalState.range <= 10.1, '试听结束后 previewTime 停在 10 s 附近：' + r1.finalState.range);
    assert.match(r1.finalState.timeline, /0:10\.0 \/ 0:12\.5/, '时间轴显示 0:10.0 / 0:12.5：' + r1.finalState.timeline.replace(/\n/g, ' | '));
    assert.equal(r1.finalState.btn, '试听当前位置 10 秒', '结束后回到「试听当前位置 10 秒」');
    const r1ctxStates = r1.observed.samples.map((x) => x.ctxState).filter(Boolean);
    assert.ok(r1ctxStates.includes('running'), 'AudioContext 进入 running：' + JSON.stringify([...new Set(r1ctxStates)]));
    result.run1 = { wallMs: r1.observed.wallMs, start: st1, finalRange: r1.finalState.range, timeline: r1.finalState.timeline, ctxStates: [...new Set(r1ctxStates)] };

    // ---- 第 2 次：把时间轴拖到 10.5 s → 应只播到曲尾 12.5 s（2 s） ----
    const seek = await app.eval('(() => { const el=document.querySelector(".ve-timeline input[type=range]"); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set; set.call(el, "10.5"); el.dispatchEvent(new Event("input",{bubbles:true})); return el.value; })()');
    assert.equal(seek, '10.5');
    await sleep(400);
    result.seekBeforeRun2 = await app.eval(TIMELINE_TEXT);
    assert.match(String(result.seekBeforeRun2), /0:10\.5 \/ 0:12\.5/, '拖到 10.5 s 后的时间轴：' + result.seekBeforeRun2.replace(/\n/g, ' | '));
    await app.eval('window.__swarmAudio.starts=[]; window.__swarmAudio.ended=0; true');
    const r2 = await runAudition(2, '曲尾截断试听');
    result.runs.push(r2);
    const st2 = r2.finalState.audio.starts[0];
    assert.ok(st2, '第二次试听应创建 AudioBufferSourceNode.start');
    assert.ok(Math.abs(st2.duration - 2.0) < 0.02, '从 10.5 s 起播应截断为 2.0 s：' + st2.duration);
    assert.equal(st2.offset, 0, 'renderAudioBuffer 已归一化到 0 偏移');
    assert.equal(r2.finalState.audio.ended, 1);
    assert.ok(r2.observed.wallMs >= 1400 && r2.observed.wallMs <= 4000, '曲尾截断试听实际时长异常：' + r2.observed.wallMs + ' ms');
    assert.ok(r2.finalState.range >= 12.4 && r2.finalState.range <= 12.5, '结束后 previewTime 到曲尾：' + r2.finalState.range);
    assert.match(r2.finalState.timeline, /0:12\.5 \/ 0:12\.5/, '时间轴到 0:12.5 / 0:12.5：' + r2.finalState.timeline.replace(/\n/g, ' | '));
    assert.ok(r2.finalState.audio.contexts >= 1, '第二次试听必须有 AudioContext');
    result.run2 = { wallMs: r2.observed.wallMs, start: st2, finalRange: r2.finalState.range, timeline: r2.finalState.timeline };
    shot = await app.screenshot('swarm-video-ui-preview-end-clamp');
    copyScreenshot(shot, 'ui-e2e-preview-end-clamp.png');
    result.ok = true;
  } catch (e) {
    result.error = String((e && e.stack) || e);
    if (app && !result.appLogTail) { try { result.appLogTail = fs.readFileSync(app.logFile, 'utf8').split(/\r?\n/).slice(-30).join('\n'); } catch (_) {} }
    throw e;
  } finally {
    result.elapsedMs = Date.now() - t0;
    try { saveEvidence('ui-e2e-audition-result.json', result); } catch (_) {}
    if (app) await app.close();
  }
});

// =====================================================================================
// 3) 真实界面视频导出回退（MediaRecorder VP9/Opus 两段式预热录制；页面隐藏 VideoEncoder 模拟不支持 WebCodecs 的环境）
// =====================================================================================
test('E2E SWARM 视频导出回退：隐藏 WebCodecs → 真实 MediaRecorder VP9/Opus 两段式实时录制 → MP4 轨道 0→1.0s/≥20 帧', { skip: SKIP, timeout: 240000 }, async () => {
  fs.mkdirSync(EVID, { recursive: true });
  const midi = await buildFixtureMidi();
  const out = path.join(EVID, 'ui-e2e-export-fallback.mp4');
  const hookLog = path.join(EVID, 'ui-e2e-save-dialog-hook-fallback.log');
  for (const f of [out, hookLog]) { try { fs.rmSync(f, { force: true }); } catch (_) {} }
  const result = { name: 'video-ui-export-fallback', ok: false, at: new Date().toISOString(), evidenceDir: EVID };
  let app = null; let shot = '';
  const t0 = Date.now();
  try {
    app = await launchVideoApp({
      NODE_OPTIONS: '--require ' + HOOK,
      FUFUMIDI_SWARM_VIDEO_SAVE: out,
      FUFUMIDI_SWARM_HOOK_LOG: hookLog,
    });
    await importFixtureAndOpenConvert(app, midi);
    result.userAgent = await app.eval(USER_AGENT_PROBE);
    result.isolated = { dataRoot: app.dataRoot, logFile: app.logFile };
    const before = await app.eval(TIMELINE_TEXT);
    assert.match(before, /0:12\.5/);
    // 经由真实 UI 设置 自定义时长 1 秒
    const setMode = await app.eval('(() => { const card=document.querySelector(".ve-card"); const rows=[...card.querySelectorAll(".field-row")]; const row=rows.find(r => (r.querySelector("label")?.innerText || "").includes("时长")); if (!row) return "no-row"; const sel=row.querySelector("select"); sel.value="custom"; sel.dispatchEvent(new Event("change",{bubbles:true})); return sel.value; })()');
    assert.equal(setMode, 'custom');
    await sleep(300);
    const setVal = await app.eval('(() => { const card=document.querySelector(".ve-card"); const rows=[...card.querySelectorAll(".field-row")]; const row=rows.find(r => (r.querySelector("label")?.innerText || "").includes("时长")); const inp=row.querySelector("input[type=number]"); if (!inp) return "no-input"; const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set; set.call(inp,"1"); inp.dispatchEvent(new Event("input",{bubbles:true})); inp.dispatchEvent(new Event("change",{bubbles:true})); return inp.value; })()');
    assert.equal(setVal, '1');
    await sleep(350);
    const timelineAfter = await app.eval(TIMELINE_TEXT);
    assert.match(timelineAfter, /0:01\.0/);
    result.timeline = timelineAfter;
    // 页面里隐藏 VideoEncoder（模拟不支持 WebCodecs 的机器）→ pickVideoCodec 返回 null → 走 MediaRecorder 回退；
    // 同时包装真实 MediaRecorder 记录构造/start/stop 与 mimeType。
    const instr = await app.eval("(() => {" +
      " window.__swarmMR={created:0,started:0,stopped:0,mime:[]};" +
      " try { const OMR=window.MediaRecorder; class WMR extends OMR {" +
      "   constructor(st,o){ super(st,o); window.__swarmMR.created++; window.__swarmMR.mime.push((o && o.mimeType) || ''); }" +
      "   start(...a){ window.__swarmMR.started++; return super.start(...a); }" +
      "   stop(){ window.__swarmMR.stopped++; return super.stop(); }" +
      "   static isTypeSupported(t){ return OMR.isTypeSupported(t); }" +
      " } window.MediaRecorder=WMR; window.VideoEncoder=undefined; return 'ok:' + typeof VideoEncoder;" +
      " } catch(e) { return 'ERR ' + String(e); } })()");
    assert.match(instr, /^ok:/);
    const clicked = await app.eval('(() => { const b=[...document.querySelectorAll(".ve-card button")].find(x => (x.innerText || "").includes("导出视频 MP4")); if (!b) return false; b.click(); return true; })()');
    assert.equal(clicked, true);
    const stages = []; let prevLabel = ''; let lastToast = ''; let sawBusy = false; let lastState = null;
    const tClick = Date.now();
    while (Date.now() - tClick < 90000) {
      const s = JSON.parse(await app.eval('JSON.stringify({ btns: ' + VE_BTN_TEXTS + ', busy: !!document.querySelector(".ve-card .conv-progress"), toast: ' + TOAST_TEXT + ' })'));
      lastState = s; if (s.toast) lastToast = s.toast;
      if (s.busy) sawBusy = true;
      const label = s.btns.filter((x) => !x.includes('取消导出')).join(' / ');
      if (label && label !== prevLabel) { prevLabel = label; stages.push(label); }
      if (s.toast.includes('视频导出失败')) throw new Error('界面报错：' + s.toast);
      if (fs.existsSync(out) && s.btns.some((x) => x.includes('导出视频 MP4')) && !s.btns.some((x) => x.includes('取消导出')) && !s.busy) break;
      await sleep(250);
    }
    result.ui = { stages, lastToast, sawBusy, lastState, clickToDoneMs: Date.now() - tClick };
    const toast = lastState?.toast || await app.eval(TOAST_TEXT);
    shot = await app.screenshot('swarm-video-ui-export-fallback');
    copyScreenshot(shot, 'ui-e2e-export-fallback.png');
    assert.ok(fs.existsSync(out), '回退路径界面导出后目标 MP4 应存在：' + JSON.stringify(lastState));
    const stat = fs.statSync(out); const bytes = fs.readFileSync(out);
    assert.ok(stat.size > 20000, '回退 MP4 不应为空：' + stat.size + ' B');
    const mr = JSON.parse(await app.eval('JSON.stringify(window.__swarmMR || null)'));
    result.mediaRecorder = mr;
    // 回退链路是「预热录制器等冷启动 → 停掉 → 新建正式录制器立即从内容 0 起钟」两段式：2 个真实 MediaRecorder 都应走 VP9/Opus
    assert.equal(mr.created, 2, '预热录制器 + 正式录制器：实例化 2 个真实 MediaRecorder（实际 ' + mr.created + '）');
    assert.equal(mr.started, 2); assert.equal(mr.stopped, 2);
    assert.match(String(mr.mime[0]), /^video\/webm;codecs=vp9,opus/, '预热录制 MIME：' + mr.mime[0]);
    assert.match(String(mr.mime[1]), /^video\/webm;codecs=vp9,opus/, '正式录制 MIME：' + mr.mime[1]);
    result.toast = toast;
    assert.ok(String(toast).includes('视频已导出'), '回退路径出现导出成功 toast：' + toast);
    assert.ok(fs.existsSync(hookLog), 'hook 日志存在');
    const hl = fs.readFileSync(hookLog, 'utf8');
    result.hookLog = hl.trim().split(/\r?\n/);
    assert.match(hl, /stub showSaveDialog title="导出视频 MP4" -> /);
    const { verifyVideoTiming } = require(path.join(ROOT, 'main', 'video-timing.js'));
    const timing = verifyVideoTiming(out, { audio: true, duration: 1.0, fps: 24 });
    result.timing = timing;
    assert.equal(timing.bytes, stat.size);
    for (const kind of ['vide', 'soun']) {
      const tr = timing.tracks[kind];
      assert.ok(tr, '缺少轨道 ' + kind);
      assert.ok(tr.start < 0.05, kind + ' 起点应≈0：' + tr.start);
      assert.ok(Math.abs(tr.end - 1.0) < 0.05, kind + ' 终点应≈1.0s：' + tr.end);
    }
    if (TOOLS) {
      const dec = spawnSync(TOOLS.ffmpeg, ['-v', 'error', '-i', out, '-f', 'null', '-'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      assert.equal(dec.status, 0, 'ffmpeg 解码失败：' + String(dec.stderr || '').slice(0, 300));
      assert.equal(String(dec.stderr || '').trim(), '');
      const info = spawnSync(TOOLS.ffmpeg, ['-hide_banner', '-i', out], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      const txt = String(info.stderr || '');
      const ff = { durationLine: (txt.match(/Duration: ([0-9:.]+)/) || [])[1] || '', videoLine: (txt.match(/Stream #0:0.*Video: ([^\n]+)/) || [])[1] || '', audioLine: (txt.match(/Stream #0:1.*Audio: ([^\n]+)/) || [])[1] || '' };
      assert.match(ff.durationLine, /^00:00:01\.0/, 'ffmpeg Duration≈1.0s：' + ff.durationLine);
      assert.match(ff.videoLine, /h264/, '回退重编码为 h264：' + ff.videoLine);
      assert.match(ff.videoLine, /1280x720/, '1280×720：' + ff.videoLine);
      assert.match(ff.audioLine, /aac/, '音轨 AAC：' + ff.audioLine);
      const ar = spawnSync(TOOLS.ffmpeg, ['-v', 'error', '-i', out, '-map', '0:a:0', '-f', 'f32le', '-ac', '1', '-ar', '8000', '-'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 60000, windowsHide: true });
      const ab = ar.stdout; const af = new Float32Array(ab.buffer, ab.byteOffset, Math.floor(ab.byteLength / 4));
      let sum = 0; for (let i = 0; i < af.length; i++) sum += af[i] * af[i];
      const rms = Math.sqrt(sum / Math.max(1, af.length));
      ff.audioSamples = af.length; ff.audioRms = Number(rms.toFixed(5));
      assert.ok(af.length > 4000 && rms > 0.02, '回退 MP4 配乐音轨应非静音：samples=' + af.length + ' rms=' + rms);
      const fr = spawnSync(TOOLS.ffmpeg, ['-v', 'error', '-ss', '0.5', '-i', out, '-map', '0:v:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 60000, windowsHide: true });
      const px = fr.stdout; const n = Math.floor(px.length / 3); let lum = 0, bright = 0; const colors = new Set();
      for (let i = 0; i < n; i++) { const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2]; const l = 0.2126 * r + 0.7152 * g + 0.0722 * b; lum += l; if (l > 20) bright++; colors.add((r >> 4) + ',' + (g >> 4) + ',' + (b >> 4)); }
      const meanLum = lum / Math.max(1, n); ff.framePixels = n; ff.frameMeanLum = Number(meanLum.toFixed(2)); ff.frameBrightFraction = Number((bright / Math.max(1, n)).toFixed(4)); ff.frameColors = colors.size;
      assert.ok(n === 1280 * 720, '取到 1280×720 帧：' + n);
      assert.ok(meanLum > 2 && bright > 1000 && colors.size > 8, '回退视频帧非黑/有内容：' + JSON.stringify({ meanLum, bright, colors: colors.size }));
      // 回退实时录制的成片帧数/帧率：1.0s / 24fps 目标应接近 24 帧。
      // 旧实现等首个 dataavailable(~0.7s) 后才起钟，内容整体后移、被 -t 1.0 裁掉，只剩 6~9 帧（3.4~5.5fps）；
      // 两段式预热后实测 24 帧 / 23.8~23.9fps，录得满。
      const frc = spawnSync(TOOLS.ffmpeg, ['-hide_banner', '-i', out, '-map', '0:v:0', '-c', 'copy', '-f', 'null', '-'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      const fms = [...String(frc.stderr || '').matchAll(/frame=\s*(\d+)/g)];
      ff.decodedVideoFrames = fms.length ? Number(fms[fms.length - 1][1]) : null;
      ff.observedVideoFps = (ff.videoLine.match(/([\d.]+) fps/) || [])[1] || '';
      assert.ok(ff.decodedVideoFrames >= 20, '回退成片应 ≥20 帧（目标 24 帧/1s）：' + ff.decodedVideoFrames);
      assert.ok(Number(ff.observedVideoFps) >= 20, '回退成片平均帧率应 ≥20fps：' + ff.observedVideoFps);
      // 逐帧 PTS 应均匀覆盖 0→~0.96s：不能是「首帧冻结 0.7s + 末尾 8 帧」凑时长
      const ptsRun = spawnSync(TOOLS.ffmpeg, ['-hide_banner', '-i', out, '-map', '0:v:0', '-vf', 'showinfo', '-f', 'null', '-'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
      const pts = [...String(ptsRun.stderr || '').matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1]));
      const gaps = pts.slice(1).map((v, i) => Number((v - pts[i]).toFixed(3)));
      ff.framePts = pts; ff.framePtsCount = pts.length; ff.maxFrameGap = gaps.length ? Math.max(...gaps) : null;
      assert.equal(pts.length, ff.decodedVideoFrames, 'showinfo 逐帧 PTS 数应等于解码帧数：' + pts.length + ' vs ' + ff.decodedVideoFrames);
      assert.ok(pts.length >= 20, '逐帧 PTS 应 ≥20 帧：' + pts.length);
      assert.ok(pts[0] < 0.05, '首帧 PTS 应≈0：' + pts[0]);
      assert.ok(pts[pts.length - 1] > 0.85, '末帧应覆盖到 ~1.0s 尾段：' + pts[pts.length - 1]);
      assert.ok(ff.maxFrameGap !== null && ff.maxFrameGap <= 0.12, '相邻帧间隔应 ≤0.12s（24fps≈0.042s；旧版有 ~0.67s 冻结缺口）：' + ff.maxFrameGap + ' / ' + JSON.stringify(pts));
      result.ffmpeg = ff;
    }
    result.file = { path: out, size: stat.size, sha256: sha256(bytes) };
    result.ok = true;
  } catch (e) {
    result.error = String((e && e.stack) || e);
    if (app && !result.appLogTail) { try { result.appLogTail = fs.readFileSync(app.logFile, 'utf8').split(/\r?\n/).slice(-30).join('\n'); } catch (_) {} }
    throw e;
  } finally {
    result.elapsedMs = Date.now() - t0;
    try { saveEvidence('ui-e2e-export-fallback-result.json', result); } catch (_) {}
    if (app) await app.close();
  }
});
