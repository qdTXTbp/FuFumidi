import { saveWavBlocks, wavSource } from './wav_export.js';

import { phraseClock } from './tempo_clock.js';

// Session identities, not file contents. Do not keep old projects or WAVs alive.
const tokens = new WeakMap();
let sequence = 0;
function token(value) {
  if (!tokens.has(value)) tokens.set(value, ++sequence);
  return tokens.get(value);
}

export function restrictedVoiceSource(tr) {
  if (tr.noVoiceConversion) return true;
  if (tr.kind !== 'voice' || tr.engine !== 'diffsinger') return false;
  return [tr.singerName, String(tr.singer || '').split(/[\\/]/).filter(Boolean).pop()]
    .some(name => /^(?:Ria(?:DiffSinger)?(?=$|[^a-z])|狸安)/i.test(String(name || '').trim()));
}

export function projectSources(store) {
  const missing = new Set(store.missingAudio.map(row => row.trackId));
  const stale = new Set(store.staleRenderIds);
  const project = token(store.renderByTrack);
  const rows = [];
  const clock = phraseClock(store.bpm, store.tempoMap);
  for (const tr of store.tracks) {
    if (tr.kind === 'audio') {
      if (tr.noVoiceConversion || tr.emptyAudio || !tr.audio?.path || missing.has(tr.id)) continue;
      const {path, startBeat, skip, trim, fadeIn, fadeOut} = tr.audio;
      const clip = (startBeat || skip || trim || fadeIn || fadeOut) ? {
        startMs:clock(startBeat || 0)*1000, skipMs:skip, trimMs:trim, fadeIn, fadeOut, sampleRate:store.sampleRate || 0
      } : null;
      rows.push({ id: tr.id, name: tr.name, role: tr.audioRole || 'audio', path, clip,
        key: JSON.stringify([project, tr.id, path, clip]) });
    } else if (tr.kind === 'voice' && !restrictedVoiceSource(tr)) {
      const take = store.renderByTrack[tr.id];
      if (!(take instanceof Uint8Array) || !take.length || stale.has(tr.id)) continue;
      rows.push({ id: tr.id, name: tr.name, role: 'voice', take,
        key: JSON.stringify([project, tr.id, token(take)]) });
    }
  }
  return rows;
}

export function projectSelection(rows, leadId, backingId) {
  const lead = rows.find(row => row.id === leadId);
  const backing = rows.find(row => row.id === backingId);
  if (!lead || (backingId && (!backing?.path || backing === lead || backing.path === lead.path))) return null;
  return { lead, backing, keys: [lead.key, ...(backing ? [backing.key] : [])] };
}

// Keep the two stems aligned at engineering time zero. Only the selected region is
// written to the WAV sent to conversion. Track effects, pan and gain remain editable.
async function materializeSource(bridge, row) {
  const lead = row;
  if (row.clip) {
    const {SingTransport, readTrackAudio} = await import('./sing_transport.js');
    const transport = new SingTransport();
    try {
      const settings = {sampleRate:row.clip.sampleRate};
      const lane = { ...row.clip, filePath:row.path, label:row.name,
        probe: async () => (await bridge.readAudioBlock(row.path, 0, undefined, true))?.stamp,
        read:(active, stamp) => readTrackAudio(bridge, row.path, active, stamp) };
      if (await transport.load([lane],settings) !== 1) throw Error('无法读取音频');
      if (transport.durationMs / 1000 * (settings.sampleRate || transport.lanes[0].buf.sampleRate) * 8 > 512 * 1024 * 1024)
        throw Error('离线混音时长超出当前采样率的上限。');
      const rendered = await transport.renderOffline({...settings, dryStem:true});
      if (!rendered) throw Error('混音失败');
      const name = String(row.name || 'audio').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
      const saved = await saveWavBlocks(bridge.saveWavBlock, name + '-clip.wav', wavSource(rendered));
      if (saved?.canceled) return null;
      if (!saved?.ok || !saved.path) throw Error(saved?.error || '保存失败');
      return saved.path;
    } finally { transport.clear(); }
  }
  if (lead.take) {
    const name = String(lead.name || 'voice').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    const saved = await saveWavBlocks(bridge.saveWavBlock, name + '.wav', wavSource(lead.take));
    if (saved?.canceled) return null;
    if (!saved?.ok || !saved.path) throw new Error(saved?.error || '保存失败');
    return saved.path;
  }
  return row.path;
}

export async function materializeSelection(bridge, selection) {
  const {lead,backing} = selection;
  const audio = await materializeSource(bridge,lead);
  if (!audio) return null;
  const preInst = backing ? await materializeSource(bridge,backing) : '';
  if (backing && !preInst) return null;
  if (audio === preInst) throw new Error('请重新选择分离后的人声和伴奏');
  return {audio, preVocals:backing ? audio : '', preInst};
}

// Read metadata only. Unsupported formats and legacy bridges still go through
// the existing engine file checks, without reading entire tracks here.
export async function coverStamps(bridge, paths) {
  if (!bridge?.readAudioBlock) return '';
  const rows = await Promise.all([...new Set(paths.filter(Boolean))].map(async path => {
    try {
      const probe = await bridge.readAudioBlock(path, 0, undefined, true);
      return [path, probe?.stamp || ''];
    } catch { return [path, '']; }
  }));
  return JSON.stringify(rows);
}
