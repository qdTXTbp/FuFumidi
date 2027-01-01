// ============================================================
// 主进程任务队列服务：音频转录、智能修正与任务取消
// ============================================================
'use strict';
const SepCommon = require('./separate-common');
const Paths = require('./paths');
const { engineIssue } = require('./engine-issue');

// Some models restart their counters for each stage. Keep one high-water
// mark per job, including a worker retry through the command-line runner.
function inferenceProgress(task) {
  let highest = 0;
  const number = v => typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
  function report(value, label, showPercent = false) {
    if (!Number.isFinite(value)) return;
    // The final model window does not confirm a valid, written MIDI.
    // Only the terminal task callback may publish completion.
    highest = Math.min(.99, Math.max(highest, value));
    const percent = highest * 100;
    // The worker appends a stage percentage to its label before calling us.
    const suffix = ' ' + Math.round(percent) + '%';
    const text = showPercent ? label + suffix : label == null ? undefined : String(label).replace(/\s+\d+%$/, suffix);
    task?.progress(highest, text);
    return percent;
  }
  function update(data, showPercent = false) {
    if (!data) return;
    const percent = number(data.percent);
    const total = number(data.total);
    const hasPercent = Number.isFinite(percent);
    const fraction = hasPercent ? percent / 100 :
      Number.isFinite(total) && total > 0 ? number(data.completed) / total : NaN;
    if (!Number.isFinite(fraction)) return;
    const label = data.label || (hasPercent ? '处理中' : '推理中');
    return report(fraction, label, showPercent);
  }
  return { report, update };
}

