'use strict';

// A draft references local audio. It never chooses an output directory, a
// runtime or executable model path. V2 adds bounded audio references only.
const path = require('node:path');
const EXT = '.fufucover';
const MAX_BYTES = 256 * 1024;
const FORMAT = 'FuFumidi.Cover';
const INVALID = '翻唱草稿无效';
const SLOTS = ['audio', 'preVocals', 'preInst'];
const LIMITS = {
  transpose: [-24, 24], indexRate: [0, 1], rmsMixRate: [0, 1], protect: [0, 0.5],
  chunkSec: [5, 600], previewStart: [0, 86400], reverbWet: [0, 0.6],
  backingDb: [-24, 12], vocalPan: [-1, 1], ceilingDb: [-12, -0.5], compression: [0, 1],
};

function validModel(id) {
  return typeof id === 'string' && id.length <= 100 && !/[\\/:\x00-\x1f]/.test(id)
    && !!id.replace(/[ .]/g, '');
}

function segmentPlan(rows) {
  if (!Array.isArray(rows) || rows.length > 48) throw new Error('翻唱分段数量无效');
  const plan = rows.map(row => {
    if (!row || !validModel(row.model) || (row.harmony !== undefined && row.harmony !== '' &&
        (!validModel(row.harmony) || row.harmony === row.model)) ||
        (row.harmonyDb !== undefined && (!Number.isFinite(row.harmonyDb) || row.harmonyDb < -24 || row.harmonyDb > 0)) ||
        !Number.isFinite(row.start) || !Number.isFinite(row.end) || row.start < 0 ||
        row.end > 86400 || row.end - row.start < 0.25 - 1e-8 ||
        !Number.isInteger(row.transpose) || Math.abs(row.transpose) > 24) {
      throw new Error('请检查分段时间、音色和变调');
    }
    return { start: row.start, end: row.end, transpose: row.transpose, model: row.model, harmony: row.harmony || '',
      ...(row.harmonyDb === undefined ? {} : { harmonyDb: row.harmonyDb }) };
  });
  plan.sort((a, b) => a.start - b.start);
  if (plan.some((row, i) => i && row.start < plan[i - 1].end)) throw new Error('翻唱区间不能重叠');
  return plan;
}

function isLocal(file) {
  if (typeof file !== 'string' || file.length > 4096 || /[\0-\x1f]/.test(file)
      || !path.isAbsolute(file) || /^[\\/]{2}/.test(file)) return false;
  return process.platform !== 'win32' || (/^[a-z]:[\\/]/i.test(file) && !file.slice(2).includes(':'));
}

function audioPath(file) {
  if (!isLocal(file) || file.split(/[\\/]/).some(part =>
      part === '.' || part === '..' || /[ .]$/.test(part) ||
      /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(\.|$)/i.test(part)) ||
      /[\u202a-\u202e\u2066-\u2069]/.test(file) || !/\.(wav|flac|m4a|aac|mp3|ogg|opus|aif|aiff|wma|mp4|webm|mka|caf|au|alac|ape|wv|m4b)$/i.test(file)) {
    throw new Error(INVALID);
  }
  return path.normalize(file);
}

const fileKey = file => process.platform === 'win32' ? file.toLowerCase() : file;

const RESULTS = ['out', 'dry', 'vocals', 'instrumental'];
const validStamp = s => typeof s === 'string' && s.length <= 180 && /^(?:-|[0-9./-]+)$/.test(s);

