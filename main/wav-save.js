'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { checkWav } = require('./singing-output');
const { saveDefaultPath } = require('./export-dir');

async function version(file) {
  try {
    const stat = await fs.lstat(file, { bigint: true });
    if (!stat.isFile()) throw new Error('请选择普通 WAV 文件');
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// 每个令牌只允许由打开原生保存框的窗口顺序写入，渲染进程不能指定临时文件。
function registerWavSave({ ipcMain, dialog, app }) {
  const jobs = new Map();
  async function close(job) {
    jobs.delete(job.id);
    clearTimeout(job.timer);
    job.owner.removeListener('destroyed', job.cancel);
    job.owner.removeListener('did-start-navigation', job.navigate);
    if (job.file) await job.file.close().catch(() => {});
    if (job.stage) await fs.unlink(job.stage).catch(() => {});
  }
  function arm(job) {
    clearTimeout(job.timer);
    job.timer = setTimeout(job.cancel, 120000);
    job.timer.unref();
  }
  async function begin(owner, { name, size }) {
    if (!Number.isSafeInteger(size) || size <= 44 || size > 0xffffffff + 8) throw new Error('WAV 文件大小无效');
    const result = await dialog.showSaveDialog({
      title: '保存 WAV',
      defaultPath: saveDefaultPath(app, path, path.basename(String(name || 'mix.wav'))),
      filters: [{ name: 'WAV 音频', extensions: ['wav'] }],
    });
    if (result.canceled || !result.filePath || owner.isDestroyed()) return { ok: false, canceled: true };
    const dest = result.filePath;
    if (path.extname(dest).toLowerCase() !== '.wav') throw new Error('请使用 .wav 扩展名');
    const original = await version(dest);
    const id = randomUUID();
    const stage = path.join(path.dirname(dest), '.mix-' + id + '.tmp');
    const file = await fs.open(stage, 'wx');
    const job = { id, owner, size, dest, stage, file, original, written: 0 };
    job.cancel = () => {
      job.canceled = true;
      if (!job.busy) void close(job);
    };
    job.navigate = (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) job.cancel();
    };
    if (owner.isDestroyed()) {
      await file.close();
      await fs.unlink(stage);
      return { ok: false, canceled: true };
    }
    jobs.set(id, job);
    owner.once('destroyed', job.cancel);
    owner.on('did-start-navigation', job.navigate);
    arm(job);
    return { ok: true, id };
  }
  ipcMain.handle('file:saveWavBlock', async ({ sender }, msg = {}) => {
    let job;
    try {
      if (msg.op === 'begin') return await begin(sender, msg);
      const item = jobs.get(msg.id);
      if (!item || item.owner !== sender || item.busy) throw new Error('保存请求无效');
      job = item;
      job.busy = true;
      clearTimeout(job.timer);
      if (msg.op === 'cancel') {
        await close(job);
        return { ok: false, canceled: true };
      }
      if (msg.op === 'write') {
        const data = msg.bytes;
        if (!(data instanceof Uint8Array) || !data.length || data.length > 1024 * 1024 ||
            msg.offset !== job.written || job.written + data.length > job.size) throw new Error('WAV 分块不完整');
        let at = 0;
        while (at < data.length) {
          const { bytesWritten } = await job.file.write(data, at, data.length - at, job.written);
          if (!bytesWritten || job.canceled) throw new Error('写入已中断');
          job.written += bytesWritten;
          at += bytesWritten;
        }
        job.busy = false;
        arm(job);
        return { ok: true };
      }
      if (msg.op !== 'finish' || job.written !== job.size) throw new Error('WAV 分块不完整');
      await job.file.sync();
      await job.file.close();
      job.file = null;
      await checkWav(job.stage);
      if (job.original !== await version(job.dest)) throw new Error('目标文件已变化，请重新保存');
      if (job.canceled) throw new Error('写入已中断');
      await fs.rename(job.stage, job.dest);
      job.stage = null;
      await close(job);
      return { ok: true, path: job.dest };
    } catch (err) {
      if (job) await close(job);
      return { ok: false, error: String(err.message || err) };
    }
  });
}

module.exports = { registerWavSave };