function registerTaskQueueIpc({ ipcMain, BrowserWindow, app, path, fs, spawnEngine, engineWorkerConvert, cancelEngineJob, pluginHost, readSettings, resolveSeparateModel, ensureSepConfig, center }) {
  const convertChildren = new Map();  // jobId -> 子进程句柄（转录/修正取消用）

  const active = new Map();
  const reserved = new Set();
  // 转录
  ipcMain.handle('engine:convert', runConvert);
  ipcMain.handle('engine:review-clip', (evt, input) =>
    require('./review-clip').reviewClip(input, Paths.tempDir(), cfg => runConvert(evt, cfg, true)));
  async function runConvert(evt, cfg, privateClip = false) {
    cfg.id ??= require('node:crypto').randomUUID();
    if (active.has(cfg.id) || convertChildren.has(cfg.id)) return { ok: false, error: 'Job already running', issue: 'BUSY' };
    let canceled = false;
    const win = BrowserWindow.fromWebContents(evt.sender);
    let exportStem='';
    if (!cfg.out) {
      const rawName = (cfg.name || cfg.audio || 'audio').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
      const base = rawName || 'audio';
      // 输出目录优先级：设置里显式配置的「默认输出目录」> 与输入文件同目录 > 系统临时目录
      let dir = '';
      try {
        const s = readSettings ? readSettings() : {};
        dir = (s && s.output_dir && String(s.output_dir).trim()) || '';
      } catch (e) { dir = ''; }
      if (!dir) {
        const srcDir = (cfg.audio || '').replace(/[\\/][^\\/]*$/, '');
        dir = srcDir && srcDir !== (cfg.audio || '') ? srcDir : Paths.tempDir();
      }
      // 目录不存在则创建；不可写时回退到数据根目录的 temp
      try {
        fs.mkdirSync(dir, { recursive: true });
        const probe = path.join(dir, '.fuprobe_' + Date.now());
        fs.writeFileSync(probe, '');
        fs.unlinkSync(probe);
      } catch (e) {
        dir = path.join(Paths.tempDir(), 'fufumidi');
        try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
      }
      if(!privateClip && cfg.output_policy==='arranged'){
        exportStem=path.join(dir,base);
        const temp=path.join(Paths.tempDir(),'fufumidi');
        fs.mkdirSync(temp,{recursive:true});
        cfg.out=path.join(temp,'take-'+require('node:crypto').randomUUID()+'.mid');
      }else cfg.out = path.join(dir, base + (cfg.output_policy==='dual'?'_原演奏':'') + '.mid');
    }
    const baseName = String(cfg.name || cfg.audio || 'audio').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') || '音频';
    let ticket;
    const cancel = () => {
      if (canceled) return;
      canceled = true;
      if (ticket?.cancelWaiting()) return;
      const child = convertChildren.get(cfg.id);
      if (child?.killTree) child.killTree();
      else if (child) child.kill();
      else cancelEngineJob?.(cfg.id);
    };
    const task = center?.register({
      kind: 'transcribe', title: '转录：' + baseName, cancelable: true, onCancel: cancel,
    });
    const progress = inferenceProgress(task);
    const queuedAt = performance.now();
    let queueMs = 0;
    const telemetry = require('./inference-log');
    const relay = telemetry.relay(win,cfg.id);
    let stopMeasure;
    const controller = () => { if (!task || !task.cancel()?.ok) cancel(); };
    active.set(cfg.id, controller);
    const held = [];
    function reserveOutput() {
      const original = cfg.out;
      const ext = path.extname(original);
      const stem = original.slice(0, original.length - ext.length);
      let suffix = 0;
      while (reserved.has(path.resolve(cfg.out).toLowerCase()) || fs.existsSync(cfg.out)) {
        cfg.out = stem + '_' + (++suffix) + ext;
      }
      const key = path.resolve(cfg.out).toLowerCase();
      reserved.add(key);
      held.push(key);
    }
    const runSpawn = () => new Promise((resolve, reject) => {
      const args = ['convert', cfg.audio, '-o', cfg.out];
      if (cfg.mode) args.push('--mode', cfg.mode);
      if (cfg.perf) args.push('--perf', cfg.perf);
      const map = {
        onset_threshold: '--onset-threshold',
        frame_threshold: '--frame-threshold',
        min_note_length: '--min-note-length',
        min_note_ms: '--min-note-ms',
        merge_gap_ms: '--merge-gap-ms',
        tempo: '--tempo',
        denoise_mode: '--denoise-mode',
        // 识别片段长度：回退到命令行这条路径也要带，否则两条路径表现不一致
        segment_sec: '--segment-sec',
        // 音频标签模型 / 分段探测长度：worker 路径走 engine.js map，spawn 回退路径也必须带上，
        // 否则一旦 worker 失败回退，用户选的 CED-Small 会悄悄退回 AudioSet。
        audio_tagger: '--audio-tagger',
        probe_segment_sec: '--probe-segment-sec',
        audio_tagger_window_sec: '--audio-tagger-window-sec',
        min_freq: '--min-freq',
        max_freq: '--max-freq',
        temperature: '--temperature',
        cfg_coef: '--cfg-coef',
        beam_size: '--beam-size',
        precision: '--precision',
        memory_mode: '--memory-mode',
        device: '--device',
        muscriptor_batch: '--batch-size',
        // 官方解码档位：worker 失败回退到命令行时也必须带上，否则用户选的采样档会静默失效
        muscriptor_decode: '--muscriptor-decode',
        release_threshold: '--release-threshold',
        pedal_release: '--pedal-release',
        piano_velocity: '--piano-velocity',
        min_pedal_ms: '--min-pedal-ms',
        checkpoint_id: '--checkpoint-id',
        dettato_parts: '--dettato-parts', dettato_native:'--dettato-native', dettato_gguf:'--dettato-gguf',
        drum_review: '--drum-review',
        onset_detail_ms: '--onset-detail-ms',
        velocity_detail: '--velocity-detail',
        silence_guard: '--silence-guard',
        miros_precision: '--miros-precision',
        miros_batch: '--miros-batch',
        performance_bpm: '--performance-bpm', chord_analysis:'--chord-analysis', gpu_attempt:'--gpu-attempt',
      };
      for (const [k, flag] of Object.entries(map)) {
        if (cfg[k] !== undefined && cfg[k] !== null) args.push(flag, String(cfg[k]));
      }
      for (const [k, flag] of Object.entries({ denoise: '--denoise', normalize: '--normalize', auto_bpm: '--auto-bpm', beat_grid: '--beat-grid', no_merge: '--no-merge', no_velnorm: '--no-velnorm', with_drums: '--with-drums', no_pedal: '--no-pedal', no_melodia: '--no-melodia', export_stems: '--export-stems', suppress_octaves: '--suppress-octaves', multiple_pitch_bends: '--multiple-pitch-bends' })) {
        if (cfg[k]) args.push(flag);
      }
      if (cfg.model) args.push('--model', cfg.model);
      if (cfg.model_size) args.push('--model-size', cfg.model_size);
      // 乐器组约束（MuScriptor 硬约束）：worker 路径走 engine.js 的 map，
      // 这条 spawn 路径要显式补参数，否则「回退到命令行」时约束会丢。
      if (cfg.muscriptor_instruments) args.push('--muscriptor-instruments', String(cfg.muscriptor_instruments));
      // 同上：这条 spawn 路径要显式补参数，否则回退到命令行时超长音符上限会丢。
      if (cfg.max_note_hold != null) args.push('--max-note-hold', String(cfg.max_note_hold));
      const send = relay.push;
      try {
        const child = spawnEngine(args, {
          timeoutMs: 6 * 60 * 60 * 1000,
          idleTimeoutMs: 20 * 60 * 1000,
          onLog: send,
          // ★ 回落路径原先没有 onProgress：worker 崩了改用一次性 spawn 时，
          //   任务中心与转录页的进度完全不更新（引擎明明在打 ###PROG）。
          onProgress: d => progress.update(d, true),
          onDone: (code, r) => {
            convertChildren.delete(cfg.id);
            if (r.result) return resolve(r.result);
            const diagnostic = r.err || r.out || '';
            resolve({ ok: code === 0, code, out: cfg.out, error: diagnostic.slice(-400), issue: engineIssue(diagnostic) });
          },
          onError: (e) => { convertChildren.delete(cfg.id); reject(new Error(String(e))); },
        });
        convertChildren.set(cfg.id, child);
      } catch (e) { reject(new Error(String(e))); }
    });

    try {
      const exclusive = cfg.device!=='cpu' && (cfg.mode==='aria' ||
        ['dettato','muscriptor','miros','yourmt3'].includes(cfg.model));
      ticket = center?.requestInference?.('transcribe',task,exclusive);
      if (ticket?.queued) task?.progress(0, '等待推理资源');
      if (ticket && !(await ticket.ready) || canceled) return finish({ canceled: true });
      queueMs = Math.round(performance.now() - queuedAt);
      if (center) stopMeasure=telemetry.inferenceDelay();
      task?.progress(0, '准备推理');
      reserveOutput();
      if (!cfg.audio || !fs.existsSync(cfg.audio)) {
        return finish({ ok: false, issue: 'INVALID_INPUT', error: '输入文件不存在' });
      }
      if (!cfg.forceSpawn && cfg.gpu_attempt !== 'cpu') {
        try {
          cfg.__win = win;
          cfg.__logId = cfg.id;
          cfg.__relay = relay;
          cfg.__task = task && { ...task, progress: progress.report };
          cfg.__isCanceled = () => canceled;
          const result = await engineWorkerConvert(cfg);
          if (canceled || result?.canceled || result?.ok || engineIssue(result) || (cfg.gpu_attempt && result?.error)) return finish(result);
        } catch (error) {
          if (canceled || error?.canceled || /cancelled|canceled/i.test(error?.message || '')) {
            return finish({ canceled: true });
          }
          if (engineIssue(error)) return finish({ ok: false, error: error.message, issue: engineIssue(error) });
        }
        // A failed worker may already have left output. Never reuse that file.
        if (fs.existsSync(cfg.out)) reserveOutput();
      }
      if (canceled) return finish({ canceled: true });
      return finish(await runSpawn());
    } catch (error) {
      return finish({ ok: false, error: String(error?.message || error), issue: engineIssue(error) });
    } finally {
      relay.flush();
      ticket?.release();
      active.delete(cfg.id);
      try { stopMeasure?.(); } catch { /* metrics are optional */ }
      convertChildren.delete(cfg.id);
      for (const key of held) reserved.delete(key);
    }

    function finish(result) {
      if (canceled || result?.canceled) {
        if (task) center.markCanceled(task.id);
        return { ok: false, canceled: true };
      }
      const response = result?.ok && result.out && fs.existsSync(result.out)
        ? result
        : { ...result, ok: false, error: result?.error || '转录失败', issue: engineIssue(result) };
      if (Array.isArray(response.stage_times)) {
        const metrics = require('./task-metrics');
        const stages = metrics.safeStages([{name:'queue',ms:queueMs},...response.stage_times]);
        task?.log?.(metrics.describe(stages));
        response.stage_times = stages;
      }
      if (response.ok) {
        if(exportStem)response.exportStem=exportStem;
        const { note_evidence, ...summary } = response;
        if (privateClip) delete summary.out;
        task?.done(summary);
      }
      else task?.fail(response.error, response.issue);
      try {
        if (!privateClip) pluginHost?.emit('transcribe-done', { ok: response.ok, out: response.out,
          note_count: response.note_count, mode: cfg.mode, perf: cfg.perf });
      } catch (error) { require('./log').write('WARN', 'transcribe event', error.message); }
      return response;
    }
  }

  // 转录「暂停 / 继续」（用户 2026-10-14 要求：正在转录的那一首也要能暂停，继续后接着跑）。
  // 只写/删一个标记文件，引擎在 5 秒块与块之间轮询它（见 engine_muscriptor._pause_gate）：
  // **不 kill、不重启** —— 模型状态留在进程里，继续时从原处接着跑。
  ipcMain.handle('engine:set-pause', (_e, on) => {
    const f = Paths.pauseFlagFile();
    try {
      if (on) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(Date.now())); }
      else fs.rmSync(f, { force: true });
      return { ok: true, paused: !!on, file: f };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // 智能修正（转录 MIDI + 原音频 → 精修 MIDI）。
  // 同样受全局推理闸门约束：独占运行，避免与转录/分离/翻唱同时挤占显存。
  ipcMain.handle('engine:refine', async (evt, rawCfg) => {
    const cfg = rawCfg || {};
    cfg.id ??= require('node:crypto').randomUUID();
    if (active.has(cfg.id) || convertChildren.has(cfg.id)) return { ok: false, error: 'Job already running', issue: 'BUSY' };
    const win = BrowserWindow.fromWebContents(evt.sender);
    if (!cfg.audio || !cfg.midi) return { ok: false, error: '缺少输入：需要原始音频与转录 MIDI 路径', issue: 'INVALID_INPUT' };
    if (!cfg.out) {
      const base = cfg.midi.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') + '_refined';
      cfg.out = path.join(Paths.tempDir(), 'fufumidi', `${base}_${Date.now()}.mid`);
      try { fs.mkdirSync(path.dirname(cfg.out), { recursive: true }); } catch {}
    }
    const args = ['refine', '--audio', cfg.audio, '--midi', cfg.midi, '-o', cfg.out];
    if (cfg.mode) args.push('--mode', cfg.mode);
    if (cfg.stemBalance !== undefined) args.push('--stem-balance', cfg.stemBalance ? 'on' : 'off');
    const send = (line) => {
      if (win && !win.isDestroyed()) win.webContents.send('engine:refine:log', { id: cfg.id, line });
    };
    let canceled = false;
    let ticket;
    const cancel = () => {
      if (canceled) return;
      canceled = true;
      if (ticket?.cancelWaiting()) return;
      const child = convertChildren.get(cfg.id);
      if (child?.killTree) child.killTree();
      else if (child) child.kill();
    };
    const baseName = String(cfg.midi).replace(/^.*[\\/]/, '') || String(cfg.id);
    const task = center?.register({ kind: 'refine', title: '智能修正：' + baseName, cancelable: true, onCancel: cancel });
    const progress = inferenceProgress(task);
    active.set(cfg.id, () => { if (!task || !task.cancel()?.ok) cancel(); });
    const finishCanceled = () => {
      if (task) center.markCanceled(task.id);
      return { ok: false, canceled: true };
    };
    try {
      ticket = center?.requestInference?.('refine',task);
      if (ticket?.queued) {
        task?.progress(0, '等待推理资源');
        try { send('[智能修正] 等待推理资源…'); } catch (e) { /* window may be gone */ }
      }
      if ((ticket && !(await ticket.ready)) || canceled) return finishCanceled();
      task?.progress(0, '准备推理');
      const result = await new Promise((resolve, reject) => {
        try {
          const child = spawnEngine(args, {
            script: 'smart_midi.py',
            timeoutMs: 2 * 60 * 60 * 1000,
            idleTimeoutMs: 20 * 60 * 1000,
            onLog: (line) => { task?.log(line); send(line); },
            onProgress: d => progress.update(d),
            onDone: (code, r) => {
              convertChildren.delete(cfg.id);
              if (r.result) return resolve(r.result);
              const diagnostic = r.err || r.out || '';
              resolve({ ok: code === 0, code, out: cfg.out, error: diagnostic.slice(-400), issue: engineIssue(diagnostic) });
            },
            onError: (e) => { convertChildren.delete(cfg.id); reject(new Error(String(e))); },
          });
          convertChildren.set(cfg.id, child);
        } catch (e) { reject(new Error(String(e))); }
      });
      if (canceled || result?.canceled) return finishCanceled();
      const response = result?.ok && result.out && fs.existsSync(result.out)
        ? result
        : { ...result, ok: false, error: result?.error || '修正失败', issue: engineIssue(result) };
      if (response.ok) task?.done({ path: response.out, stats: response.stats });
      else task?.fail(response.error, response.issue);
      try {
        pluginHost?.emit('refine-done', { ok: !!response.ok, out: response.out, stats: response.stats, mode: cfg.mode });
      } catch (e) { require('./log').write('WARN', 'refine event', String((e && e.message) || e)); }
      return response;
    } catch (error) {
      if (canceled || error?.canceled || /cancelled|canceled/i.test(error?.message || '')) return finishCanceled();
      const issue = engineIssue(error);
      task?.fail(error, issue);
      return { ok: false, error: String(error?.message || error), issue };
    } finally {
      ticket?.release();
      active.delete(cfg.id);
      convertChildren.delete(cfg.id);
    }
  });

  ipcMain.handle('audio:preview-clip', (_e, file, start = 0) =>
    require('./review-clip').previewAudio(file, start, Paths.tempDir(), spawnEngine));

  // 音频时长探测（走 engine/audio_probe.py，用内置 ffmpeg 读头信息）。
  // ★ 不要在渲染进程里 readBinary + decodeAudioData 取时长：1.4 GB 的演唱会 flac
  //   会把整文件读进渲染进程内存再解码，界面直接卡死（长音频分离场景必踩）。
  ipcMain.handle('audio:duration', async (_e, p, waveform = false) => {
    const file = String(p || '');
    try { if (!file || !fs.existsSync(file)) return { ok: false, error: '文件不存在' }; } catch (e) { return { ok: false, error: String(e) }; }
    return new Promise((resolve) => {
      try {
        spawnEngine(waveform === true ? ['--waveform', file] : [file], {
          script: 'audio_probe.py',
          timeoutMs: 120000,
          onDone: (_code, r) => {
            if (r && r.result && r.result.ok) return resolve(r.result);
            resolve({ ok: false, error: (r && ((r.result && r.result.error) || r.err || r.out) || '探测失败').slice(-200) });
          },
          onError: (msg) => resolve({ ok: false, error: String(msg) }),
        });
      } catch (e) { resolve({ ok: false, error: String(e) }); }
    });
  });

  // 音频处理（MSST 分离）：audio + 分离模型 → 输出所选音轨
  ipcMain.handle('engine:separate', async (evt, cfg) => {
    cfg.id ??= require('node:crypto').randomUUID();
    if (active.has(cfg.id) || convertChildren.has(cfg.id)) return { ok: false, issue: 'BUSY', error: 'Job already running' };
    const win = BrowserWindow.fromWebContents(evt.sender);
    let canceled = false;
    let ticket;
    const cancel = () => {
      canceled = true;
      if (ticket?.cancelWaiting()) return;
      const child = convertChildren.get(cfg.id);
      if (child?.killTree) child.killTree();
      else child?.kill();
    };
    const task = center?.register({
      kind: 'separate', title: '分离：' + path.basename(String(cfg.audio || 'audio')),
      cancelable: true, onCancel: cancel,
    });
    const progress = inferenceProgress(task);
    active.set(cfg.id, () => { if (!task || !task.cancel()?.ok) cancel(); });
    try {
      // ★ 配置自愈：MSST 的配置是**下载模型时**从上游取的（不内置到工具里）。老安装、
      //   或下载完但配置没备齐的，这里补一次再构造请求 —— 否则会以「缺配置」直接失败。
      try {
        const id = cfg && (cfg.sep_model || cfg.model || cfg.modelId || cfg.sepModel);
        const cur = resolveSeparateModel ? resolveSeparateModel(id) : null;
        if (cur?.exists && !cur.configPath && SepCommon.archNeedsConfig(cur.arch) && ensureSepConfig) {
          await ensureSepConfig(id);
        }
      } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      if (canceled) return { ok: false, canceled: true };
      ticket = center?.requestInference?.('separate',task);
      if (ticket?.queued) task?.progress(0, '等待推理资源');
      if (ticket && !(await ticket.ready) || canceled) return { ok: false, canceled: true };
      task?.progress(0, '准备推理');
      const req = SepCommon.buildSeparateRequest(cfg, { resolveSeparateModel, readSettings, Paths, fs });
      if (!req.ok) throw new Error(req.error);
      const result = await new Promise((resolve, reject) => {
        const child = spawnEngine(req.args, {
          timeoutMs: 6 * 60 * 60 * 1000,
          idleTimeoutMs: 20 * 60 * 1000,
          onLog(line) {
            task?.log(line);
            if (win && !win.isDestroyed()) win.webContents.send('engine:separate:log', { id: cfg.id, line });
          },
          onProgress(p) {
            const percent = progress.update(p);
            if (percent != null && win && !win.isDestroyed()) win.webContents.send('engine:separate:progress', { ...p, percent, id: cfg.id });
          },
          onDone(code, r) {
            if (code === 0 && r.result?.ok) resolve(r.result);
            else reject(new Error(r.result?.error || (r.err || r.out || '分离失败').slice(-400)));
          },
          onError: e => reject(new Error(String(e))),
        });
        convertChildren.set(cfg.id, child);
      });
      if (canceled) return { ok: false, canceled: true };
      task?.done({ path: result.out_dir || req.dir, execution: result.execution });
      return result;
    } catch (error) {
      if (canceled) return { ok: false, canceled: true };
      const issue = engineIssue(error);
      task?.fail(error, issue);
      return { ok: false, error: error.message, issue };
    } finally {
      ticket?.release();
      convertChildren.delete(cfg.id);
      active.delete(cfg.id);
    }
  });
  // 取消转录 / 修正（终止对应 jobId 的引擎子进程）
  ipcMain.handle('engine:cancel', (_e, id) => {
    if (active.has(id)) { active.get(id)(); return { ok: true }; }
    const c = convertChildren.get(id);
    if (c) { try { c.kill(); } catch {} convertChildren.delete(id); return { ok: true }; }
    // ★ worker 路径（engine.js 常驻 worker）记的是另一本账，必须也问一次 ——
    //   否则前端点「取消转录」永远拿到 { ok: false }，正在跑的转录照旧跑完。
    if (cancelEngineJob) {
      try { if (cancelEngineJob(id)) return { ok: true }; } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    }
    return { ok: false };
  });
}

module.exports = { registerTaskQueueIpc };
