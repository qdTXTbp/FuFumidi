import { regionSnapshot } from './cover_regions.js';

// 仅保留音色推理参数，输入、输出、分段和设备均属于当前任务。
export const DEFAULT_PROFILE = Object.freeze({
  transpose: 0, f0Method: 'rmvpe', indexRate: 0.3, rmsMixRate: 0.25, protect: 0.33, chunkSec: 60,
});

// Keep the selected key, model, retrieval strength, harmony, dry/wet ratio,
// backing gain and peak ceiling. Those are deliberate production choices.
export function vocalStyle(style, backing, retrieval) {
  const natural = style === 'natural';
  if (!natural && style !== 'clear') return null;
  return {
    rmsMixRate: natural ? .15 : .3,
    ...(retrieval ? {protect:natural ? .17 : .22} : {}),
    ...(backing ? {clarityDb:natural ? 1.5 : 2.5,
      reverbWet:natural ? .07 : .04, compression:natural ? .65 : .8, doubling:false} : {}),
  };
}

// In upstream RVC "protect" crossfades retrieved features with the
// pre-index features using the pitch mask. Without both, it has no effect.
export function protectsConsonants(voices, indexRate) {
  return indexRate > 0 && voices.some(v => v.f0 !== false && v.hasIndex !== false);
}

export function voiceProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { transpose, f0Method, indexRate, rmsMixRate, protect, chunkSec } = raw;
  const range = (n, min, max) => Number.isFinite(n) && min <= n && n <= max;
  if (!Number.isInteger(transpose) || Math.abs(transpose) > 24
      || !['rmvpe', 'pm'].includes(f0Method)
      || !range(indexRate, 0, 1) || !range(rmsMixRate, 0, 1)
      || !range(protect, 0, 0.5) || !range(chunkSec, 5, 600)) return null;
  return { transpose, f0Method, indexRate, rmsMixRate, protect, chunkSec };
}

// Older versions offered two methods the bundled pipeline never implemented.
// Migrate the algorithm only. Keep the original storage until a user change.
export function restoreVoiceProfile(raw) {
  if (['harvest', 'crepe'].includes(raw?.f0Method)) {
    const p = voiceProfile({ ...raw, f0Method: DEFAULT_PROFILE.f0Method });
    return p && { ...p, migrated: true };
  }
  return voiceProfile(raw);
}

export function restoreCoverModels(saved, singers, separators) {
  // 模型已删除时等待用户重新选择，不能静默切换其他歌手或整曲变声。
  const voice = saved?.singerId;
  const sep = saved?.selectedSepId;
  const missingVoice = !!voice && !singers.some(s => s.id === voice && s.ready);
  const missingSep = !!sep && !separators.some(s => s.id === sep);
  const first = singers.find(s => s.ready && s.f0 === true) || singers.find(s => s.ready);
  return {
    singerId: missingVoice ? '' : voice || first?.id || '',
    selectedSepId: missingSep ? null : sep || '',
  };
}

// File drafts are references, independent from local preferences and model
// presets. Never rehydrate device settings, output directories or prior takes.
export const DRAFT_MIX_KEYS = ['reverbWet','backingDb','vocalPan','ceilingDb','compression','doubling','autoLevel'];
const sourceKeys = ['audio','preVocals','preInst'];
export function coverDraft(raw) {
  const profile = voiceProfile(raw);
  if (!profile) return null;
  const {audio, preVocals, preInst, name, singerId, selectedSepId, previewStart, clarityDb} = raw;
  const text = (s, n) => typeof s === 'string' && s.length <= n && !/[\x00-\x1f]/.test(s);
  if (!audio || !sourceKeys.every(k => text(raw[k], 32767)) || !!preVocals !== !!preInst ||
      (preVocals && preVocals === preInst) || !text(name, 255) || !text(singerId, 100) ||
      (selectedSepId !== null && !text(selectedSepId, 100))) return null;
  const range = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  if ((raw.voiceMix !== undefined && !range(raw.voiceMix, 0, 1)) ||
      (raw.previewSeconds !== undefined && !range(raw.previewSeconds, .1, 15)) ||
      !range(previewStart, 0, 86400) || ![0,1.5,2,2.5,3].includes(clarityDb) ||
      !range(raw.reverbWet, 0, .6) || !range(raw.backingDb, -24, 12) ||
      !range(raw.vocalPan, -1, 1) || !range(raw.ceilingDb, -12, -.5) ||
      !range(raw.compression, 0, 1) || typeof raw.doubling !== 'boolean' ||
      typeof raw.autoLevel !== 'boolean') return null;
  const segments = regionSnapshot(raw.segments, 86400);
  if (!segments) return null;
  return { audio, preVocals, preInst, name, singerId, selectedSepId, previewStart,
    ...(raw.voiceMix !== undefined ? { voiceMix: raw.voiceMix } : {}),
    ...(raw.previewSeconds !== undefined ? { previewSeconds: raw.previewSeconds } : {}),
    clarityDb, segments, ...profile, ...Object.fromEntries(DRAFT_MIX_KEYS.map(k => [k,raw[k]])) };
}

// Pre-separated imports sometimes use the vocal file itself as the source.
// Resolve identical references together, but never merge both stems.
export function relinkCoverSource(sources, field, path, missing) {
  if (!sourceKeys.includes(field) || !sources[field] || !path) return null;
  const linked = sourceKeys.filter(k => sources[k].toLowerCase() === sources[field].toLowerCase());
  const next = Object.fromEntries(sourceKeys.map(k => [k,linked.includes(k) ? path : sources[k]]));
  if (next.preVocals && next.preVocals.toLowerCase() === next.preInst.toLowerCase()) return null;
  return { ...next, missing: missing.filter(k => !linked.includes(k)) };
}
