import {sourceIndex,indexedWindow} from '../midi-index.js';
import {intervalTree} from '../event-window.js';
import {pedalRelease} from '../viz.js';

// All modes, including offline renders, pick pages by absolute song time.
// Handles seek and looping without maintaining a second transport. Halos
// retain connections, sustained notes, camera context and impulses at edges.
const PERIOD=12, BEFORE=9, AFTER=9;
export function pageAt(sec){return Math.max(0,Math.floor(sec/PERIOD));}
export function segmentable(song) {
  return !song?.stagePage && typeof song?.secToTick==='function' && typeof song.baseSec==='function' &&
    song.tracks?.reduce((sum,t)=>sum+(t.notes?.length||0),0)>24000;
}

function localIndex(tr,release) {
  const notes=(tr.notes||[]).map((n,i)=>({...n,sourceIndex:i})).sort((a,b)=>a.start-b.start);
  const sustained=Float64Array.from(notes,n=>release(n,tr));
  const voices=new Map();
  for (const n of notes) {
    const ch=n.ch??tr.ch??0;
    if(n.muted||!n.vel||n.end<=n.start)continue;
    if(!voices.has(ch))voices.set(ch,{ch,pitch:0,count:0,lo:128,hi:-1});
    const p=voices.get(ch);
    p.pitch+=n.midi;p.count++;p.lo=Math.min(p.lo,n.midi);p.hi=Math.max(p.hi,n.midi);
  }
  return {notes,tree:intervalTree(notes),pedalTree:intervalTree(notes,sustained),sustained,voices:[...voices.values()]};
}

export function scenePages(song) {
  let release;
  const profiles=[];
  const index=song.tracks.map((tr,i)=>{
    const ix=sourceIndex(tr.notes) || localIndex(tr,release??=pedalRelease(song));
    for(const v of ix.voices){
      const {pitch,count,ch,lo,hi}=v;
      profiles.push({ch,lo,hi,count,pitch,key:i*16+ch,drum:ch===9,program:tr.program||0,name:tr.name||''});
    }
    const {index,program,name,ch,color,isDrum}=tr;
    // No entire track, proxies or editing history can cross into a worker.
    const meta={index,program,name,ch,color,isDrum,
      events:(tr.events||[]).filter(e=>e.type==='program').map(e=>({...e})),
      ccs:(tr.ccs||[]).filter(e=>e.cc===64||e.cc===0||e.cc===32).map(e=>({...e}))};
    return {meta,ix,notes:ix.notes||tr.notes};
  });
  const {tpb,totalTicks,totalSec,name,initialBpm}=song;
  const common={tpb,totalTicks,totalSec,name,initialBpm,profiles,
    tempoMap:(song.tempoMap||[]).map(x=>({...x})),sigMap:(song.sigMap||[]).map(x=>({...x})),
    smpte:song.smpte?{...song.smpte}:null};
  return key=>{
    const from=song.secToTick(Math.max(0,key*PERIOD-BEFORE));
    const to=song.secToTick((key+1)*PERIOD+AFTER);
    const tracks=index.map(({meta,ix,notes})=>{
      const result=[];
      indexedWindow(notes,ix,true,from,to,(n,j)=>{
        if(n.muted)return;
        result.push({start:n.start,end:n.end,vel:n.vel,midi:n.midi,ch:n.ch,
          carried:n.carried,isDrum:n.isDrum,sourceIndex:n.sourceIndex??j});
      });
      return {...meta,notes:result};
    });
    return {...common,tracks,stagePage:{key,from,to}};
  };
}

export function pagedStage(song,create) {
  const page=scenePages(song);
  let id=-1,renderer=null,disposed=false;
  function draw(ctx,sec,...args) {
    if(disposed)return;
    const key=pageAt(sec);
    if(key!==id){
      const input=page(key);
      renderer?.dispose?.();
      renderer=null;id=-1;
      renderer=create({...input,baseSec:song.baseSec,secToTick:song.secToTick,chanStateAt:song.chanStateAt});
      id=key;
    }
    return (renderer.draw||renderer.render).call(renderer,ctx,sec,...args);
  }
  return {draw,render:draw,getStats:()=>({...renderer?.getStats?.(),page:id}),seek(t){renderer?.seek?.(t);},
    dispose(){disposed=true;renderer?.dispose?.();renderer=null;}};
}