function cleanVersions(raw) {
  if (!raw || !['full','preview'].includes(raw.selected) || !Array.isArray(raw.source) ||
      raw.source.length > 3 || raw.source.some(stamp => !validStamp(stamp))) throw new Error(INVALID);
  const versions = { selected: raw.selected, index: raw.index, source: raw.source.slice() };
  const seen = new Set();
  for (const key of ['full', 'preview']) {
    if (!Array.isArray(raw[key]) || raw[key].length > 12) throw new Error(INVALID);
    versions[key] = raw[key].map(row => {
      if (!row || typeof row.linked !== 'boolean' ||
          (key === 'full' ? row.start !== null : !Number.isFinite(row.start) || row.start < 0 || row.start > 86400) ||
          !Number.isFinite(row.seconds) || row.seconds < 0 || row.seconds > 86400 ||
          typeof row.singer !== 'string' || row.singer.length > 255 || /[\x00-\x1f]/.test(row.singer) ||
          !Number.isInteger(row.transpose) || Math.abs(row.transpose) > 24 ||
          !['rmvpe','pm',''].includes(row.f0Method)) throw new Error(INVALID);
      const take = { start: row.start, seconds: row.seconds, singer: row.singer,
        transpose: row.transpose, f0Method: row.f0Method, linked: row.linked, stamps: {} };
      for (const field of RESULTS) {
        if (field !== 'out' && (row[field] === undefined || row[field] === '')) continue;
        const file = audioPath(row[field]);
        if ((field === 'out' || field === 'dry') && !/\.wav$/i.test(file)) throw new Error(INVALID);
        take[field] = file;
        const stamp = row.stamps?.[field];
        if (stamp !== undefined) {
          if (!validStamp(stamp)) throw new Error(INVALID);
          take.stamps[field] = stamp;
        }
      }
      const outputKey = fileKey(take.out);
      if (seen.has(outputKey)) throw new Error(INVALID);
      seen.add(outputKey);
      return take;
    });
  }
  if (!Number.isInteger(raw.index) || !versions[raw.selected][raw.index]) throw new Error(INVALID);
  return versions;
}

