import {scoreMeasureMap} from './measure_map.js';
import {intervalTree,visitWindow} from './event-window.js';
import {inferKeyFifths} from './musicxml_out.js';
import {tuningFor,planFrets} from './score-fingering.js';
import {rhythmicColumns,placeColumns} from './score-rhythm.js';
import {label,line,paintStaff,staffHeight,jianpuNoteInfo} from './score-marks.js';

export {jianpuNoteInfo};
export {tabChord} from './score-fingering.js';

const keys=['C♭','G♭','D♭','A♭','E♭','B♭','F','C','G','D','A','E','B','F♯','C♯'];
const leftAlign='text-anchor="start"';
const bold='font-weight="700"';
const faded='opacity=".66"';

function prepareTrack(tr,ti,tab,tpb,opts){
  const notes=tr.notes.slice().sort((x,y)=>x.start-y.start||y.midi-x.midi);
  const tree=intervalTree(notes),lyrics=new Map();
  for(const e of tr.events||[])if(e.type==='lyric'&&e.text)lyrics.set(e.tick,e.text);
  const frets=tab?planFrets(notes,tab,tpb,!opts.position||opts.position==='auto'):null;
  return {name:tr.name||'Track '+(ti+1),ti,notes,tree,lyrics,frets};
}

function staffColumns(part,m,tpb,layout,tab,sf,opts){
  const notes=[];
  visitWindow(part.notes,part.tree,m.start,m.end,(n,i)=>{
    if(n.start<m.end&&n.end>m.start)notes.push({n,i,at:Math.max(n.start,m.start)});
  });
  notes.sort((a,b)=>a.at-b.at||b.n.midi-a.n.midi||a.i-b.i);
  const cols=rhythmicColumns(notes,m,tpb);
  for(const c of cols) {
    let extra=0;
    layout.stack=Math.max(layout.stack,c.items.length);
    let room=0;
    if(opts.chords!==false&&c.items.length>=3)room+=172;
    if(c.triplet!=null&&!tab)room+=157;
    layout.heading=Math.max(layout.heading,room);
    for(const e of c.items){
      if(tab){if(part.frets[e.i]<0)extra++;continue;}
      const {oct}=jianpuNoteInfo(e.n.midi,sf);
      layout.above=Math.max(layout.above,oct*39+40);
      layout.below=Math.max(layout.below,-oct*39+Math.max(0,c.value.level)*27+68);
    }
    layout.extra=Math.max(layout.extra,extra);
  }
  return cols;
}

function tempoAt(tempos,tick,fallback) {
  let lo=0,hi=tempos.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(tempos[mid].tick>tick)hi=mid;else lo=mid+1;
  }
  const us=tempos[lo-1]?.us;
  return us>0?Math.round(60000000/us):Math.round(fallback||0);
}

function metronome(x,y,bpm) {
  if(!bpm)return '';
  return '<g class="fu-tempo"><ellipse cx="'+x+'" cy="'+(y-23)+'" rx="42" ry="28" transform="rotate(-20 '+x+' '+(y-23)+')"/>'+
    line(x+35,y-23,x+35,y-150,11,1)+label(x+78,y,'= '+bpm,150,leftAlign+' '+bold)+'</g>';
}

function barHeading(m,previous,x,y,bpm,bpmChanged){
  let svg=label(x+35,y,String(m.index+1),122,leftAlign+' '+faded+' font-style="italic"');
  let at=x+80+String(m.index+1).length*81;
  if(!previous||m.change){
    svg+=label(at,y,m.num+'/'+m.den,146,leftAlign+' '+bold);
    at+=453;
  }
  if(bpmChanged)svg+=metronome(Math.round(at+46),y,bpm);
  return svg;
}

function staffLabel(p,tab,top,layout,sf){
  const short=Array.from(p.name).slice(0,7).join('');
  let svg=label(54,top+127,short,111,leftAlign+' '+faded+' font-weight="600"');
  if(tab){
    const first=top+layout.heading+105;
    const mid=first+(tab.strings.length-1)*106;
    for(let k=0;k<3;k++)svg+=label(283,mid-118+k*175,'TAB'[k],188,bold+' font-family="Georgia,serif"');
    tab.names.forEach((name,i)=>{svg+=label(744,first+44+i*212,name,141,bold);});
    if(tab.capo)svg+=label(54,first+tab.strings.length*212+56,'Capo '+tab.capo,129,leftAlign);
  }else svg+=label(54,top+357,'1 = '+keys[7+sf],165,leftAlign+' '+bold);
  return svg;
}

