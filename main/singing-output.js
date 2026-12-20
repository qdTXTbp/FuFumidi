'use strict';

// 歌声引擎只交付本次请求的 WAV。大文件按需回传，分轨直接在目标卷发布。
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

async function checkWav(file, voice = false) {
  const fail = () => { throw new Error('渲染音频无效，请重新渲染'); };
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const buf = Buffer.alloc(40);
    const read = async (position, count) => {
      if ((await handle.read(buf, 0, count, position)).bytesRead !== count) fail();
    };
    const tag = offset => buf.toString('ascii', offset, offset + 4);
    await read(0, 12);
    const end = buf.readUInt32LE(4) + 8;
    if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || end > size) fail();
    let frameBytes = 0;
    for (let at = 12; at + 8 <= end;) {
      await read(at, 8);
      const name = tag(0), length = buf.readUInt32LE(4);
      at += 8;
      if (at + length > end) fail();
      if (name === 'fmt ') {
        if (length < 16) fail();
        await read(at, Math.min(length, 40));
        let format = buf.readUInt16LE(0);
        if (format === 65534 && length >= 40 && !voice) format = buf.readUInt16LE(24);
        const channels = buf.readUInt16LE(2), bits = buf.readUInt16LE(14);
        if (!channels || !buf.readUInt32LE(4) ||
            !(format === 1 && [8, 16, 24, 32].includes(bits) || format === 3 && bits === 32)) fail();
        if (voice && (channels !== 1 || bits !== 16)) fail();
        frameBytes = channels * bits / 8;
        if (buf.readUInt16LE(12) !== frameBytes) fail();
      } else if (name === 'data') {
        if (!frameBytes || !length || length % frameBytes) fail();
        return;
      }
      at += length + (length & 1);
    }
    fail();
  } finally {
    await handle.close();
  }
}

async function publishStem(destination, produce) {
  if (path.extname(destination).toLowerCase() !== '.wav') throw new Error('分轨导出需要 WAV 文件名');
  const dir = path.dirname(destination);
  const { name, ext } = path.parse(destination);
  await fs.mkdir(dir, { recursive: true });
  const staged = path.join(dir, '.stem-' + randomUUID() + '.wav');
  try {
    await produce(staged);
    await checkWav(staged);
    // 文件系统决定目标是否已占用，避免两个窗口同时导出时相互覆盖。
    for (let i = 1; i <= 10000; i++) {
      const candidate = i === 1 ? destination : path.join(dir, name + ' (' + i + ')' + ext);
      try {
        try {
          await fs.link(staged, candidate);
        } catch (err) {
          if (!['EPERM', 'ENOTSUP', 'ENOSYS', 'EINVAL', 'EXDEV'].includes(err.code)) throw err;
          await fs.copyFile(staged, candidate, constants.COPYFILE_EXCL);
        }
        return candidate;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
    }
    throw new Error('同名分轨过多，请更换目录');
  } finally {
    await fs.unlink(staged).catch(() => { /* 未写入或文件已被清理 */ });
  }
}

async function deliverVoice(result, out, outPath, meta) {
  if (!result.out || path.resolve(result.out) !== path.resolve(out) ||
      !(await fs.lstat(out)).isFile()) throw new Error('渲染文件无效');
  await checkWav(out, true);
  if (outPath) {
    const savedTo = await publishStem(outPath, temp => fs.copyFile(out, temp, constants.COPYFILE_EXCL));
    return { ok: true, ...meta, savedTo };
  }
  const bytes = await fs.readFile(out);
  return { ok: true, ...meta, bytes, phonemeTiming: result.phoneme_timing || [] };
}

module.exports = { checkWav, deliverVoice, publishStem };
