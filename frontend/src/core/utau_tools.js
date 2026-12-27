// 共享的乐句缓存编码和工程采样音名规范化。
/** 预留静音的单声道 PCM16 WAV，乐句缓存可直接写入第 44 字节起的数据区。 */
export function allocateWav16(n, sr) {
  const bytesPerSample = 2;
  const dataSize = n * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const dv = new DataView(buf);
  const writeStr = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF'); dv.setUint32(4, 36 + dataSize, true); writeStr(8, 'WAVE');
  writeStr(12, 'fmt '); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * bytesPerSample, true);
  dv.setUint16(32, bytesPerSample, true); dv.setUint16(34, 16, true);
  writeStr(36, 'data'); dv.setUint32(40, dataSize, true);
  return new Uint8Array(buf);
}

/** Float32 单声道（-1..1）→ PCM16 WAV 的 Uint8Array。 */
export function encodeWav16(mono, sr) {
  const bytes = allocateWav16(mono.length, sr);
  const dv = new DataView(bytes.buffer);
  for (let i = 0; i < mono.length; i++) {
    const v = Math.max(-1, Math.min(1, mono[i]));
    dv.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return bytes;
}

/** 歌声工程保留样本的录制音高。 */
export const DEFAULT_SAMPLE_NOTE = 'C4';

/** C4 / G#4 / Bb3 / F♯5 这类音名才算合法 */
export function isValidSampleNote(v) {
  return typeof v === 'string' && /^[A-Ga-g][#b♯♭]?-?\d{1,2}$/.test(v.trim());
}

/** 非法值（老工程里存着 'a'）一律落回 C4 —— 否则渲染会以"无法解析音名"整体失败 */
export function normalizeSampleNote(v) {
  const s = String(v == null ? '' : v).trim();
  return isValidSampleNote(s) ? s : DEFAULT_SAMPLE_NOTE;
}
