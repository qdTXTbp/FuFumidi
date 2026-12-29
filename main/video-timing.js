'use strict';
const fs = require('fs');

function assertVideoSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      width%2 || height%2 || Math.max(width,height)>1920 || Math.min(width,height)>1080) {
    throw Object.assign(Error('视频分辨率超出范围，最高支持 1080P'), {code:'VIDEO_RESOLUTION'});
  }
}

// 仅处理本应用生成的非分片 MP4。跳过 mdat，不把整段视频载入内存。
function verifyVideoTiming(file, { audio, duration, fps, exact = false, width, height }) {
  const fd = fs.openSync(file, 'r');
  try {
    const bytes = fs.fstatSync(fd).size;
    const invalid = () => { throw new Error('MP4 轨道信息无效'); };
    function read(box, offset, length) {
      const pos = box.start + offset;
      if (pos + length > box.end) invalid();
      const data = Buffer.alloc(length);
      if (fs.readSync(fd, data, 0, length, pos) !== length) invalid();
      return data;
    }
    function boxes(parent) {
      const result = [];
      for (let pos = parent.start; pos < parent.end;) {
        const head = read(parent, pos - parent.start, 8);
        let size = head.readUInt32BE(0);
        let header = 8;
        if (size === 1) {
          size = Number(read(parent, pos - parent.start + 8, 8).readBigUInt64BE());
          header = 16;
        } else if (!size) size = parent.end - pos;
        if (size < header || pos + size > parent.end || result.length >= 4096) invalid();
        result.push({ type: head.toString('ascii', 4), start: pos + header, end: pos + size });
        pos += size;
      }
      return result;
    }
    function find(list, type) { return list.find(b => b.type === type) || invalid(); }
    function wide(box) {
      const version = read(box, 0, 1)[0];
      if (version > 1) invalid();
      return version === 1;
    }
    const root = boxes({ start: 0, end: bytes });
    const data = find(root, 'mdat');
    if (data.start === data.end) invalid();
    const movie = boxes(find(root, 'moov'));
    const mvhd = find(movie, 'mvhd');
    const scale = read(mvhd, wide(mvhd) ? 20 : 12, 4).readUInt32BE();
    if (!scale) invalid();
    const tracks = {};
    for (const track of movie.filter(b => b.type === 'trak')) {
      const parts = boxes(track);
      const media = boxes(find(parts, 'mdia'));
      const handler = find(media, 'hdlr');
      const kind = read(handler, 8, 4).toString('ascii');
      if (kind !== 'vide' && kind !== 'soun') continue;
      const tk = find(parts, 'tkhd');
      if (kind === 'vide') {
        // Display size (16.16 fixed point) and each encoded sample entry must
        // independently fit the limit, even for legacy streams without a size.
        const display = read(tk, wide(tk) ? 88 : 76, 8);
        const w = display.readUInt32BE() / 65536, h = display.readUInt32BE(4) / 65536;
        assertVideoSize(w,h);
        if ((width !== undefined || height !== undefined) && (width !== w || height !== h)) {
          throw Object.assign(Error('视频尺寸与导出设置不一致'), {code:'VIDEO_RESOLUTION'});
        }
        const table = boxes(find(boxes(find(media, 'minf')), 'stbl'));
        const stsd = find(table, 'stsd');
        const entries = boxes({start:stsd.start+8, end:stsd.end});
        if (!entries.length || entries.length !== read(stsd,4,4).readUInt32BE()) invalid();
        for (const entry of entries) {
          const dims = read(entry,24,4);
          assertVideoSize(dims.readUInt16BE(),dims.readUInt16BE(2));
        }
        if (exact) {
          const sizes = table.find(b => b.type === 'stsz' || b.type === 'stz2') || invalid();
          const frames = read(sizes, 8, 4).readUInt32BE();
          if (frames !== Math.round(duration * fps)) throw Error('视频帧数与导出范围不一致');
        }
      }
      const length = wide(tk) ? Number(read(tk, 28, 8).readBigUInt64BE()) : read(tk, 20, 4).readUInt32BE();
      const edit = parts.find(b => b.type === 'edts');
      let delay = 0;
      if (edit) {
        const elst = find(boxes(edit), 'elst');
        if (read(elst, 4, 4).readUInt32BE()) {
          if (wide(elst)) {
            if (read(elst, 16, 8).readBigInt64BE() === -1n) delay = Number(read(elst, 8, 8).readBigUInt64BE());
          } else if (read(elst, 12, 4).readInt32BE() === -1) delay = read(elst, 8, 4).readUInt32BE();
        }
      }
      if (length <= delay) invalid();
      tracks[kind] = { start: delay / scale, end: length / scale };
    }
    if (!tracks.vide || (audio && !tracks.soun)) invalid();
    // 本地音频使用 48 kHz 的编辑列表消除 AAC 起始延迟，最多容许一帧及一个采样点的取整。
    const tolerance = exact ? 1 / fps + 1 / scale : Math.max(0.1, 2 / (Number(fps) || 24));
    const target = Number(duration) || tracks.vide.end;
    for (const track of Object.values(tracks)) {
      if (track.start > tolerance || Math.abs(track.end - target) > tolerance) {
        throw new Error('视频轨道时间偏差过大 ' + track.start.toFixed(3) + '–' + track.end.toFixed(3) + ' s / ' + target.toFixed(3) + ' s');
      }
    }
    return { bytes, tracks };
  } finally { fs.closeSync(fd); }
}

module.exports = { assertVideoSize, verifyVideoTiming };
