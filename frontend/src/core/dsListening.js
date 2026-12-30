import { phraseClock, phraseWindow } from './phrase_assist.js';
import { auditionWindow } from './singer_quality.js';
import { bankFolder, bankPathKey } from './voicebank_links.js';

export const trialCoverage = Object.freeze({
  diction:'快字', sustain:'长音', register:'跨音区', vibrato:'颤音',
  slide:'滑音', breath:'换气', rest:'休止', legato:'连音',
});
export const trialFields = Object.freeze({
  missing: ['漏字', 0, 999, 1], misread: ['错读', 0, 999, 1], cracks: ['破音', 0, 999, 1],
  cents: ['音高偏差（音分）', -2400, 2400, .1], stability: ['音色稳定性（1–5）', 1, 5, 1],
});
export const freshScores = () => Object.fromEntries(Object.keys(trialFields).map(k => [k,'']));

// Use an exact excerpt, including complete notes and its internal silences.
// Never truncate a syllable to fit the time budget or read from a different track.
export function trialExcerpt(track, selectedIds, bpm, tempoMap) {
  if (track?.kind !== 'voice' || !track.notes?.length) return { error:'先在调教编辑器中选择有歌词的歌声轨' };
  const ids = new Set(selectedIds || []);
  const notes = track.notes.filter(n => !ids.size || ids.has(n.id)).sort((a,b)=>a.startBeat-b.startBeat);
  if (!notes.length || !notes.some(n => !/^(?:|SP|AP|R|\+.*|-)$/i.test(String(n.lyric ?? '').trim()))) {
    return { error:'先在调教编辑器中选择有歌词的歌声轨' };
  }
  const start = notes[0].startBeat;
  const end = notes.reduce((max,n)=>Math.max(max,n.startBeat+n.durBeat),start);
  const clock = phraseClock(bpm, tempoMap);
  const seconds = clock(end) - clock(start);
  if (!Number.isFinite(seconds) || seconds<=0 || seconds>20+1e-6 || start<0 || notes.length>300 ||
      notes.some(n=>!Number.isFinite(n.startBeat) || !Number.isFinite(n.durBeat) || n.durBeat<=0)) {
    return { error:'请在歌声轨选择不超过 20 秒、300 个音符的片段' };
  }
  return { notes, start, seconds, selected:!!ids.size };
}

export function makeTrial(request, excerpt, banks, authorized, randomBit) {
  if (authorized !== true || excerpt?.error || !excerpt?.notes?.length || request.notes.length!==excerpt.notes.length) {
    throw Error('请先确认测试词谱授权与训练集隔离');
  }
  if (banks.length!==2 || !banks.every(v=>v?.dir) || bankPathKey(banks[0].dir)===bankPathKey(banks[1].dir)) {
    throw Error('请选择两份不同的已安装声库');
  }
  const input = auditionWindow(phraseWindow(request,excerpt.start,excerpt.seconds+1e-5), false);
  if (input.notes.length!==excerpt.notes.length) throw Error('试听片段已变化，请重新选择');
  // Both candidates use the same frozen tempo, pitch and expression controls.
  // Each bank resolves its own default speaker. Do not reuse the previous singer's speaker ID.
  const order = randomBit ? [1,0] : [0,1];
  return order.map(i=>({
    candidate:i+1, name:bankFolder(banks[i].name) || bankFolder(banks[i].dir),
    request:{...input,voicebank:banks[i].dir,params:{...input.params,speaker:''},phrasePreview:false},
  }));
}

// A blank field means unmeasured. Never interpret it as a perfect zero.
export function trialScore(values) {
  const entries = [];
  for (const [key,[,min,max,step]] of Object.entries(trialFields)) {
    const raw = values[key];
    if (raw===null || raw===undefined || (typeof raw==='string' && !raw.trim())) {
      entries.push([key,null]);
      continue;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n<min || n>max || Math.abs(n/step-Math.round(n/step))>1e-6) return null;
    entries.push([key,n]);
  }
  return entries.every(([,v])=>v===null) ? null : Object.fromEntries(entries);
}

export function listeningReport(meta, takes) {
  if (!meta?.authorized || takes.length!==2 || !takes.every(v=>v.heard && trialScore(v.values))) return null;
  const coverage = Object.keys(trialCoverage).filter(key => meta.coverage.includes(key));
  if (!coverage.length) return null;
  // Explicit allow-list. No lyrics, raw notes, voice files, full directories or engine logs in a report.
  return {
    schema:'fufumidi.ds-listening/1', measuredAt:new Date().toISOString(),
    evaluation:'manual', heldOutConfirmed:true, coverage, language:meta.language,
    noteCount:meta.noteCount, startBeat:meta.startBeat, seconds:meta.seconds, steps:meta.steps,
    takes:takes.map((take,i)=>({
      take:i===0?'A':'B', candidate:take.candidate, name:bankFolder(take.name),
      renderElapsedMs:take.elapsed, device:take.device, manual:trialScore(take.values),
    })),
  };
}
