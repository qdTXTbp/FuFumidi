// Immutable input for the notation worker. Never detach the player's own buffers.
const yieldUI = () => globalThis.scheduler?.yield?.() ?? new Promise(r=>setTimeout(r,0));
export async function packNotation(song, signal) {
  const {tpb,totalTicks,playbackTailStart,fileEndTick,initialBpm,bars,keySig}=song;
  const transfer=[], tracks=[];
  let since=performance.now(),bytes=0;
  const check=async()=>{
    await yieldUI();
    signal?.throwIfAborted();
    since=performance.now();
  };
  signal?.throwIfAborted();
  for(const tr of song.tracks){
    const {name,ch,isDrum,program}=tr, src=tr.notes||[], events=[];
    const time=new Float64Array(src.length*2), spec=new Uint32Array(src.length);
    for(let i=0;i<src.length;i++){
      const note=src[i];
      time[2*i]=note.start;
      time[2*i+1]=note.end;
      spec[i]=note.midi|((note.velocity??note.vel??255)<<8)|((note.staff||0)<<16)|((note.ch??ch??0)<<24);
      if(!(i&4095)&&performance.now()-since>4)await check();
    }
    const input=tr.events||[];
    for(let j=0;j<input.length;j++){
      const e=input[j];
      if((e.type==='lyric'||e.type==='marker'||e.type==='text')&&e.text)
        events.push({type:e.type,tick:e.tick,text:e.text});
      if(!(j&4095)&&performance.now()-since>4)await check();
    }
    transfer.push(time.buffer,spec.buffer);
    bytes+=time.byteLength+spec.byteLength;
    tracks.push({name,ch,isDrum,program,time,spec,events});
  }
  const tempoMap=(song.tempoMap||[]).map(({tick,us})=>({tick,us}));
  const sigMap=(song.sigMap||[]).map(({tick,num,den,beatType})=>({tick,num,den,beatType}));
  const header={tpb,totalTicks,playbackTailStart,fileEndTick,initialBpm,bars,tempoMap,sigMap,
    keySig:keySig&&{sf:keySig.sf,mi:keySig.mi}};
  return {data:{...header,tracks},transfer,bytes};
}

export function unpackNotation({tracks,...header}){
  return {...header,tracks:tracks.map(({time,spec,...track})=>{
    const notes=new Array(spec.length);
    for(let i=0;i<spec.length;i++){
      const s=spec[i],vel=s>>>8&255;
      notes[i]={start:time[2*i],end:time[2*i+1],midi:s&255,vel:vel===255?undefined:vel,staff:s>>>16&255,ch:s>>>24};
    }
    return {...track,notes};
  })};
}

export function sectionOptions(options, end, bars) {
  // Verovio sees each independently loaded section as a complete score.
  // Only the actual end of the piece may have a ragged last system.
  return end < bars ? {...options, minLastJustification:0, breaksNoWidow:true} : options;
}

// Deterministic systems. Count the actual notation fragments (including tied
// continuations) and empty staves. Layout of a target never depends on a seek.
export function notationRanges(model, options, print=false){
  const {counts,bars,partCount}=model;
  if(!counts.length||!bars)throw Error('Empty score');
  const width=Math.max(.5,Math.min(2.8,options.pageWidth/1200));
  const limit=Math.max(1,Math.floor((print?64:12)*width));
  const budget=Math.max(100,Math.floor((print?1900:224)*width));
  const breaks=[0];
  let sum=0;
  for(let m=0;m<bars;m++){
    let value=2*partCount;
    for(const ids of counts)value+=ids[m+1]-ids[m];
    if(m>breaks[breaks.length-1]&&(sum+value>budget||m-breaks[breaks.length-1]>=limit)){
      breaks.push(m);
      sum=0;
    }
    sum+=value;
  }
  breaks.push(bars);
  return Uint32Array.from(breaks);
}

export function pageForBar(breaks,bar){
  let lo=0,hi=breaks.length-1;
  while(lo+1<hi){
    const mid=(lo+hi)>>>1;
    if(breaks[mid]<=bar)lo=mid;else hi=mid;
  }
  return lo;
}

export function stackPages(sheets) {
  if(sheets.length===1)return sheets[0].svg;
  let height=0,width=0,xml='';
  for(const sheet of sheets){
    const inner=sheet.svg.slice(sheet.svg.indexOf('<svg'));
    xml+=inner.replace('<svg','<svg x="0" y="'+height+'"');
    height+=sheet.height;
    width=Math.max(sheet.width,width);
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'">'+xml+'</svg>';
}
