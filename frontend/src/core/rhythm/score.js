// A cloneable score in song milliseconds. No transport, UI or audio objects cross the worker.
import { buildSong, encodeMidi, midiSongOptions, parseMidi } from '../midi.js';
import { scoreMeasureMap } from '../measure_map.js';

export const MODES = ['fall', 'perform', 'conduct', 'story'];
export const DEVICES = ['keyboard', 'midi', 'pointer', 'pad', 'touch'];
export const LEVELS = Object.freeze(Array.from({length:15},(_,i)=>String(i+1)));
export const SOUNDS = ['follow', 'live', 'wait', 'assist'];
export const RULES = ['rhythm', 'dual', 'strict'];
export const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
export const noteName = p => ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][p % 12] + (Math.floor(p / 12) - 1);
export const clock = ms => Math.floor(Math.max(0, ms) / 60000) + ':' + String(Math.floor(Math.max(0, ms) / 1000) % 60).padStart(2,'0');
export const MAX_BYTES = 128 * 1024 * 1024;
export const MAX_NOTES = 1200000;
export const MAX_BARS = 120000;
export const MAX_DURATION = 86400000;
export const uid = () => crypto.randomUUID();
export async function digest(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2,'0')).join('');
}
export function lowerBound(rows, at, key = 'at') {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid][key] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
export const barAt = (music, at) => music.bars[Math.max(0,lowerBound(music.bars,at+0.001)-1)];
// Bars with rubato keep only tempo breakpoints. Interpolation is in the
// score's denominator units, not seconds divided by the first beat duration.
function interpolate(bar,value,from,to){
  const map=bar.ramp;
  if(!map)return null;
  const i=clamp(lowerBound(map,value,from),1,map.length-1);
  const a=map[i-1],b=map[i];
  return a[to]+(b[to]-a[to])*(value-a[from])/(b[from]-a[from]||1);
}
export function beatTime(bar,unit){
  return Math.round(interpolate(bar,unit,'unit','at')??(bar.at+unit*bar.beat));
}
export function beatNumber(bar,at){
  return interpolate(bar,at,'at','unit')??((at-bar.at)/bar.beat);
}
export const sorted = rows => rows.sort((a,b) => a.at - b.at || (a.lane ?? 0) - (b.lane ?? 0));
export function sourceBytes(song) {
  if (!song?.tracks) throw Error('noNotes');
  return new Uint8Array(encodeMidi(song.tracks, { ...midiSongOptions(song), division:song.tpb,
    tempoMap:song.tempoMap, sigMap:song.sigMap, smpte:song.smpte }));
}

function smf(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  if (!bytes.length || bytes.length > MAX_BYTES) throw Error(bytes.length ? 'tooBig' : 'invalid');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.byteLength >= 12 && v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x524d4944) {
    for (let o = 12; o+8 <= v.byteLength;) {
      const size = v.getUint32(o+4,true);
      if (o+8+size > bytes.length) throw Error('invalid');
      if (v.getUint32(o) === 0x64617461) return bytes.subarray(o+8,o+8+size);
      o += 8 + size + (size & 1);
    }
    throw Error('invalid');
  }
  return bytes;
}

