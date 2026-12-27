// Dataset preparation runs locally on user-selected recordings. Neither the
// recordings nor their labels are sent to the trainer by this application.
const RATE = 44100;
export const MAX_AUDIO_BYTES = 256 * 1024 ** 2;

export function trainerUrl(port) {
  if (!['string', 'number'].includes(typeof port) || !/^\d{4,5}$/.test(String(port))) return '';
  const num = Number(port);
  return Number.isInteger(num) && num >= 1024 && num <= 65535 ? 'http://127.0.0.1:' + num + '/' : '';
}

export async function pickTrainingBank(bridge, folder) {
  if (!bridge?.diffsingerImportVoicebankZip || !(folder ? bridge.pickDirectory : bridge.pickFile)) {
    throw Error('桌面版不可用');
  }
  const path = folder
    ? await bridge.pickDirectory()
    : await bridge.pickFile({ filters: [{ name: 'DiffSinger', extensions: ['zip', 'oudep'] }] });
  if (!path) return null;
  if (!folder && !/\.(zip|oudep)$/i.test(path)) throw Error('导入失败');
  const result = await bridge.diffsingerImportVoicebankZip(path);
  if (result?.canceled) return null;
  if (!result?.ok || !result.dir || !['voicebank', 'vocoder'].includes(result.kind)) {
    throw Error(result?.error || '导入失败');
  }
  return result;
}

export function readyTrainingBank(bank) {
  return !!(bank?.ok && bank.dir && bank.hasAcoustic && bank.hasDur && bank.vocoder);
}

export function trainingPlan(settings, clips) {
  const { project, experiment, name, author, maxUpdates, saveInterval, memory, checkpoint } = settings;
  for (const key of [project, experiment]) {
    if (typeof key !== 'string' || !/^[\p{L}\p{N}_-]{1,64}$/u.test(key) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(key)) throw Error('项目或实验名称无效');
  }
  if ([name, author].some(value => typeof value !== 'string' || value.length > 80)) throw Error('项目或实验名称无效');
  if (!Number.isInteger(maxUpdates) || maxUpdates < 1 || maxUpdates > 10000000 ||
      !Number.isInteger(saveInterval) || saveInterval < 1 || saveInterval > maxUpdates ||
      !Number.isInteger(checkpoint) || checkpoint < 0 || checkpoint > maxUpdates) throw Error('请检查步数设置');
  if (!['6g_safe', '6g_balanced', 'custom'].includes(memory)) throw Error('请检查显存设置');
  return {
    format: 'fufumidi.singer-prep/1', engine: 'diffsinger', project, experiment, singer: { name, author },
    training: { max_updates: maxUpdates, save_interval: saveInterval, memory, checkpoint },
    dataset: clips.map(c => ({ stem: c.stem, seconds: c.frames / RATE, labeled: !!c.label.trim() })),
  };
}

// Only restore the editable settings. The dataset is a local selection, not
// a list of paths that a third-party task file can tell the app to open.
export function readTrainingPlan(text) {
  let saved;
  try { saved = JSON.parse(text); } catch { throw Error('导入失败'); }
  if (saved?.format !== 'fufumidi.singer-prep/1' || !saved.training || !saved.singer ||
      (saved.engine !== undefined && saved.engine !== 'diffsinger')) throw Error('导入失败');
  const settings = {
    project: saved.project, experiment: saved.experiment, name: saved.singer.name, author: saved.singer.author,
    maxUpdates: saved.training.max_updates, saveInterval: saved.training.save_interval,
    memory: saved.training.memory, checkpoint: saved.training.checkpoint,
  };
  trainingPlan(settings, []);
  return settings;
}

const frame = Math.round(RATE * .02);
export function sliceVoice(pcm, split = true, threshold = -40) {
  const gate = 10 ** (threshold / 20);
  if (pcm.length < frame * 5) return [];
  let first = -1, last = 0;
  const cuts = [];
  function flush() {
    if (first >= 0 && last - first >= frame * 5) {
      cuts.push([Math.max(0, first - frame * 5), Math.min(pcm.length, last + frame * 6)]);
    }
    first = -1;
  }
  for (let pos = 0; pos < pcm.length; pos += frame) {
    const end = Math.min(pos + frame, pcm.length);
    let power = 0;
    for (let i = pos; i < end; i++) power += pcm[i] * pcm[i];
    if (power > gate * gate * (end - pos)) {
      if (first < 0) first = pos;
      last = end;
    } else if (split && first >= 0 && end - last >= .36 * RATE) flush();
  }
  flush();
  return !split && cuts.length ? [[0, pcm.length]] : cuts;
}

