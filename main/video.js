// ============================================================
// 主进程视频服务：编码流落盘 + ffmpeg 封装 MP4
//
// 渲染进程把编码后的视频流**边产边写**到临时文件（video:exportBegin/Write/Abort/End），
// 主进程只负责落盘与封装。这样长片不再把整段视频堆在内存里（10 分钟 4K 约 1.2 GB），
// 也让「导出时长」不再需要人为设上限。
//
// 编码由渲染进程的 WebCodecs VideoEncoder 完成（优先硬件 —— 本机 4K 走 NVENC，每帧约 1 ms
// 提交耗时）；因此这里视频是 **stream copy**，不再用 libx264 重编码一遍 ——
// 旧链路「录 VP9 → 解码 → x264 重编码」是整机满载的主要来源之一。
// ============================================================
'use strict';
const Paths = require('./paths');
const { randomUUID } = require('crypto');
const { verifyVideoTiming } = require('./video-timing');
const { exportDefaultDir } = require('./export-dir');
const { localAudioInput } = require('./video-local-audio');
const { validPath } = require('./audio-probe');

function registerVideoIpc({ ipcMain, dialog, BrowserWindow, app, path, fs, runEngineInline, parsePyJson, getAudioLibrary }) {
  /** 导出视频的默认文件名 —— **用歌曲名**（渲染进程把曲名一起传过来）。
   *
   *  主进程必须自己再洗一遍：曲名里可能有 Windows 非法字符（反斜杠、斜杠、冒号、星号、问号、
   *  引号、尖括号、竖线）与控制字符，直接拼进 defaultPath 会让保存对话框拿到非法路径
   *  （实测表现为对话框弹不出来或路径被截断）。规则与 main/library.js 的 safeBase 一致：
   *  去扩展名 → 非法字符换 _ → 去首尾的点与空格 → 超长截断。
   *  另外挡掉 Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）—— 这类名字建不出文件。
   *  曲名为空时退回原来的 FuFumidi-video。 */
  function safeVideoBase(name) {
    let base = String(name || '').replace(/\.(mid|midi|kar|rmi)$/i, '');
    base = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');
    if (!base) return 'FuFumidi-video';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) base = '_' + base;
    return base.length > 100 ? base.slice(0, 100) : base;
  }

  // ---- 导出流：渲染进程边编码边写，主进程只落盘 ----
  // id → { path, fd, bytes, container }。异常退出留下的孤儿流由下次 begin 清理。
  const STREAMS = new Map();
  // IPC 已完成结构化克隆。按视图范围写入，避免再复制整段音轨或编码块。
  function byteView(data) {
    return ArrayBuffer.isView(data)
      ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      : Buffer.from(data);
  }
  function tmpDirOf() {
    const d = path.join(Paths.tempDir(), 'fufumidi-video');
    fs.mkdirSync(d, { recursive: true });
    return d;
  }
  function dropStream(id, removeFile) {
    const st = STREAMS.get(id);
    if (!st) return;
    try { if (st.fd != null) fs.closeSync(st.fd); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    if (removeFile) { try { fs.unlinkSync(st.path); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } }
    STREAMS.delete(id);
  }
  /** 清掉临时目录里的陈旧产物。
   *  崩溃、强杀、导出中途刷新页面都不会走到 abort，半成品会留在盘上；
   *  历史上 video:transcode 的 .webm/.wav 也会落在这个目录（实测见 122 MB 残留）。
   *  按修改时间扫一遍即可 —— 正在导出的文件一直在写，mtime 是新的，不会被误删。 */
  function sweepStale(maxAgeMs) {
    try {
      const dir = tmpDirOf();
      const now = Date.now();
      const active = new Set([...STREAMS.values()].flatMap(st => [st.path, st.wav]));
      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        if (active.has(p) || !/^(?:v[a-z0-9]+\.(?:h264|mjpeg|webm)|[0-9a-f-]{36}\.(?:webm|wav))$/.test(name)) continue;
        try { if (now - fs.statSync(p).mtimeMs > maxAgeMs) fs.unlinkSync(p); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      }
    } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  }

  ipcMain.handle('video:exportBegin', async (_e, opts) => {
    try {
      sweepStale(6 * 3600 * 1000);   // 6 小时前的残留一律清掉
      // 只保留最近 4 条：异常退出留下的孤儿流不该无限堆积占临时空间
      const ids = [...STREAMS.keys()].filter(id => !STREAMS.get(id).controller);
      while (STREAMS.size > 3 && ids.length) dropStream(ids.shift(), true);
      if (STREAMS.size > 3) return { ok: false, error: '视频导出任务繁忙' };
      const id = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const container = ['webm','mjpeg'].includes(opts?.container) ? opts.container : 'h264';
      const p = path.join(tmpDirOf(), id + '.' + container);
      const fd = fs.openSync(p, 'wx');
      STREAMS.set(id, { path: p, fd, bytes: 0, container });
      return { ok: true, id, container, path: p };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  ipcMain.handle('video:exportWrite', async (_e, opts) => {
    const st = STREAMS.get(opts && opts.id);
    if (!st || st.controller) return { ok: false, error: 'stream-not-found' };
    try {
      const buf = byteView(opts.data);
      // 同步追加：调用方 await 本方法即形成背压，编码快于写盘时不会把内存顶爆
      let written = 0;
      while (written < buf.length) {
        const count = fs.writeSync(st.fd, buf, written, buf.length - written);
        if (!count) throw new Error('视频写入不完整');
        written += count;
      }
      st.bytes += buf.length;
      return { ok: true, bytes: st.bytes };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  ipcMain.handle('video:exportAbort', async (_e, opts) => {
    const st = STREAMS.get(opts?.id);
    // A running mux owns its input until FFmpeg exits. finishVideo's finally
    // removes it after the child's close event, including on Windows.
    if (st?.controller) st.controller.abort();
    else dropStream(opts?.id, true);
    return { ok: true };
  });

  async function finishVideo(evt, opts) {
    const st = STREAMS.get(opts && opts.id);
    if (!st || st.controller) return { ok: false, error: 'stream-not-found' };
    st.controller = new AbortController();
    const { signal } = st.controller;
    try { if (st.fd != null) fs.closeSync(st.fd); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    st.fd = null;
    const cleanup = () => { dropStream(opts.id, true); };
    let wav, staged;
    if (!st.bytes) { cleanup(); return { ok: false, error: 'empty-stream' }; }
    try {
      // targetPath 仅供自动化冒烟使用（跳过保存对话框）；界面一律不传。
      const hasLocal = opts.localAudio !== undefined;
      let out = opts.targetPath && !(hasLocal && app?.isPackaged) ? String(opts.targetPath) : '';
      if (!out) {
        const win = BrowserWindow.fromWebContents(evt.sender);
        const save = await dialog.showSaveDialog(win || undefined, {
          title: '导出视频 MP4',
          // ★ 默认文件名 = 歌曲名（opts.name 由渲染进程带上），例如「饿狼传说-张学友.mp4」
          defaultPath: path.join(exportDefaultDir(app), safeVideoBase(opts.name) + '.mp4'),
          filters: [{ name: 'MP4 视频', extensions: ['mp4'] }],
        });
        if (save.canceled || !save.filePath) return { ok: false, canceled: true };
        out = save.filePath;
      }
      signal.throwIfAborted();
      if (hasLocal) {
        if (!validPath(out) || path.extname(out).toLowerCase() !== '.mp4') throw Error('请选择本地 MP4 文件名');
        if (fs.existsSync(out)) return {ok:false,error:'请使用新的视频文件名',code:'FILE_EXISTS'};
      }
      const local = hasLocal ? await localAudioInput(getAudioLibrary?.(), opts, signal) : null;
      const audio = opts.audio && byteView(opts.audio);
      if (audio?.byteLength) {
        st.wav = wav = path.join(tmpDirOf(), randomUUID() + '.wav');
        await fs.promises.writeFile(wav, audio);
      }
      const fps = Math.max(1, Math.min(240, Number(opts.fps) || 24));
      const args = [local ? '-n' : '-y', '-hide_banner', '-loglevel', 'error'];
      if (local) {
        args.push('-protocol_whitelist', 'file,pipe');
        if (st.container === 'webm') args.push('-f', 'webm');
      }
      if (st.container === 'h264') {
        // 裸 H.264（Annex B）：渲染进程逐帧编码，时间戳严格等距。
        // ★ -r 必须放在 -i **之前**（输入侧），并且和 -framerate 一起给：
        //   Chrome 的 H.264 编码器会在 SPS 的 VUI 里写一个离谱的帧率（实测裸流被 ffprobe 读成
        //   r_frame_rate=1200000/1），ffmpeg 拿这个探测值当包时长，几十帧之后时长就塌成 1 个 tick ——
        //   实测 149 秒的 4K60 成片被封装成 **0.84 秒**：帧数是对的、时间戳全错，
        //   播放器表现就是「一秒放完 / 卡死」。输入侧显式 -r 覆盖探测值后，
        //   同一段裸流 duration 从 0.834 s 恢复成 5.000 s。
        args.push('-r', String(fps), '-f', 'h264', '-framerate', String(fps));
      }
      if (st.container === 'mjpeg') args.push('-f', 'mjpeg', '-framerate', String(fps));
      args.push('-i', st.path);
      if (local) args.push(...local.args);
      if (wav) {
        // 自定义导出范围时，音频从 startSec 偏移（-ss 置于 -i 前为输入 seek），
        // 与画面 tick = startSec+el 对齐，避免音乐从头播、画面从中段开始导致的曲速错位
        const off = opts && opts.audioOffset ? Math.max(0, Number(opts.audioOffset)) : 0;
        if (off > 0) args.push('-ss', String(off));
        args.push('-i', wav, '-map', '0:v:0', '-map', '1:a:0');
      }
      // ★ -c:v copy：视频已是 H.264（硬件编码产物），这里只封装 + 编音频，不再重编码一遍。
      //   旧链路是「VP9 录屏 → 解码 → libx264 重编码」，4K 下这一段是纯 CPU 满载。
      args.push('-c:v', st.container === 'h264' ? 'copy' : 'libx264', '-pix_fmt', 'yuv420p');
      // MediaRecorder 按实际捕获时刻给帧打时间戳。转码时按选定帧率取样，
      // 保持音画时钟一致，不改变 WebCodecs 直封的逐帧时间戳。
      if (st.container === 'webm') args.push('-vf', 'fps=fps=' + fps + ':start_time=0');
      if (wav) args.push('-c:a', 'aac');
      // ★ 用 -t 按精确时长收尾，**不要用 -shortest**：裸 H.264 输入的包没有时间戳，
      //   ffmpeg 判定视频长度是 0，-shortest 会把整条音轨当成「比视频长」而全部丢掉
      //   （实测输出只剩一条视频流）。渲染进程知道确切时长（帧数 / 帧率），直接给它。
      const dur = Number(opts.duration);
      if (isFinite(dur) && dur > 0) args.push('-t', dur.toFixed(6));
      else args.push('-shortest');
      staged = path.join(path.dirname(out), '.' + randomUUID() + '.mp4');
      args.push('-movflags', '+faststart', staged);
      if (local) {
        await local.mux(args);
      } else {
        const code =
          'import json, subprocess\n' +
          'import imageio_ffmpeg\n' +
          'ff = imageio_ffmpeg.get_ffmpeg_exe()\n' +
          'r = subprocess.run([ff] + ' + JSON.stringify(args) +
          ', capture_output=True)\n' +
          "print(json.dumps({'ok': r.returncode == 0, 'err': (r.stderr or b'').decode('utf-8', 'replace')[-300:]}))";
        const rr = await runEngineInline(code);
        const d = parsePyJson(rr.out);
        if (!d?.ok) return { ok: false, error: d?.err || (rr.out || 'ffmpeg failed').slice(-300) };
      }
      signal.throwIfAborted();
      const timing = verifyVideoTiming(staged, { audio: !!(wav || local), duration: dur, fps, exact: !!local });
      if (local || opts.saveCopy === true) {
        // The stage is in the destination directory. Publish atomically on
        // filesystems with hardlinks, avoiding a second 4K-sized copy.
        // Even if another process creates "out" during mux, never replace it.
        try {
          if (local) {
            try { await fs.promises.link(staged, out); }
            catch (e) {
              if (!['EPERM','EINVAL','ENOTSUP','EOPNOTSUPP','ENOSYS','EXDEV'].includes(e.code)) throw e;
              signal.throwIfAborted();
              await fs.promises.copyFile(staged, out, fs.constants.COPYFILE_EXCL);
            }
          } else {
            await fs.promises.copyFile(staged, out, fs.constants.COPYFILE_EXCL);
          }
        }
        catch (e) {
          if (e.code === 'EEXIST') return {ok:false,error:'请使用新的视频文件名',code:'FILE_EXISTS'};
          throw e;
        }
      } else {
        await fs.promises.rename(staged, out);
        staged = null;
      }
      return { ok: true, path: out, ...timing, copy: st.container === 'h264' };
    } catch (e) {
      if (signal.aborted) return {ok:false,canceled:true};
      return { ok: false, error: String(e?.message || e) };
    } finally {
      cleanup();
      for (const file of [wav, staged]) if (file) await fs.promises.unlink(file).catch(() => {});
    }
  }
  ipcMain.handle('video:exportEnd', finishVideo);

  // 旧版整段 WebM 也走相同的写入、时间轴检查和清理流程。
  ipcMain.handle('video:transcode', async (evt, opts) => {
    if (!opts?.data) return { ok: false, error: 'empty' };
    const id = randomUUID();
    const webm = path.join(tmpDirOf(), id + '.webm');
    try {
      const bytes = byteView(opts.data);
      await fs.promises.writeFile(webm, bytes);
      STREAMS.set(id, { path: webm, fd: null, bytes: bytes.length, container: 'webm' });
      return await finishVideo(evt, { ...opts, id, targetPath: undefined });
    } catch (e) {
      await fs.promises.unlink(webm).catch(() => {});
      return { ok: false, error: String(e?.message || e) };
    }
  });
}

module.exports = { registerVideoIpc };
