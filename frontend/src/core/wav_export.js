// 每块上限 1 MiB。编码一块、确认写入、再申请下一块。
const BLOCK = 1024 * 1024;

function header(channels, rate, size) {
  if (!Number.isSafeInteger(size) || size <= 0 || size + 36 > 0xffffffff) throw new RangeError('WAV 文件大小无效');
  const bytes = new Uint8Array(44);
  const view = new DataView(bytes.buffer);
  const text = (offset, s) => { for (let i = 0; i < s.length; i++) bytes[offset + i] = s.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, 36 + size, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, size, true);
  return bytes;
}

// Interleave-free mono capture. Keep the take in chunks for retries without allocating another full buffer.
export function capturedWav(chunks, rate) {
  const size = chunks.reduce((n,chunk) => n + chunk.length * 2,0);
  const start = header(1,rate,size);
  return { size:size + 44, *blocks() {
    yield start;
    for (const chunk of chunks) {
      const bytes = new Uint8Array(chunk.length*2);
      const data = new DataView(bytes.buffer);
      for (let i=0;i<chunk.length;i++) {
        const v = Math.max(-1,Math.min(1,chunk[i]));
        data.setInt16(i*2, v < 0 ? v*32768 : v*32767,true);
      }
      yield bytes;
    }
  } };
}

export function wavSource(audio) {
  if (audio instanceof Uint8Array) {
    return { size: audio.length, *blocks() {
      // 不能传子视图，否则结构化克隆仍会复制完整的底层缓冲。
      for (let p = 0; p < audio.length; p += BLOCK) yield new Uint8Array(audio.subarray(p, p + BLOCK));
    } };
  }
  const channels = Math.min(2, audio.numberOfChannels);
  const frames = audio.length;
  const size = frames * channels * 2;
  const start = header(channels, audio.sampleRate, size);
  return { size: size + 44, *blocks() {
    yield start;
    const samples = Array.from({length: channels}, (_, c) => audio.getChannelData(c));
    const span = BLOCK / (2 * channels);
    for (let p = 0; p < frames; p += span) {
      const end = Math.min(frames, p + span);
      const bytes = new Uint8Array((end - p) * channels * 2);
      const data = new DataView(bytes.buffer);
      let pos = 0;
      for (let i = p; i < end; i++) {
        for (let c = 0; c < channels; c++) {
          const x = samples[c][i];
          if (!Number.isFinite(x)) throw new Error('渲染音频无效，请重新渲染');
          const v = Math.max(-1, Math.min(1, x));
          data.setInt16(pos, v < 0 ? v * 32768 : v * 32767, true);
          pos += 2;
        }
      }
      yield bytes;
    }
  } };
}

export async function saveWavBlocks(send, name, source, progress) {
  const begin = await send({ op: 'begin', name, size: source.size });
  if (!begin?.ok || !begin.id) return begin;
  const id = begin.id;
  let offset = 0, finished = false;
  try {
    for (const bytes of source.blocks()) {
      const result = await send({ op: 'write', id, offset, bytes });
      if (!result?.ok) return result;
      offset += bytes.byteLength;
      progress?.(offset / source.size);
    }
    const result = await send({ op: 'finish', id });
    finished = true;
    return result;
  } finally {
    if (!finished) {
      try { await send({ op: 'cancel', id }); } catch (_) { /* 窗口关闭也会清理 */ }
    }
  }
}