// Screen and print have different paper widths. Both lay out the same groups,
// and the source of a tied glyph remains the original note at every jump.
export function compileManual(song,{part,manual,multi,fontSize=22,notation={},reading={}}){
  const opts={...notation,...reading};
  const tab=tuningFor(manual,opts);
  const tpb=song.tpb||480;
  const parts=[];
  song.tracks.forEach((tr,i)=>{
    if((multi||i===part)&&tr.notes?.length&&!tr.isDrum)parts.push(prepareTrack(tr,i,tab,tpb,opts));
  });
  if(!parts.length)throw Error('NO_PITCHED_TRACK');
  const key=song.keySig?.sf;
  const sf=opts.fixed?0:Number.isInteger(key)&&Math.abs(key)<=7?key:inferKeyFifths(parts[0].notes).fifths;
  const meters=scoreMeasureMap(song);
  const bars=meters.count;
  if(bars>2000000)throw Error('Score measure limit');
  const counts=new Uint32Array(bars);
  const font=Math.round(10*Math.max(14,Math.min(36,fontSize)));
  const cell=tab?401:Math.ceil(font*1.87);
  for(const p of parts){
    let last=-1,b=-1,local=0;
    for(const note of p.notes){
      if(note.start===last)continue;
      last=note.start;
      const i=meters.indexAt(last);
      if(i!==b){b=i;local=0;}
      if(i<bars)counts[i]=Math.max(counts[i],++local);
    }
  }
  const minimum=i=>Math.max(3,Math.min(12,meters.at(i).num),counts[i]+1);
  function paginate(options,print){
    const systems=[];
    const width=print?10600:Math.max(5100,Math.round(options.pageWidth*6.7));
    const spacing=opts.density==='compact'?.82:opts.density==='loose'?1.24:1;
    const budget=Math.max(6,Math.floor((width-1080)/(cell*spacing)));
    const staff=tab?tab.strings.length*212+740:font+734;
    const per=Math.max(1,Math.min(10,Math.floor((print?13400:7620)/(410+parts.length*staff))));
    let start=0,sum=0;
    for(let i=0;i<bars;i++){
      const n=minimum(i);
      if(i>start&&(sum+n>budget||i-start>=8)){
        systems.push({start,end:i,sum,width});
        start=i;sum=0;
      }
      sum+=n;
    }
    systems.push({start,end:bars,sum,width});
    const breaks=[];
    for(let i=0;i<systems.length;i+=per)breaks.push(systems[i].start);
    breaks.push(bars);
    return {breaks:Uint32Array.from(breaks),per,systems};
  }

  function render(index,{per,systems},options,print=false){
    const map=new Map();
    let svg='',y=62;
    const rows=systems.slice(index*per,index*per+per);
    const width=rows[0].width;
    for(const row of rows){
      svg+='<g class="system">';
      const layouts=parts.map(()=>({stack:1,extra:0,heading:0,above:80,below:115}));
      const measures=[];
      let sum=0;
      for(let b=row.start;b<row.end;b++){
        const m=meters.at(b);
        const groups=parts.map((p,j)=>staffColumns(p,m,tpb,layouts[j],tab,sf,opts));
        const ticks=new Set();
        for(const group of groups)for(const c of group)ticks.add(c.at);
        const weight=Math.max(minimum(b),ticks.size+.6);
        measures.push({m,groups,weight});sum+=weight;
      }
      const top=y+292;
      let bottom=top;
      for(let j=0;j<parts.length;j++){
        const data=layouts[j];
        data.h=staffHeight(data,tab,font,opts.lyrics!==false&&parts[j].lyrics.size>0);
        data.y=bottom;
        svg+=staffLabel(parts[j],tab,bottom,data,sf);
        bottom+=data.h;
      }
      let x=940;
      let previous=null;
      let previousBpm=0;
      for(const {m,groups,weight} of measures){
        const right=x+(width-1040)*weight/sum;
        const bpm=tempoAt(song.tempoMap||[],m.start,song.initialBpm);
        svg+='<g class="measure" data-bounds="'+[x,top,right,bottom].join(',')+'">';
        svg+=barHeading(m,previous,x,y+155,bpm,previousBpm!==bpm);
        previous=m;previousBpm=bpm;
        placeColumns(groups,m,x,right,cell);
        for(let j=0;j<parts.length;j++){
          const data=layouts[j],py=data.y;
          const a=py+data.heading+(tab?105:98);
          const b=tab?a+(tab.strings.length-1)*212:py+data.h-(opts.lyrics!==false&&parts[j].lyrics.size?270:80);
          svg+=line(x,a,x,b,previous&&m.index===row.start?16:9,.75);
          if(m.index===row.end-1){
            svg+=line(right,a,right,b,m.index===bars-1?38:10,.88);
            if(m.index===bars-1)svg+=line(right-58,a,right-58,b,10,.88);
          }
          svg+=paintStaff({cols:groups[j],part:parts[j],layout:data,tab,font,sf,map,tpb,m,opts,top:py,left:x,right});
        }
        svg+='</g>';x=right;
      }
      svg+='</g>';
      y=bottom+132;
    }
    const w=print?1325:Math.round(options.pageWidth*options.scale/100);
    const h=Math.max(1,Math.round(w*y/width));
    const root='<svg xmlns="http://www.w3.org/2000/svg" class="fu-edition" width="'+w+'" height="'+h+'" viewBox="0 0 '+width+' '+y+'" fill="currentColor" font-family="Segoe UI, Microsoft YaHei UI, sans-serif" text-anchor="middle">';
    return {map,svg:root+svg+'</svg>'};
  }
  return {paginate,render,bars,partCount:parts.length};
}