// Never follow junctions/symlinks supplied in a draft, including ancestors.
// Validate before preview or revealing a folder. Missing items stay relinkable.
async function localAudioStamp(io, file) {
  const root = path.parse(file).root;
  let dir = root;
  for (const part of file.slice(root.length).split(path.sep)) {
    dir = path.join(dir, part);
    const stat = await io.lstat(dir).catch(() => null);
    if (!stat) return '';
    if (stat.isSymbolicLink()) throw new Error(INVALID);
    if (dir === file) return stat.isFile() && stat.size > 0
      ? [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/') : '';
    if (!stat.isDirectory()) return '';
  }
  return '';
}

async function inspectVersions(io, versions, saving) {
  const stamps = new Map();
  for (const take of [...versions.full, ...versions.preview]) {
    const missing = [];
    for (const field of RESULTS) {
      const file = take[field];
      if (!file) continue;
      if (!stamps.has(file)) stamps.set(file, await localAudioStamp(io, file));
      const stamp = stamps.get(file);
      if (saving && !take.stamps[field]) take.stamps[field] = stamp || '-';
      if (!stamp || stamp !== take.stamps[field]) missing.push(field);
    }
    if (!saving && missing.length) take.missing = missing;
  }
}

function cleanDraft(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || raw.name.length > 255 ||
      (raw.name && (/[<>:"/\\|?*\x00-\x1f]|[ .]$/.test(raw.name) ||
        /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(\.|$)/i.test(raw.name))) ||
      (raw.singerId !== '' && !validModel(raw.singerId)) ||
      (raw.selectedSepId !== null && raw.selectedSepId !== '' && !validModel(raw.selectedSepId)) ||
      !['rmvpe', 'pm'].includes(raw.f0Method) || ![0, 1.5, 2, 2.5, 3].includes(raw.clarityDb) ||
      typeof raw.doubling !== 'boolean' || typeof raw.autoLevel !== 'boolean' ||
      !Number.isInteger(raw.transpose)) throw new Error(INVALID);
  const draft = {
    audio: audioPath(raw.audio), preVocals: '', preInst: '', name: raw.name,
    singerId: raw.singerId, selectedSepId: raw.selectedSepId, segments: segmentPlan(raw.segments),
    f0Method: raw.f0Method, clarityDb: raw.clarityDb, doubling: raw.doubling, autoLevel: raw.autoLevel,
  };
  if (raw.preVocals !== '' || raw.preInst !== '') {
    draft.preVocals = audioPath(raw.preVocals);
    draft.preInst = audioPath(raw.preInst);
    if (fileKey(draft.preVocals) === fileKey(draft.preInst)) throw new Error(INVALID);
  }
  // Omit extensions missing from a previous version when reopening that draft.
  for (const [field, low, high] of [['previewSeconds', .1, 15], ['voiceMix', 0, 1]]) {
    if (raw[field] === undefined) continue;
    if (!Number.isFinite(raw[field]) || raw[field] < low || raw[field] > high) throw new Error(INVALID);
    draft[field] = raw[field];
  }
  for (const [field, [low, high]] of Object.entries(LIMITS)) {
    const value = raw[field];
    if (!Number.isFinite(value) || value < low || value > high) throw new Error(INVALID);
    draft[field] = value;
  }
  return draft;
}

function registerCoverDraftIpc({ ipcMain, BrowserWindow, fs, dialog }) {
  const io = fs.promises;
  const filters = [{ name: 'FuFumidi Cover', extensions: [EXT.slice(1)] }];
  const owner = evt => BrowserWindow.fromWebContents(evt.sender);
  const invalid = { ok: false, error: INVALID };
  const canceled = { ok: false, canceled: true };

  ipcMain.handle('cover:draftSave', async (evt, opts) => {
    let draft;
    try {
      draft = cleanDraft(opts?.draft);
      if (opts.draft.versions !== undefined) {
        draft.versions = cleanVersions(opts.draft.versions);
        await inspectVersions(io, draft.versions, true);
      }
    } catch { return invalid; }
    const bytes = Buffer.from(JSON.stringify({ format: FORMAT, version: draft.versions ? 2 : 1, draft }, null, 2), 'utf8');
    if (bytes.length > MAX_BYTES) return invalid;
    try {
      const r = await dialog.showSaveDialog(owner(evt), {
        filters, defaultPath: (draft.name || 'Cover') + EXT,
      });
      if (r.canceled || !r.filePath) return canceled;
      const filePath = path.extname(r.filePath) ? r.filePath : r.filePath + EXT;
      if (!isLocal(filePath) || path.extname(filePath).toLowerCase() !== EXT) return invalid;
      if (typeof opts.currentPath === 'string' && opts.currentPath &&
          fileKey(path.normalize(opts.currentPath)) === fileKey(path.normalize(filePath))) {
        return { ok: false, error: '请为翻唱草稿选择新文件名' };
      }
      // Exclusive create also protects other drafts and hard-linked originals.
      const handle = await io.open(filePath, 'wx', 0o600);
      try {
        try { await handle.writeFile(bytes); await handle.sync(); }
        finally { await handle.close(); }
      } catch (error) {
        await io.unlink(filePath).catch(() => {}); // best effort after a failed write
        throw error;
      }
      return { ok: true, filePath };
    } catch (error) {
      return { ok: false, error: error.code === 'EEXIST' ? '请为翻唱草稿选择新文件名' : '翻唱草稿保存失败' };
    }
  });

  ipcMain.handle('cover:draftOpen', async evt => {
    try {
      const r = await dialog.showOpenDialog(owner(evt), { filters, properties: ['openFile'] });
      const filePath = r.filePaths?.[0];
      if (r.canceled || !filePath) return canceled;
      if (!isLocal(filePath) || path.extname(filePath).toLowerCase() !== EXT ||
          !(await io.lstat(filePath)).isFile()) return invalid;
      const handle = await io.open(filePath, 'r');
      let data;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || !stat.size || stat.size > MAX_BYTES) return invalid;
        data = Buffer.alloc(stat.size);
        const { bytesRead } = await handle.read(data, 0, data.length, 0);
        if (bytesRead !== data.length) return invalid;
      } finally { await handle.close(); }
      const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
      if (payload?.format !== FORMAT || ![1,2].includes(payload.version)) return invalid;
      const draft = cleanDraft(payload.draft);
      if (payload.version === 2) {
        draft.versions = cleanVersions(payload.draft.versions);
        await inspectVersions(io, draft.versions, false);
      }
      const missing = [];
      for (const slot of SLOTS) {
        if (!draft[slot]) continue;
        if (!await localAudioStamp(io, draft[slot])) missing.push(slot);
      }
      return { ok: true, filePath, draft, missing };
    } catch { return invalid; }
  });
}

module.exports = { registerCoverDraftIpc, segmentPlan, validModel };
