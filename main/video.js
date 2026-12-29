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
const { createVideoStreams, byteView, muxFile, videoFailure, ownsVideoTemp } = require('./video-streams');
const { randomUUID } = require('crypto');
const { verifyVideoTiming } = require('./video-timing');
const { exportDefaultDir } = require('./export-dir');
const { localAudioInput } = require('./video-local-audio');
const { validPath } = require('./audio-probe');

function registerVideoIpc({ ipcMain, dialog, BrowserWindow, app, path, fs, runEngineInline, parsePyJson, getAudioLibrary, taskCenter }) {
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

  const streams = createVideoStreams({ fs, path, app, taskCenter }, mux);
  ipcMain.handle('video:exportBegin', streams.begin);
  ipcMain.handle('video:exportWrite', streams.append);
  ipcMain.handle('video:exportAbort', streams.abort);
  async function mux(evt, opts, st) {
    const disk = new AbortController();
    const signal = AbortSignal.any([st.controller.signal, disk.signal]);
    let wav, wavIdentity, staged, stageFd, stageIdentity, guard, outputSpace;
    let linked = false;
    const conflict = () => ({ok:false,error:'请使用新的视频文件名',code:'FILE_EXISTS'});
    function ownsStage() {
      if (!stageIdentity) return false;
      try {
        const stat = fs.lstatSync(staged, {throwIfNoEntry:false});
        return !!stat?.isFile() && stat.dev === stageIdentity.dev && stat.ino === stageIdentity.ino &&
          (stat.nlink === 1 || (linked && stat.nlink === 2));
      } catch { return false; }
    }
    function sizeOf(file) {
      if (!file) return 0;
      try {
        const stat = fs.lstatSync(file, {throwIfNoEntry: false});
        return stat?.isFile() ? stat.size : 0;
      } catch { return 0; }
    }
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
        if (fs.existsSync(out)) return conflict();
      }
      const local = hasLocal ? await localAudioInput(getAudioLibrary?.(), opts, signal) : null;
      signal.throwIfAborted();
      const audio = opts.audio && byteView(opts.audio);
      if (audio?.byteLength) {
        const dir = streams.temp();
        const file = path.join(dir, randomUUID() + '.wav');
        const wavSpace = streams.reserve(dir, audio.byteLength, () => sizeOf(wav));
        try {
          const handle = await fs.promises.open(file, 'wx');
          st.wav = wav = file;
          try {
            wavIdentity = await handle.stat();
            await handle.writeFile(audio, { signal });
          }
          finally { await handle.close(); }
        } finally { wavSpace.release(); }
        signal.throwIfAborted();
      }
      const fps = Math.max(1, Math.min(240, Number(opts.fps) || 24));
      // FFmpeg may only truncate the exclusively reserved staging file below.
      // The selected destination is never supplied as an encoder output.
      const args = ['-y', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe'];
      if (st.container === 'webm') args.push('-f', 'webm');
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
      const audioBytes = Number.isFinite(dur) && dur > 0 && (local || wav) ? Math.ceil(dur * 32000) : 0;
      // MJPEG source frames can dwarf the encoded output. Use a 16 Mbps
      // planning ceiling in that case, with a live check for actual growth.
      const videoBytes = st.container === 'mjpeg' && Number.isFinite(dur) && dur > 0
        ? Math.min(st.bytes, Math.ceil(dur * 2e6)) : st.bytes;
      const folder = path.dirname(out);
      outputSpace = streams.reserve(folder, videoBytes + audioBytes, () => sizeOf(staged));
      st.task?.log('MP4 · FFmpeg');
      let exe;
      if (!local) {
        try { exe = await getAudioLibrary?.()?.probe?.getExe?.(); } catch {}
      }
      signal.throwIfAborted();
      // Decoder lookup may have yielded while another export filled the disk.
      outputSpace.check();
      if (fs.lstatSync(out, {throwIfNoEntry:false})) return conflict();
      staged = path.join(folder, '.' + randomUUID() + '.mp4');
      // Keep the handle open until cleanup so a deleted name cannot recycle
      // its inode and masquerade as this job's output.
      try { stageFd = fs.openSync(staged, 'wx', 0o600); }
      catch (e) {
        if (e.code === 'EEXIST') return conflict();
        throw e;
      }
      stageIdentity = fs.fstatSync(stageFd);
      args.push('-movflags', '+faststart', staged);
      const checkSources = () => {
        if (!ownsStage() || !ownsVideoTemp(fs, st.path, st.identity, st.bytes) ||
            (wav && !ownsVideoTemp(fs, wav, wavIdentity, audio.byteLength))) throw Error('视频缓存已变更');
      };
      checkSources();
      // Encoded size can differ from the estimate, especially for WebM and
      // MJPEG. Keep the reserve protected while FFmpeg owns the output file.
      guard = setInterval(() => {
        try { checkSources(); outputSpace.check(); }
        catch (e) { disk.abort(e); }
      }, 1000);
      guard.unref?.();
      if (local) {
        await local.mux(args);
      } else if (exe) {
        await muxFile(exe, args, signal);
      } else {
        const code =
          'import json, subprocess\n' +
          'import imageio_ffmpeg\n' +
          'ff = imageio_ffmpeg.get_ffmpeg_exe()\n' +
          'r = subprocess.run([ff] + ' + JSON.stringify(args) +
          ', capture_output=True)\n' +
          "print(json.dumps({'ok': r.returncode == 0, 'err': (r.stderr or b'').decode('utf-8', 'replace')[-300:]}))";
        const rr = await runEngineInline(code, undefined, undefined, signal);
        signal.throwIfAborted();
        const d = parsePyJson(rr.out);
        if (!d?.ok) throw Error(d?.err || (rr.out || 'ffmpeg failed').slice(-300));
      }
      signal.throwIfAborted();
      clearInterval(guard);
      checkSources();
      outputSpace.release();
      outputSpace = streams.reserve(folder, 0);
      const timing = verifyVideoTiming(staged, { audio: !!(wav || local), duration: dur, fps, exact: !!local,
        width: st.width, height: st.height });
      checkSources();
      // Once publication starts, a late cancel must not report a saved file as discarded.
      st.committing = true;
      st.task?.beginCommit?.();
      // Publish without replacement even if someone created the chosen file
      // during mux. A same-volume link normally avoids a second full copy.
      async function copyExclusive() {
        checkSources();
        const copySpace = streams.reserve(folder, timing.bytes, () => sizeOf(out));
        try { await fs.promises.copyFile(staged, out, fs.constants.COPYFILE_EXCL); }
        finally { copySpace.release(); }
      }
      try {
        if (local || opts.saveCopy !== true) {
          try {
            await fs.promises.link(staged, out);
            linked = true;
          } catch (e) {
            if (!['EPERM','EINVAL','ENOTSUP','EOPNOTSUPP','ENOSYS','EXDEV'].includes(e.code)) throw e;
            signal.throwIfAborted();
            await copyExclusive();
          }
        } else await copyExclusive();
      } catch (e) {
        if (e.code === 'EEXIST') return conflict();
        throw e;
      }
      return { ok: true, path: out, ...timing, copy: st.container === 'h264' };
    } catch (e) {
      if (st.controller.signal.aborted) return {ok:false,canceled:true};
      return videoFailure(disk.signal.reason || e);
    } finally {
      clearInterval(guard);
      outputSpace?.release();
      if (ownsVideoTemp(fs, wav, wavIdentity)) try { fs.unlinkSync(wav); } catch {}
      if (ownsStage()) try { fs.unlinkSync(staged); } catch {}
      if (stageFd != null) try { fs.closeSync(stageFd); } catch {}
    }
  }
  ipcMain.handle('video:exportEnd', streams.finish);

  // Keep the legacy single-blob WebM path cancellable during a large write.
  ipcMain.handle('video:transcode', async (evt, opts) => {
    if (!opts?.data) return { ok: false, error: 'empty' };
    let bytes;
    try { bytes = byteView(opts.data); } catch (e) { return videoFailure(e); }
    const start = streams.begin(evt, { container: 'webm', estimatedBytes: bytes.byteLength,
      width: opts.width, height: opts.height });
    if (!start.ok) return start;
    const chunk = 4 * 1024 ** 2;
    for (let i = 0; i < bytes.length; i += chunk) {
      const result = streams.append(evt, { id: start.id, data: bytes.subarray(i, i + chunk) });
      if (!result.ok) return result;
      if (i + chunk < bytes.length) await new Promise(resolve => setImmediate(resolve));
    }
    return streams.finish(evt, { ...opts, id: start.id, targetPath: undefined });
  });
  return streams;
}

module.exports = { registerVideoIpc };
