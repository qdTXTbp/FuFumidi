import {createTimeMap} from '../media-library/alignment.js';
import {beatNumber, digest, lowerBound, MAX_DURATION} from './score.js';

// The game uses integer **recording** milliseconds. Project the score before
// generating the chart. Never apply device calibration or scroll speed here.
export function alignmentKey(record) {
  if (!record || record.status!=='confirmed' || !Array.isArray(record.purposes) || !record.purposes.includes('rhythm') ||
      !record.audioId || !record.midiId || !Number.isFinite(record.audioDuration) ||
      !Array.isArray(record.anchors) || (record.offsetSec!==undefined && !Number.isFinite(record.offsetSec)) ||
      record.anchors.some(a=>!Number.isFinite(a?.midiSec)||!Number.isFinite(a?.audioSec)) ||
      !(record.audioDuration>0) || !Number.isFinite(record.midiDuration) ||
      !(record.midiDuration>0)) throw Error('linkChanged');
  // Exclude title, collection name and other purposes. Re-confirming an
  // identical time map must not invalidate practice scores or authored charts.
  return JSON.stringify([record.audioId,record.midiId,record.audioVersion,record.midiVersion,
    record.audioDuration,record.midiDuration,record.offsetSec,record.anchors.map(a=>[a.midiSec,a.audioSec])]);
}

export async function mapRecording(score, record) {
  if (!record) return score;
  const identity=alignmentKey(record);
  const length=Math.round(record.audioDuration*1000);
  if (length>MAX_DURATION) throw Error('tooBig');
  let map;
  try { map=createTimeMap(record); } catch { throw Error('linkChanged'); }
  const position=ms=>map.midiTimeUnbounded(ms/1000)*1000;
  const toMs=ms=>Math.round(position(ms));
  const notes=[], counts=new Map();
  let left=0,peak=0,chord=0,prev=-1,group=0;
  for (const n of score.notes) {
    const at=toMs(n.at);
    // Cropped or pre-roll onsets do not create a spurious chord at zero.
    if (at<0 || at>=length || n.at>record.midiDuration*1000+.5) continue;
    const end=Math.min(length,Math.max(at+1,toMs(n.end)));
    notes.push({...n,at,end});
    counts.set(n.track,(counts.get(n.track)||0)+1);
    while (notes[left].at<=at-1000) left++;
    peak=Math.max(peak,notes.length-left);
    group=at===prev?group+1:1;prev=at;
    chord=Math.max(chord,group);
  }
  if (!notes.length) throw Error('noNotes');
  const held=new Map(), controls=[];
  for (const c of score.controls) {
    const at=toMs(c.at);
    if (at<0) held.set([c.kind,c.ch,c.cc].join('.'),{...c,at:0});
    else if (at<length) controls.push({...c,at});
  }
  const bars=[];
  for (const bar of score.bars) {
    const at=position(bar.at),end=position(bar.end);
    if (end<=0 || at>=length || !(end>at)) continue;
    // Preserve bar numbering in the playable selection and insert *both*
    // the MIDI tempo changes and alignment breakpoints inside each bar.
    const points=(bar.ramp || [{at:bar.at,unit:0},{at:bar.end,unit:beatNumber(bar,bar.end)}])
      .map(p=>({unit:p.unit,at:position(p.at)}));
    for (let i=lowerBound(map.anchors,bar.at/1000,'midiSec');i<map.anchors.length;i++) {
      const m=map.anchors[i].midiSec*1000;
      if (m>=bar.end) break;
      if (m>bar.at) points.push({unit:beatNumber(bar,m),at:position(m)});
    }
    points.sort((a,b)=>a.at-b.at);
    const ramp=points.filter((p,i)=>!i||p.at-points[i-1].at>1e-7);
    const beat=Math.max(.001,position(bar.at+bar.beat)-at);
    bars.push({...bar,i:bars.length,at,end,beat,ramp:ramp.length>=2?ramp:undefined});
  }
  if(!bars.length)throw Error('noNotes');
  const stems=score.stems.filter(s=>counts.has(s.track)).map(s=>({...s,size:counts.get(s.track)}));
  const lead=stems.slice().sort((a,b)=>b.weight-a.weight)[0].track;
  const key=await digest(JSON.stringify(['audio-v1',score.fingerprint,identity]))+'.'+score.sequence;
  return {...score,key,length,notes,controls:[...held.values(),...controls],bars,stems,lead,peak,chord,
    recording:record,timing:null};
}