// Split oversized SMF track sets without lifting the ordinary editor's parser limit.
// For format 2 a sequence is chosen before decoding, never layered with its neighbours.
function chunks(bytes) {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 14 || d.getUint32(0) !== 0x4d546864 || d.getUint32(4) < 6) throw Error('invalid');
  const format = d.getUint16(8), count = d.getUint16(10), division = d.getUint16(12);
  if (format > 2 || !division || !(division & 0x7fff) || !count) throw Error('invalid');
  if (division & 0x8000 && (!(division & 255) || ![24,25,29,30].includes(256-(division>>>8)))) throw Error('invalid');
  const ranges = [];
  for (let o = 8+d.getUint32(4); o+8 <= bytes.length && ranges.length<count;) {
    const end = o+8+d.getUint32(o+4);
    if (end > bytes.length) throw Error('invalid');
    if (d.getUint32(o)===0x4d54726b) ranges.push([o,end]);
    o = end;
  }
  if (ranges.length !== count) throw Error('invalid');
  return {format, ranges};
}
export function inspectMidi(raw) {
  const {format,ranges} = chunks(smf(raw));
  return { format, count:ranges.length, sequences:format===2 ? ranges.length : 1 };
}
// Both the chart worker and a personal stage need the same underlying
// timeline, including RMID wrappers, type-2 sequence choice and manual BPM.
export async function scoreSong(raw, options = {}, progress = async()=>{}) {
  const bytes=smf(raw);
  const { format, ranges } = chunks(bytes);
  const sequence = format===2 ? Number(options.sequence ?? 0) : 0;
  if (!Number.isInteger(sequence) || !ranges[sequence]) throw Error('invalid');
  const parts = format===2 ? [ranges[sequence]] : ranges;
  const tracks=[];
  let count=0, header;
  await progress(2);
  for(let i=0;i<parts.length;i++){
    const [offset,end]=parts[i];
    const block=new Uint8Array(14+end-offset);
    block.set(bytes.subarray(0,14));
    block.set([0,0,0,6,0,0,0,1],4);
    block.set(bytes.subarray(offset,end),14);
    let parsed;
    try { parsed=parseMidi(block); } catch { throw Error('invalid'); }
    if (!header) header=parsed;
    const tr=parsed.tracks[0];
    count+=tr.notes.length;
    if(count>MAX_NOTES) throw Error('tooBig');
    tracks.push(tr);
    if((i&15)===15) await progress(3+Math.round(30*i/parts.length));
  }
  if(!count) throw Error('noNotes');
  await progress(34);
  const meter = Number(options.manualBpm||0);
  if(meter!==0&&!(meter>=20&&meter<=400))throw Error('invalid');
  if(meter>=20 && meter<=400 && !header.smpte){
    for (const tr of tracks) tr.events=tr.events.filter(e=>e.type!=='tempo');
    tracks[0].events.unshift({type:'tempo',tick:0,us:Math.round(60000000/meter)});
  }
  if (header.smpte?.fps === 29) header.smpte.fps = 30000/1001;
  const model=buildSong({...header,format,tracks});
  if (model.tempoMap.some(t=>!(t.us>0)) || !Number.isFinite(model.totalSec)) throw Error('invalid');
  if (model.totalSec*1000>MAX_DURATION) throw Error('tooBig');
  return {model,format,sequence,sequences:format===2?ranges.length:1,count,meter,smpte:header.smpte};
}
export async function decodeScore(raw, options = {}, progress = async()=>{}) {
  const {model,format,sequence,sequences,count,meter,smpte}=await scoreSong(raw,options,progress);
  const ms=tick=>Math.round(model.baseSec(tick)*1000);
  const baseMap=scoreMeasureMap(model);
  // A SMPTE stream is time-coded. Use real-time beats instead of treating frames as beats.
  const fixedBeat=smpte ? 60000/(meter>=20 && meter<=400 ? meter : 120) : 0;
  const barCount=fixedBeat ? Math.ceil(ms(model.playbackTailStart)/(4*fixedBeat)) : baseMap.count;
  if (barCount>MAX_BARS) throw Error('tooBig');
  const bars=[];
  for(let i=0;i<Math.max(1,barCount);i++){
    const {start,end,num,den}=baseMap.at(i);
    const at=fixedBeat? Math.round(i*4*fixedBeat):ms(start);
    const stop=fixedBeat?Math.round((i+1)*4*fixedBeat):ms(end);
    if(stop<=at) throw Error('invalid');
    const ticks=model.tpb*4/den;
    const beat=fixedBeat||Math.max(.001,(model.baseSec(start+ticks)-model.baseSec(start))*1000);
    const bar={i,at,end:stop,num:fixedBeat?4:num,den:fixedBeat?4:den,beat};
    if(!fixedBeat){
      const changes=model.tempoMap;
      let j=lowerBound(changes,start+1,'tick');
      if(j<changes.length&&changes[j].tick<end){
        const ramp=[{unit:0,at}];
        for(;j<changes.length&&changes[j].tick<end;j++){
          const item=changes[j];
          ramp.push({unit:(item.tick-start)/ticks,at:item.sec*1000});
        }
        ramp.push({unit:(end-start)/ticks,at:stop});
        bar.ramp=ramp;
      }
    }
    bars.push(bar);
  }
  const notes=[], stems=[], controls=[];
  let processed=0;
  for (const tr of model.tracks) {
    for(const c of tr.ccs||[]){
      if([1,7,10,11,64,67,91,93].includes(c.cc))controls.push({at:ms(c.tick),kind:'cc',ch:c.ch??tr.ch,cc:c.cc,val:c.cv??c.val});
    }
    for(const e of tr.events||[])if(e.type==='bend')controls.push({at:ms(e.tick),kind:'bend',ch:e.ch??tr.ch,val:e.val});
    if(controls.length>MAX_NOTES)throw Error('tooBig');
    let peak=0, high=0, drums=0, prior=-1, overlaps=0;
    for (const n of tr.notes) {
      const at=ms(n.start), end=Math.max(at+25,ms(n.end));
      const ch=n.ch??tr.ch, drum=ch===9;
      const state=model.chanStateAt(ch,n.start);
      const program=state.program ?? tr.program;
      notes.push({at,end,track:tr.index,pitch:n.midi,vel:n.vel??90,program,drum,ch,bank:state.bank});
      if(drum) drums++;
      if(at < prior-20) overlaps++;
      prior=Math.max(prior,end);
      high+=n.midi;
      peak=Math.max(peak,n.midi);
      if(++processed%16000===0)await progress(40+Math.round(42*processed/count));
    }
    const size=tr.notes.length;
    if(!size)continue;
    const mean=high/size;
    const lead=/melody|lead|vocal|歌|旋律/i.test(tr.name);
    const weight=(lead?3:0)+Math.min(1,size/16)+(mean>54 && mean<87?1:0)-overlaps/size-3*drums/size;
    stems.push({track:tr.index,name:tr.name,size,drum:drums===size,peak,weight});
  }
  await progress(84);
  sorted(notes);
  let peak=0, chord=0, now=-1, simultaneous=0, length=0;
  for(let i=0,left=0;i<notes.length;i++){
    const n=notes[i];
    while(notes[left].at<=n.at-1000) left++;
    peak=Math.max(peak,i-left+1);
    simultaneous=n.at===now ? simultaneous+1 : 1;
    now=n.at;
    chord=Math.max(chord,simultaneous);
    length=Math.max(length,n.end);
  }
  // Match exact import bytes, including the wrapper in a .rmi file.
  const fingerprint=await digest(raw instanceof Uint8Array?raw:new Uint8Array(raw));
  await progress(100);
  const timing=!smpte?{division:model.tpb,
    tempoMap:model.tempoMap.map(({tick,us,sec})=>({tick,us,sec})),
    sigMap:model.sigMap.map(({tick,num,den})=>({tick,num,den}))}:null;
  return {timing,format,sequence,sequences,
    title:String(options.title||'MIDI').slice(0,120), fingerprint, key:fingerprint+'.'+sequence,
    length,bars,notes,controls:sorted(controls),stems,lead:stems.slice().sort((a,b)=>b.weight-a.weight)[0].track,
    peak,chord,bpm:fixedBeat?Math.round(60000/fixedBeat):model.initialBpm,manualBpm:meter||0,
    tempoChanges:model.tempoMap.length-1,sigChanges:model.sigMap.length-1, timed:!!fixedBeat};
}
