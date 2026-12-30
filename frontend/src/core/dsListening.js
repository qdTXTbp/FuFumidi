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

// A session belongs to the live singer store, outside its serializable state.
// Switching panels may unmount the trial without losing prior revealed ratings.
const sessions=new WeakMap();
export const MAX_LISTENING_EXCERPTS=64;
export function listeningSession(owner){
  if(!sessions.has(owner))sessions.set(owner,createListeningSession());
  return sessions.get(owner);
}

function pairKey(banks){
  if(!Array.isArray(banks)||banks.length!==2)return null;
  const paths=banks.map(bank=>bankPathKey(typeof bank==='string'?bank:bank?.dir));
  if(paths.some(path=>!path||path.length>32768)||paths[0]===paths[1])return null;
  return JSON.stringify(paths); // Order matters. The key never enters the report.
}

function publicName(bank){
  const label=typeof bank.name==='string'?bank.name.trim():'';
  return label&&!/[\\/:\x00-\x1f]/.test(label)&&label!==bank.dir?label.slice(0,128):null;
}

// Never spread the trial request, a take, an engine response or a bank into
// an exported row. A directory-derived fallback is not a public bank label.
function publicExcerpt(report){
  return {
    measuredAt:report.measuredAt,coverage:report.coverage.slice(),
    language:typeof report.language==='string'&&/^[a-z]{2,3}(?:[-_][a-z0-9]{1,8})?$/i.test(report.language)?report.language:null,
    steps:Number.isSafeInteger(report.steps)?report.steps:null,
    noteCount:report.noteCount,startBeat:report.startBeat,seconds:report.seconds,
    takes:report.takes.map(take=>({
      take:take.take,candidate:take.candidate,
      renderElapsedMs:Number.isFinite(take.renderElapsedMs)&&take.renderElapsedMs>=0?take.renderElapsedMs:null,
      device:typeof take.device==='string'&&/^(?:auto|cpu|cuda|gpu|dml|directml|mps)(?::\d{1,2})?$/i.test(take.device)?take.device:null,
      manual:Object.fromEntries(Object.keys(trialFields).map(k=>[k,take.manual[k]])),
    })),
  };
}

export function createListeningSession(){
  const groups=new Map(),sources=new WeakMap();
  let nextSource=0,count=0,pending=null;
  function begin({banks,project,track,excerpt,meta,plan}){
    pending=null;
    const lane=typeof track?.id==='string'&&track.id.length<=256?track.id:'';
    const key=pairKey(banks),notes=excerpt?.notes,owner=lane&&project?project:track;
    const order=Array.isArray(plan)?plan.map(take=>take?.candidate):null;
    if(!key||!owner||typeof owner!=='object'||!Array.isArray(notes)||!notes.length||notes.length>300||
       meta?.authorized!==true||meta.noteCount!==notes.length||meta.startBeat!==excerpt.start||
       !Number.isFinite(meta.startBeat)||meta.startBeat<0||meta.seconds!==excerpt.seconds||
       !Number.isFinite(meta.seconds)||meta.seconds<=0||meta.seconds>20+1e-6||
       !Array.isArray(meta.coverage)||!order||order.length!==2||!order.includes(1)||!order.includes(2)||
       !plan.every(take=>bankPathKey(take.request?.voicebank)===bankPathKey(banks[take.candidate-1]?.dir))){
      throw Error('试听片段已变化，请重新选择');
    }
    const end=notes.reduce((last,n)=>Math.max(last,n.startBeat+n.durBeat),meta.startBeat);
    if(!Number.isFinite(end)||end<=meta.startBeat)throw Error('试听片段已变化，请重新选择');
    if(!sources.has(owner))sources.set(owner,++nextSource);
    const source=sources.get(owner);
    const token=Symbol();
    pending={token,key,source,lane,end,order,names:banks.map(publicName),
      meta:{authorized:true,coverage:Object.keys(trialCoverage).filter(k=>meta.coverage.includes(k)),
        language:typeof meta.language==='string'&&meta.language.length<=16?meta.language:null,
        steps:Number.isSafeInteger(meta.steps)?meta.steps:null,noteCount:notes.length,startBeat:meta.startBeat,seconds:meta.seconds}};
    return token;
  }
  function cancel(token){if(pending?.token===token)pending=null;}
  function reveal(token,takes){
    if(!pending||pending.token!==token||!Array.isArray(takes)||takes.length!==2||
       !takes.every((take,i)=>take?.heard===true&&take.candidate===pending.order[i]&&take.values))return null;
    const measured=listeningReport(pending.meta,takes);
    if(!measured)return null;
    const {key,source,lane,end,names}=pending;
    pending=null; // A repeated click or stale async completion cannot count twice.
    const row=publicExcerpt(measured);
    const report={schema:measured.schema,evaluation:measured.evaluation,heldOutConfirmed:true,
      ...row,takes:row.takes.map(take=>({...take,name:names[take.candidate-1]}))};
    const group=groups.get(key)||{names,rows:[]};
    // Only independent excerpts contribute. Adjacent half-open ranges are OK.
    if(group.rows.some(row=>row.source===source&&row.lane===lane&&row.start<end&&report.startBeat<row.end))
      return {report,status:'overlap'};
    if(count>=MAX_LISTENING_EXCERPTS)return {report,status:'full'};
    group.rows.push({source,lane,start:report.startBeat,end,report:publicExcerpt(report)});
    groups.set(key,group);count++;
    return {report,status:'added'};
  }
  function summary(banks){
    const group=groups.get(pairKey(banks));
    if(!group)return null;
    const excerpts=group.rows.map(row=>publicExcerpt(row.report));
    const coverageCounts=Object.fromEntries(Object.keys(trialCoverage).map(k=>
      [k,excerpts.filter(r=>r.coverage.includes(k)).length]));
    const candidates=[1,2].map(candidate=>{
      // Blind A/B order can reverse on every excerpt. Count blanks by the
      // original candidate number; a recorded zero is still a measurement.
      const manual=excerpts.map(r=>r.takes.find(t=>t.candidate===candidate).manual);
      const unmeasured=Object.fromEntries(Object.keys(trialFields).map(k=>
        [k,manual.filter(row=>row[k]===null).length]));
      return {candidate,name:group.names[candidate-1],unmeasured};
    });
    return {
      schema:'fufumidi.ds-listening-group/1',evaluation:'manual',heldOutConfirmed:true,
      excerptCount:excerpts.length,coverageCounts,
      covered:Object.keys(coverageCounts).filter(k=>coverageCounts[k]>0),
      unmeasured:Object.keys(coverageCounts).filter(k=>coverageCounts[k]===0),
      candidates,excerpts,
    };
  }
  function clear(banks){
    const key=pairKey(banks),group=groups.get(key);
    if(!group)return false;
    count-=group.rows.length;
    return groups.delete(key);
  }
  return {begin,cancel,reveal,summary,clear};
}
