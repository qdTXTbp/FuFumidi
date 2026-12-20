import { parseMidi, encodeMidi, buildSong } from './midi.js';

const invalid = () => { throw new Error('invalid-midi'); };
const valid = (v,lo,hi) => Number.isSafeInteger(v) && v>=lo && v<=hi;
const clean = s => String(s || '').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,64);

function structuredMidi(score) {
  if (!score || !Array.isArray(score.tracks) || !valid(score.tracks.length,1,15) ||
      !Number.isFinite(score.bpm) || score.bpm<20 || score.bpm>400) invalid();
  let count = 0;
  const tracks = score.tracks.map((tr,i) => {
    if (!tr || !Array.isArray(tr.notes) || !valid(tr.program,0,127)) invalid();
    const ch = i>=9 ? i+1 : i;
    const notes = tr.notes.map(row => {
      if (!Array.isArray(row) || row.length!==4 || ++count>100000) invalid();
      const [start,dur,midi,vel] = row;
      if (!valid(start,0,10000000) || !valid(dur,1,1000000) || !valid(midi,0,127) || !valid(vel,1,127)) invalid();
      return {start,end:start+dur,midi,vel,ch};
    }).sort((a,b)=>a.start-b.start);
    const last = new Map();
    for (const n of notes) {
      if (last.get(n.midi)>n.start) invalid();
      last.set(n.midi,n.end);
    }
    return {ch,name:clean(tr.name),notes,program:tr.program};
  });
  if (!count) invalid();
  return new Uint8Array(encodeMidi(tracks,{division:480,tempoMap:[{tick:0,us:Math.round(60e6/score.bpm)}]}));
}

// Add a tick-zero text event directly to the first track. Re-encoding a provider's
// entire SMF would lose unsupported events and could alter its tempo or channels.
function mark(bytes,meta) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const offset = 8+view.getUint32(4);
  const body = offset+8;
  const text = new TextEncoder().encode('AI generated | '+clean(meta.provider)+' | '+clean(meta.model)+' | '+clean(meta.createdAt)+' | '+clean(meta.promptHash));
  const len = text.length < 128 ? [text.length] : [128 | (text.length>>7), text.length&127];
  const head = new Uint8Array([0,255,1,...len,...text]);
  const result = new Uint8Array(bytes.length+head.length);
  result.set(bytes.subarray(0,body));
  result.set(head,body);
  result.set(bytes.subarray(body),body+head.length);
  new DataView(result.buffer).setUint32(offset+4,view.getUint32(offset+4)+head.length);
  return result;
}

export function prepareAiMidi(response) {
  if (!response?.ok || !response.meta?.aiGenerated) invalid();
  const bytes = response.midi instanceof Uint8Array ? response.midi
    : response.midi ? new Uint8Array(response.midi) : structuredMidi(response.score);
  if (bytes.length>8*1024*1024) invalid();
  const midi = parseMidi(bytes,{strict:true});
  if (!midi.ticksPerBeat || !midi.ntrks || midi.format>1) invalid();
  let count = 0, min = 127, max = 0;
  for (const track of midi.tracks) {
    for (const n of track.notes) {
      if (n.end<=n.start || n.end>0xfffffff || !valid(n.midi,0,127) || !valid(n.vel,1,127)) invalid();
      count++;
      min = Math.min(min,n.midi);
      max = Math.max(max,n.midi);
    }
    for (const event of track.events) {
      if (event.type==='tempo' && !event.us || event.type==='sig' && (!event.num || event.den>128)) invalid();
    }
  }
  if (!count) invalid();
  const duration=buildSong(midi).totalSec;
  if (!Number.isFinite(duration) || duration<=0) invalid();
  return {bytes:mark(bytes,response.meta),count,min,max,tracks:midi.ntrks,duration};
}