function wavBuffer(pcm) {
  const bytes = new Uint8Array(44 + pcm.length * 2);
  const dv = new DataView(bytes.buffer);
  const put = (i, s) => bytes.set(new TextEncoder().encode(s), i);
  put(0, 'RIFF');
  dv.setUint32(4, bytes.length - 8, true);
  put(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, RATE, true);
  dv.setUint32(28, RATE * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  put(36, 'data');
  dv.setUint32(40, bytes.length - 44, true);
  for (let i = 0; i < pcm.length; i++) {
    dv.setInt16(44 + 2 * i, Math.round(32767 * Math.min(1, Math.max(-1, pcm[i]))), true);
  }
  return bytes;
}

export async function prepareDataset(files, { split, threshold }, progress = () => {}, signal = {}) {
  const inputs = Array.from(files);
  const key = f => f.name.replace(/\.[^.]+$/, '').normalize().toLowerCase();
  const audio = inputs.filter(f => /\.(wav|mp3|ogg|flac|m4a)$/i.test(f.name));
  if (!audio.length) throw Error('请选择干声音频');
  const labels = new Map();
  for (const f of inputs.filter(f => /\.lab$/i.test(f.name))) {
    if (signal.aborted) return null;
    if (f.size > 65536 || labels.has(key(f))) throw Error('标注过长或重名');
    const label = (await f.text()).trim();
    if (/[\u0000\ufffd]/.test(label)) throw Error('LAB 请使用 UTF-8');
    labels.set(key(f), label);
  }
  const keys = new Set(audio.map(key));
  if (audio.length !== keys.size) throw Error('音频文件重名');
  if ([...labels.keys()].some(k => !keys.has(k))) throw Error('标注缺少同名音频');
  const decoder = new OfflineAudioContext(1, 1, RATE);
  const clips = [];
  const silent = [];
  let bytes = 0;
  for (let i = 0; i < audio.length; i++) {
    const f = audio[i];
    if (signal.aborted) return null;
    progress(i + 1, audio.length);
    if (f.size > MAX_AUDIO_BYTES) throw Error('请分批导入音频');
    let buffer;
    try { buffer = await decoder.decodeAudioData(await f.arrayBuffer()); }
    catch { throw Error(f.name + ' · ' + '音频解码失败'); }
    if (signal.aborted) return null;
    if (bytes + buffer.length * 2 > MAX_AUDIO_BYTES) throw Error('请分批导入音频');
    const pcm = new Float32Array(buffer.length);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const samples = buffer.getChannelData(c);
      for (let k = 0; k < samples.length; k++) pcm[k] += samples[k] / buffer.numberOfChannels;
    }
    const label = labels.get(key(f));
    // Never split a labeled recording: doing so would silently put one
    // transcription on more than one unrelated clip.
    const chunks = sliceVoice(pcm, split && label === undefined, threshold);
    if (!chunks.length) silent.push(f.name);
    for (const [a,b] of chunks) {
      if (clips.length >= 8000) throw Error('请分批导入音频');
      const wav = wavBuffer(pcm.subarray(a,b));
      bytes += wav.length;
      clips.push({
        stem: 'voice_' + String(clips.length + 1).padStart(5,'0'), source: f.name,
        frames: b-a, label: label || '', wav,
      });
    }
  }
  return { clips, silent };
}

const crcTable = Uint32Array.from({ length: 256 }, (_, x) => {
  for (let k = 0; k < 8; k++) x = x & 1 ? (x >>> 1) ^ 0xedb88320 : x >>> 1;
  return x >>> 0;
});

// UTF-8, ZIP_STORED with a fixed date: no server, no absolute paths, and
// source filenames never leave the data preparation screen.
export function datasetZip(plan, clips) {
  const utf8 = new TextEncoder();
  const files = [['training.json', utf8.encode(JSON.stringify(plan, null, 2))]];
  const seen = new Set();
  for (const c of clips) {
    if (!/^voice_\d{5}$/.test(c.stem) || seen.has(c.stem)) throw Error('文件名无效');
    seen.add(c.stem);
    files.push(['audio/' + c.stem + '.wav', c.wav]);
    if (c.label.trim()) files.push(['audio/' + c.stem + '.lab', utf8.encode(c.label.trim())]);
  }
  const archive = files.map(([file, data]) => ({ path: utf8.encode(file), data }));
  const size = archive.reduce((n, row) => n + row.data.length + 76 + row.path.length*2, 22);
  if (size > MAX_AUDIO_BYTES || files.length > 65535) throw Error('请分批导入音频');
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let pos = 0;
  const u16 = n => { view.setUint16(pos, n, true); pos += 2; };
  const u32 = n => { view.setUint32(pos, n, true); pos += 4; };
  const copy = b => { out.set(b, pos); pos += b.length; };
  const head = r => {
    u16(20); u16(0x800); u16(0); u16(0); u16(33); u32(r.crc);
    u32(r.data.length); u32(r.data.length); u16(r.path.length); u16(0);
  };
  for (const r of archive) {
    let crc = -1;
    for (let i = 0; i < r.data.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ r.data[i]) & 255];
    r.crc = ~crc;
    r.offset = pos;
    u32(0x04034b50); head(r); copy(r.path); copy(r.data);
  }
  const directory = pos;
  for (const r of archive) {
    u32(0x02014b50); u16(20); head(r);
    u16(0); u16(0); u16(0); u32(0); u32(r.offset); copy(r.path);
  }
  const len = pos-directory;
  u32(0x06054b50); u16(0); u16(0); u16(files.length); u16(files.length); u32(len); u32(directory); u16(0);
  return out;
}
