// Deterministic non-musical SMF stress fixtures. No external material is embedded.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {PerformanceObserver, performance} from 'node:perf_hooks';
import {parseMidi,buildSong} from '../frontend/src/core/midi.js';
import {Player} from '../frontend/src/core/player.js';
import {buildActiveIndex,activeNotesAt} from '../frontend/src/core/viz.js';
import {indexPerformance,firstVisible} from '../frontend/src/core/viz/waterfall-fx.js';

export function stressFile(count, tracks, minutes, {pedal=128,tempos=128}={}) {
  const header=Buffer.from('4d546864000000060001000101e0','hex');
  header.writeUInt16BE(tracks,10);
  const chunks=[header];
  const span=minutes*60*960;
  for(let i=0; i<tracks; ++i) {
    const n=Math.floor((count+tracks-1-i)/tracks);
    const out=Buffer.alloc(n*32+Math.ceil(n/Math.max(pedal,1))*8+tempos*20+64);
    let k=0,t=0;
    const emit=(at,...values)=>{
      let d=at-t;
      if (d<0 || d>0xfffffff) throw Error('bad delta');
      for(let shift=21;shift>0;shift-=7) if(d>=2**shift) out[k++]=128|((d>>shift)&127);
      out[k++]=d&127;
      for(const v of values)out[k++]=v;
      t=at;
    };
    const ch=i%16;
    for(let j=0;j<n;j++) {
      const on=Math.floor(j*span/n);
      if (i===0 && tempos && !(j%Math.ceil(n/tempos))) {
        const us=500000+(j%6399)-3200;
        emit(on,255,81,3,us>>16,(us>>8)&255,us&255);
        emit(on,255,88,4,(j%3)+3,2,24,8);
      }
      if(pedal && !(j%pedal))emit(on,176|ch,64,(j/pedal)%2?0:127);
      emit(on,144|ch,60,64+j%64);
      emit(on+Math.max(1,Math.floor(.45*span/n)),128|ch,60,0);
    }
    emit(span,255,47,0);
    const h=Buffer.from('4d54726b00000000','hex');
    h.writeUInt32BE(k,4); chunks.push(h,out.subarray(0,k));
  }
  return Buffer.concat(chunks);
}
export const cases=[[10000,1,5],[60000,16,12],[100000,32,60],[100000,1,120,{pedal:8,tempos:1000}],[500000,64,30],[1000000,16,120]];
async function run(){
  const gc=[];
  const stat=new PerformanceObserver(r=>gc.push(...r.getEntries().map(e=>e.duration)));
  stat.observe({entryTypes:['gc']});
  const wait=()=>new Promise(r=>setImmediate(r));
  const percentile=(a,v)=>+([...a].sort((x,y)=>x-y)[Math.floor(v*(a.length-1))]||0).toFixed(3);
  for (const c of [...cases,...(process.argv[2]?[null]:[])]) {
    global.gc?.(); await wait();await wait();gc.length=0;
    const result={case:c||'local',measure:'Node CPU, no audio output or GPU'};
    let time=performance.now();
    const stamp=name=>{const end=performance.now();result[name+'Ms']=+(end-time).toFixed(2);time=end;};
    const bytes=c?stressFile(...c):fs.readFileSync(process.argv[2]);
    if(c && process.argv[3])fs.writeFileSync(path.join(process.argv[3],'stress-'+c.join('-').replace('-[object Object]','')+'.mid'),bytes);
    stamp(c?'fixture':'read');
    const midi=parseMidi(bytes);stamp('parse');
    const song=buildSong(midi);stamp('buildSong');
    const p=new Player({ctx:{currentTime:0},midiEvent(){}});
    p.load(song);stamp('player');
    result.count=p.events.length;
    if(c && result.count!==c[0])throw Error('missing events');
    const index=buildActiveIndex(song);stamp('harmony');
    const blocks=indexPerformance(song,false);stamp('piano');
    const durations=[];
    let hits=0;
    for(let i=0;i<100;i++){
      const tick=song.totalTicks*((i*79)%100)/100;
      const s=performance.now();
      hits+=activeNotesAt(song,tick,{index}).length;
      p._applyCtlBaseline(tick);
      for(const list of blocks.values())hits+=firstVisible(list,song.baseSec(tick));
      durations.push(performance.now()-s);
    }
    result.queryMs=[.5,.95,.99].map(q=>percentile(durations,q));
    result.check=hits;
    result.rssMiB=Math.round(process.memoryUsage().rss/1048576);
    await wait();await wait();
    result.gcCount=gc.length;
    result.gcP95=percentile(gc,.95);
    console.log(JSON.stringify(result));
  }
  stat.disconnect();
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)await run();
