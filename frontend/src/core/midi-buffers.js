import {buildSong,parseMidi,restoreSongClock} from './midi.js';
import {Player} from './player.js';
import {intervalTree,heldUntil,pedalSpans} from './event-window.js';
import {t} from './midi_deps.js';

// A million JS records are expensive to clone across a worker boundary. Transfer
// dense fields as columns. Keep ticks in doubles, including SMPTE and long files.
function columns(events,playback,transfer) {
  const len=events.length;
  const times=new Float64Array(len*2), spec=new Uint32Array(len);
  const instrument=playback?new Uint32Array(len):null;
  for(let i=0;i<len;i++) {
    const n=events[i];
    times[2*i]=n.start;
    times[2*i+1]=n.end;
    spec[i]=n.midi | n.vel<<8 | n.ch<<16 | (n.staff||0)<<24;
    if(instrument)instrument[i]=n.trk | n.prog<<16 | n.bank<<24;
  }
  transfer.push(times.buffer,spec.buffer);
  if(instrument)transfer.push(instrument.buffer);
  return {times,spec,instrument};
}

export function parsePacket(bytes,meta={},strict=false) {
  const start=performance.now();
  const parsed=parseMidi(bytes,{strict});
  const parse=performance.now();
  const song=buildSong(parsed,meta);
  const built=performance.now();
  const player=new Player({ctx:{}});
  player.load(song);
  const schedule=performance.now();
  const {baseSec,secToTick,chanStateAt,tracks,...header}=song;
  const transfer=[player._eventTree.buffer];
  const events=columns(player.events,true,transfer);
  const pedal=pedalSpans(tracks.flatMap(tr=>tr.ccs.filter(e=>e.cc===64)
    .map(e=>({start:e.tick,ch:e.ch??tr.ch,cc:e.cc,val:e.cv}))).sort((a,b)=>a.start-b.start),song.totalTicks);
  const parts=tracks.map(({notes,...track},index)=>{
    const packed=columns(notes,false,transfer);
    const tree=intervalTree(notes);
    const pitches=new Uint8Array(128);
    const counts=new Map(), voices=new Map();
    const sustained=pedal.size?new Float64Array(notes.length):null;
    let extended=false;
    for(let i=0;i<notes.length;i++){
      const n=notes[i];
      pitches[n.midi]=1;
      counts.set(n.ch,(counts.get(n.ch)||0)+1);
      let part=voices.get(n.ch);
      if(!part){part={ch:n.ch,pitch:0,count:0,lo:128,hi:-1};voices.set(n.ch,part);}
      part.pitch+=n.midi;part.count++;part.lo=Math.min(part.lo,n.midi);part.hi=Math.max(part.hi,n.midi);
      if(sustained){
        sustained[i]=n.ch===9||track.isDrum?n.end:heldUntil(pedal.get(n.ch),n.end);
        if(sustained[i]>n.end)extended=true;
      }
    }
    let channel=track.ch, best=-1;
    for (const [ch,k] of counts)if(k>best){best=k;channel=ch;}
    const derived={tree,pitches,channel,voices:[...voices.values()]};
    transfer.push(tree.buffer);
    if(extended) {
      derived.sustained=sustained;
      derived.pedalTree=intervalTree(notes,sustained);
      transfer.push(sustained.buffer,derived.pedalTree.buffer);
    }
    return {track,packed,derived,unnamed:!parsed.tracks[index].name};
  });
  const metrics={parse:parse-start,song:built-parse,schedule:schedule-built,pack:performance.now()-schedule};
  return {data:{header,parts,events,tree:player._eventTree,controls:player.ctlEvents,metrics},transfer};
}

const yieldToInput=()=>globalThis.scheduler?.yield?.() ?? new Promise(resolve=>setTimeout(resolve,0));
function check(signal) {
  if(signal?.aborted)throw new DOMException('Superseded MIDI selection','AbortError');
}

async function unpack({times,spec,instrument},signal) {
  const notes=new Array(spec.length);
  for(let offset=0;offset<spec.length;offset+=8192) {
    check(signal);
    const end=Math.min(offset+8192,spec.length);
    for(let i=offset;i<end;i++) {
      const s=spec[i],ch=(s>>16)&255;
      const start=times[i*2], finish=times[i*2+1];
      const midi=s&255,vel=(s>>8)&255;
      if(instrument) {
        const b=instrument[i],bank=b>>>24;
        notes[i]={start,end:finish,midi,vel,trk:b&65535,ch,prog:(b>>16)&255,bank,isDrum:ch===9||bank===127};
      }else{
        const n={start,end:finish,midi,vel,ch};
        if(s>>>24)n.staff=s>>>24;
        notes[i]=n;
      }
    }
    if(end<spec.length)await yieldToInput();
  }
  return notes;
}

export async function decodePacket(data,signal) {
  const start=performance.now(),tracks=[];
  let last=start;
  for(const {track,derived,packed,unnamed} of data.parts) {
    check(signal);
    const notes=await unpack(packed,signal);
    if(unnamed)track.name=t('音轨 ')+(track.index+1);
    tracks.push({...track,notes});
    registerTrack(notes,derived);
    if(performance.now()-last>6){await yieldToInput();last=performance.now();}
  }
  const song=restoreSongClock({...data.header,tracks});
  const events=await unpack(data.events,signal);
  check(signal);
  return {song,events,controls:data.controls,tree:data.tree,metrics:{...data.metrics,unpack:performance.now()-start}};
}
import {registerTrack} from './midi-index.js';
