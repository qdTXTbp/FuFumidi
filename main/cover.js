// ============================================================
// 翻唱工作流（主进程）：一首歌 → 分离 → 变声 → 混音 → 成品
// ------------------------------------------------------------
// 引擎侧只有一份实现：engine/engine_cover.py（CLI 与界面走同一条路，
// 分离又复用「音频处理」面板同一个入口 music2midi.py separate）。
//
// 音色只有一条通道：**导入的 RVC 模型**（engine/engine_rvc.py convert）。
// 旧的两条（GPT-SoVITS 逐句参考重合成、DiffSinger 声库接 RVC）已删除 ——
// RVC 直接把原唱人声换成目标音色，旋律/节奏/咬字本来就来自原唱，
// 不需要歌词也不需要音符表（扒谱环节整段去掉）。
//
// 可使用用户导入或从固定清单单独下载的 RVC 模型。社区角色目录只供检索。
// ============================================================
'use strict';

const Paths = require('./paths');
const RVC = require('./rvc');
const { engineIssue } = require('./engine-issue');
const { registerCoverDraftIpc, segmentPlan, validModel } = require('./cover-draft');

function registerCoverIpc({ ipcMain, BrowserWindow, path, fs, dialog, shell, spawnEngine, modelsService,
                            engineEnv, readSettings, center }) {
  //: 当前运行中的翻唱任务（同一时刻只允许一个：它会占满 CPU/GPU）
  let current = null;
  let seq = 0;
  registerCoverDraftIpc({ ipcMain, BrowserWindow, fs, dialog });

  function send(win, payload) {
    if (win && !win.isDestroyed()) win.webContents.send('cover:progress', payload);
  }

  function hasFile(p) { try { return !!p && fs.statSync(p).isFile(); } catch (e) { return false; } }

  /* ---------------- 音色 = 导入的 RVC 模型 ---------------- */
  function rvcSingers() {
    return RVC.list().filter((m) => m.engine === 'rvc').map((m) => ({
      kind: 'rvc', id: m.id, name: m.name, dir: m.dir,
      ready: m.ready, note: RVC.noteLabel(m), arch: RVC.archLabel(m),
      f0: m.f0 !== false, hasIndex: !!m.files?.index,
      sr: m.sr || 0, lang: m.lang || '', work: m.work || '',
    }));
  }

  /* ---------------- IPC ---------------- */

  ipcMain.handle('cover:env', async () => {
    return { ok: true, dataRoot: Paths.dataRoot(), modelsRoot: Paths.modelsDir(),
      rvcRoot: RVC.rvcRoot(), singers: rvcSingers().length };
  });

  ipcMain.handle('cover:singers', async () => {
    try { return { ok: true, rvc: rvcSingers() }; }
    catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // 选源音频（主进程 dialog 才能拿到真实路径；渲染进程的 File 对象拿不到）
  ipcMain.handle('cover:pickAudio', async (evt) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    const r = await dialog.showOpenDialog(win, {
      title: '选择要翻唱的歌曲',
      properties: ['openFile'],
      filters: [{ name: '音频', extensions: ['flac', 'wav', 'mp3', 'm4a', 'aac', 'ogg', 'opus'] },
                { name: '全部文件', extensions: ['*'] }],
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return { ok: true, path: r.filePaths[0] };
  });

  ipcMain.handle('cover:pickDir', async (evt, purpose) => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    const r = await dialog.showOpenDialog(win, {
      title: purpose === 'rvcAssets' ? '选择包含 hubert_base 的 RVC 推理资源目录' : '选择输出目录',
      properties: purpose === 'rvcAssets' ? ['openDirectory'] : ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return { ok: true, path: r.filePaths[0] };
  });

  ipcMain.handle('cover:cancel', async (_evt, id) => {
    if (!current || (id != null && current.id !== id) || current.aborted) return { ok: true, canceled: false };
    current.cancel();
    return { ok: true, canceled: true };
  });

  ipcMain.handle('cover:open', async (evt, p) => {
    try {
      // This action reveals a local result folder. Never launch a file or URL
      // taken from a restored version.
      if (typeof p !== 'string' || !path.isAbsolute(p) || /^[\\/]{2}/.test(p) ||
          (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(p)) ||
          !(await fs.promises.lstat(p)).isDirectory()) return { ok: false };
      const error = await shell.openPath(path.normalize(p));
      return error ? { ok: false, error } : { ok: true };
    }
    catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  ipcMain.handle('cover:run', async (evt, opts) => {
    const o = opts || {};
    if (current) return { ok: false, error: '已有一个翻唱任务在跑，先取消它' };
    if (!hasFile(o.audio)) return { ok: false, error: '请先选择源音频' };
    const singer = o.singer || {};
    const separate = o.separateOnly === true;
    if (separate && (!o.sepModel?.id || o.sepMode === 'off' || o.vocals || o.instrumental ||
        o.previewStart !== undefined || o.segments !== undefined)) {
      return { ok: false, error: '请选择分离模型' };
    }
    if (o.previewSeconds !== undefined && o.previewStart === undefined) return { ok: false, error: '请设置试听起点' };
    if (!separate && !validModel(singer.id)) return { ok: false, error: '请选择一个导入的翻唱模型' };
    if (o.rvcAssets && (typeof o.rvcAssets !== 'string' || !path.isAbsolute(o.rvcAssets) ||
        !hasFile(path.join(o.rvcAssets, 'hubert_base', 'config.json')))) {
      return { ok: false, error: '未找到 HuBERT 配置，请重新选择包含 hubert_base 的推理资源目录' };
    }
    if (!o.outdir) return { ok: false, error: '请选择输出目录' };
    try { fs.mkdirSync(o.outdir, { recursive: true }); }
    catch (e) { return { ok: false, error: '输出目录不可写：' + (e && e.message) }; }

    const win = BrowserWindow.fromWebContents(evt.sender);
    const id = 'cover' + (++seq);
    // Correlate progress sent before the invoke reply, including while queued.
    const requestId = typeof o.requestId === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(o.requestId) ? o.requestId : '';
    const progress = data => send(win, { id, ...(requestId ? { requestId } : {}), ...data });
    // ★ 子命令必须在前：engine_cover.py 是 `{analyze,convert,mix,all}` 子命令式 CLI，
    //   少了这个 all，argparse 会把音频路径当成子命令名直接报错
    const args = separate
      ? ['analyze', o.audio, '--outdir', o.outdir, '--save-stems']
      : ['all', o.audio, '--outdir', o.outdir, '--rvc-model', String(singer.id)];
    if (o.name) args.push('--name', String(o.name));
    for (const [value, flag, min, max] of [
      [o.previewStart, '--preview-start', 0, 86400],
      [o.previewSeconds, '--preview-seconds', 0.1, 15],
      [o.voiceMix, '--voice-mix', 0, 1],
      [o.reverbWet, '--reverb-wet', 0, 0.6],
      [o.backingDb, '--backing-db', -24, 12],
      [o.vocalPan, '--vocal-pan', -1, 1],
      [o.ceilingDb, '--ceiling-db', -12, -0.5],
      [o.compression, '--compression', 0, 1],
    ]) {
      if (value === undefined) continue;
      if (!Number.isFinite(value) || value < min || value > max) {
        return { ok: false, error: '翻唱参数超出范围 ' + flag };
      }
      args.push(flag, String(value));
    }
    if (o.doubling === true) args.push('--doubling');
    if (o.autoLevel === false) args.push('--no-auto-level');
    if (o.segments !== undefined) {
      if (!Array.isArray(o.segments) || !o.segments.length || o.segments.length > 48) {
        return { ok: false, error: '翻唱分段数量无效' };
      }
      try { args.push('--segments', JSON.stringify(segmentPlan(o.segments))); }
      catch (error) { return { ok: false, error: error.message }; }
    }
    // ---- RVC 参数（常用 + 高级，全部走引擎，界面不自己实现任何 DSP）。
    // ---- 人声分离：**可选**，由用户自主决定 ----
    //   · o.sepMode === 'off'            → 不分离，整曲直接变声（--no-separate）
    //   · o.sepModel.id（已下载的模型）  → 解析成 ckpt/config/arch 三元组显式下发
    //   · 两者都没有                     → 引擎走默认模型兜底（找不到会明确报错）
    if (o.vocals || o.instrumental) {
      if (!hasFile(o.vocals) || !hasFile(o.instrumental) || path.resolve(o.vocals) === path.resolve(o.instrumental)) {
        return { ok: false, error: '请重新选择分离后的人声和伴奏' };
      }
      args.push('--vocals', o.vocals, '--instrumental', o.instrumental);
    } else if (o.sepMode === 'off') {
      args.push('--no-separate');
    } else if (o.sepModel && o.sepModel.id) {
      const res = modelsService && modelsService.resolveSeparateModel
        ? modelsService.resolveSeparateModel(String(o.sepModel.id)) : null;
      if (!res) return { ok: false, error: '未知的分离模型：' + o.sepModel.id };
      if (res.exists === false) return { ok: false, error: res.error || ('分离模型未下载：' + o.sepModel.id) };
      args.push('--sep-model', res.modelPath);
      if (res.configPath) args.push('--sep-config', res.configPath);
      if (res.arch) args.push('--sep-arch', res.arch);
    } else if (typeof o.sepModel === 'string' && o.sepModel) {
      args.push('--sep-model', o.sepModel);
      if (o.sepConfig) args.push('--sep-config', String(o.sepConfig));
      if (o.sepArch) args.push('--sep-arch', String(o.sepArch));
    }

    // 注意：filter-radius 是**老版 RVC** 的参数，当前上游已不存在，别加回来
    // （上游没有的参数就不给旋钮 —— 加了个点了没反应的比不加更糟）。
    const num = (v, d) => (v == null || v === '' ? d : Number(v));
    if (!Number.isInteger(num(o.transpose, 0)) || Math.abs(num(o.transpose, 0)) > 24 ||
        (o.f0Method && !['rmvpe', 'pm'].includes(o.f0Method)) ||
        [[o.indexRate, 0, 1], [o.rmsMixRate, 0, 1], [o.protect, 0, 0.5], [o.chunkSec, 5, 600]]
          .some(([value, min, max]) => {
            const n = num(value, min);
            return !Number.isFinite(n) || n < min || n > max;
          })) return { ok: false, error: '翻唱音色参数无效' };
    args.push('--transpose', String(num(o.transpose, 0)));
    if (o.f0Method) args.push('--f0-method', String(o.f0Method));
    args.push('--index-rate', String(num(o.indexRate, 0.3)));
    args.push('--rms-mix-rate', String(num(o.rmsMixRate, 0.25)));
    args.push('--protect', String(num(o.protect, 0.33)));
    args.push('--chunk-sec', String(num(o.chunkSec, 60)));
    args.push('--device', o.device || 'auto');
    if (o.clarityDb != null) args.push('--clarity-db', String(o.clarityDb));
    if (o.noResume) args.push('--no-resume');
    progress({ phase: 'start', percent: 0, text: '开始…', done: false });
    const logs = [];
    const env = engineEnv({});
    if (o.rvcAssets) env.FUFUMIDI_RVC_ASSETS = o.rvcAssets;
    const job = { id, child: null, aborted: false, outdir: o.outdir };
    let ticket;
    const abort = () => {
      job.aborted = true;
      if (ticket?.cancelWaiting()) return;
      if (job.child?.killTree) job.child.killTree();
      else job.child?.kill();
    };
    const task = center?.register({ kind: 'cover', title: (separate ? '分离：' : o.previewStart === undefined ? '翻唱：' : '翻唱试听：') + path.basename(o.audio),
      cancelable: true, onCancel: abort });
    job.cancel = () => { if (!task || !task.cancel()?.ok) abort(); };
    current = job;
    const fail = msg => {
      if (current !== job) return;
      current = null;
      ticket?.release();
      const issue = job.aborted ? undefined : engineIssue(msg);
      if (!job.aborted) task?.fail(String(msg), issue);
      progress({ percent: 0, text: String(msg), done: true, aborted: job.aborted, ok: false, error: String(msg), issue });
    };
    try {
      ticket = center?.requestInference?.('cover',task);
      if (ticket?.queued) {
        task?.progress(0, '等待推理资源');
        progress({ percent: 0, text: '等待推理资源', done: false });
      }
      if ((ticket && !(await ticket.ready)) || job.aborted) {
        fail('已取消');
        return { ok: true, id };
      }
      task?.progress(0, '准备推理');
      if (!separate) {
        const ids = o.segments ? o.segments
          .filter(r => o.previewStart === undefined ||
            (r.end > o.previewStart && r.start < o.previewStart + (o.previewSeconds ?? 15)))
          .flatMap(r => [r.model, r.harmony]) : [singer.id];
        env.FUFUMIDI_RVC_PINS = JSON.stringify(RVC.downloadPins(ids));
      }
      job.child = spawnEngine(args, {
        script: 'engine_cover.py',
        timeoutMs: 6 * 60 * 60 * 1000,
        env,
        onProgress: (p) => {
          if (current !== job || job.aborted) return;
          const pct = Number(p && p.percent);
          const text = (p && (p.stage || '')) + ((p && p.part) ? (' ' + p.part + '/' + (p.parts || '?')) : '');
          if (Number.isFinite(pct) && pct >= 0) task?.progress(pct / 100, text);
          progress({ percent: isFinite(pct) ? pct : -1, text, stage: (p && p.stage) || '', done: false });
        },
        onLog: (line) => {
          if (current !== job || job.aborted) return;
          task?.log(line);
          logs.push(line);
          if (logs.length > 400) logs.shift();
          progress({ percent: -1, log: line, done: false });
        },
        onError: fail,
        onDone: (code, info) => {
          if (current !== job) return;
          const aborted = job.aborted;
          current = null;
          ticket?.release();
          const result = (info && info.result) || null;
          const ok = !aborted && code === 0 && result?.ok && (separate
            ? result.stage === 'analyze' && hasFile(result.vocals) && hasFile(result.instrumental)
            : hasFile(result.out));
          const error = ok ? '' : (result?.error || info?.err?.slice(-600) || ('退出码 ' + code));
          const issue = ok || aborted ? undefined : engineIssue(error);
          if (ok) {
            const meta = result.info || {};
            const execution = meta.device && !meta.rvc_reused ? {
              engine: 'RVC', device: String(meta.device),
              requested: meta.requested_device || undefined,
              fallback: meta.rvc_fallback || null,
            } : undefined;
            task?.done({ path: separate ? result.vocals : result.out, execution });
          } else if (!aborted) task?.fail(error, issue);
          progress({ percent: ok ? 100 : 0, done: true, ok, code, aborted,
            result, error, issue,
            logs: logs.slice(-80) });
        },
      });
    } catch (error) {
      fail(error);
      return { ok: false, error: String(error) };
    }
    return { ok: true, id };
  });

  return { rvcSingers };
}

module.exports = { registerCoverIpc };
