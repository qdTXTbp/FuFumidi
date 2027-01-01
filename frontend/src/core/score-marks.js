import {readFret} from './score-fingering.js';
import {chordLabel,figure} from './score-rhythm.js';

const round=Math.round;
export const escapeXml=s=>String(s??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'')
  .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
export const label=(x,y,v,size=150,attrs='')=>'<text x="'+round(x)+'" y="'+round(y)+'" font-size="'+round(size)+'" '+attrs+'>'+escapeXml(v)+'</text>';
export const line=(x1,y1,x2,y2,w=9,a='.5')=>'<path fill="none" d="M'+round(x1)+' '+round(y1)+' L'+round(x2)+' '+round(y2)+'" stroke="currentColor" stroke-width="'+w+'" opacity="'+a+'"/>';
const dot=(x,y,r=16)=>'<circle cx="'+round(x)+'" cy="'+round(y)+'" r="'+round(r)+'"/>';
const arc=(x,y,x2,depth=78)=>'<path class="fu-tie" fill="none" stroke="currentColor" stroke-width="9" stroke-linecap="round" d="M'+round(x)+' '+round(y)+' Q'+round((x+x2)*.5)+' '+round(y-depth)+' '+round(x2)+' '+round(y)+'"/>';
const heavy='font-weight="700"';
export function jianpuNoteInfo(midi,sf=0){
  const key=((sf*7)%12+12)%12;
  const rel=(midi-key+120)%12;
  const oct=Math.floor((midi-key)/12)-5;
  return {
    num:[1,1,2,2,3,4,4,5,5,6,6,7][rel]+(sf<0&&[1,3,6,8,10].includes(rel)?1:0),
    acc:[1,3,6,8,10].includes(rel)?(sf<0?'♭':'♯'):'',
    dots:oct>0?'·'.repeat(oct):'˙'.repeat(-oct),oct
  };
}

// The octave mark is a vertical stack of circles. It must sit clear of all
// duration strokes. Dashes occupy real free space after the onset.
function numbered(x,y,info,value,size,free,beats,beamed) {
  const {num,acc,oct}=info;
  let svg=label(x,y,num,size,heavy);
  if(acc)svg+=label(x-size*.46,y-size*.37,acc,size*.63);
  const strokes=Math.max(0,value.level);
  for(let z=0;z<strokes;z++)if(!beamed)
    svg+=line(x-size*.39,y+32+z*27,x+size*.39,y+32+z*27,14,1);
  for(let j=0;j<Math.abs(oct);j++){
    svg+=dot(x,oct>0?y-size*.86-j*39:y+56+strokes*27+j*39,14);
  }
  let offset=size*.46;
  if(beats>=1.78){
    const count=Math.min(12,Math.max(1,Math.round(beats)-1));
    const step=Math.max(0,(free-size*.6)/count);
    for(let i=0;i<count;i++){
      const mid=x+offset+(i+.5)*step;
      if(step>29)svg+=line(mid-Math.min(62,step*.32),y-size*.33,mid+Math.min(62,step*.32),y-size*.33,15,.91);
    }
  }else if(value.dotted)svg+=dot(x+offset,y-size*.32);
  return svg;
}

function tabRest(x,y,value,full){
  if(full||value.level<0)return line(x-48,y,x+48,y,42,.8);
  if(value.level===0)return '<path fill="none" stroke="currentColor" stroke-width="18" stroke-linejoin="round" d="M'+(x-19)+' '+(y-81)+' l48 52 -57 58 60 15 q-40 -9 -26 47"/>';
  let svg=line(x+24,y-70,x-23,y+74,13,.88);
  for(let k=0;k<Math.min(3,value.level);k++)svg+=dot(x-14-11*k,y-53+36*k,17)+line(x-11-11*k,y-47+36*k,x+24-11*k,y-55+36*k,12,.9);
  return svg;
}

function ornament(row,c,i,y,size,tab,beam) {
  const {x,items,value}=c;
  const prev=row[i-1], next=row[i+1];
  let svg='';
  if(tab){
    if(!items.length)return tabRest(x,y-62,value,c.full);
    if(value.level>=-1)svg+=line(x,y-146,x,y,12,.9);
    if(value.level<0){
      svg+='<ellipse cx="'+x+'" cy="'+(y-144)+'" rx="51" ry="28" stroke="currentColor" fill="none" stroke-width="13" transform="rotate(-16 '+x+' '+(y-144)+')"/>';
    }
    if(value.dotted)svg+=dot(x+52,y-80,13);
  }
  for(let z=0;z<value.level;z++){
    const join=p=>beam&&p?.beat===c.beat&&p.value.level>z&&(!tab||p.items.length);
    const right=join(next),left=join(prev);
    const by=y+(tab?-z*32:32+z*27);
    if(tab){
      if(right)svg+=line(x-5,by,next.x+5,by,23,.91);
      if(!right&&!left)svg+=line(x-6,by,x+69,by-38,19,.95);
    }else{
      svg+=line(left?x: x-size*.39,by,right?next.x:x+size*.39,by,14,1);
    }
  }
  return svg;
}

// Cut each string at the actual fret glyph, including on dark and transparent
// backgrounds. An opaque rectangle over the string also hides the playhead.
function stringLines(cols,tab,part,y,left,right){
  let svg='';
  for(let r=0;r<tab.strings.length;r++){
    const sy=y+212*r;
    let from=left;
    for(const c of cols){
      const hit=c.items.find(e=>part.frets[e.i]===r);
      if(!hit)continue;
      const pos=readFret(tab,r,hit.n.midi);
      const radius=pos.label.length===2?120:76;
      if(c.x-radius>from)svg+=line(from,sy,c.x-radius,sy,6+r,0.64);
      from=Math.max(from,c.x+radius);
    }
    if(from<right)svg+=line(from,sy,right,sy,6+r,0.64);
  }
  return svg;
}

export function staffHeight(layout,tab,font,lyrics) {
  const body=tab?212*(tab.strings.length+layout.extra)+360:
    (layout.stack-1)*(font+256)+font+layout.above+layout.below+226;
  return body+layout.heading+(lyrics?215:0);
}

export function paintStaff({cols,part,layout,tab,font,sf,map,tpb,m,opts,top,left,right}) {
  const strings=tab?.strings.length||0;
  const y=top+layout.heading+(tab?105:font+layout.above);
  const pitchY=y+(layout.stack-1)*(font+256);
  const rhythmY=tab?y+(strings+layout.extra)*212+63:pitchY;
  let svg='<g class="staff '+(tab?'tab-sys':'jianpu')+'" data-ti="'+part.ti+'">';
  if(tab)svg+=stringLines(cols,tab,part,y,left,right);
  let chordEnd=-Infinity;
  for(let ci=0;ci<cols.length;ci++){
    const c=cols[ci],{x,at,items}=c;
    const next=cols[ci+1],free=(next?next.x-font*.08:right)-x;
    if(c.triplet===at){
      const mid=(x+cols[ci+2].x)/2;
      const lineY=tab?rhythmY+100:top+layout.heading-74;
      svg+=label(mid,lineY+42,'3',126,'font-style="italic"');
      svg+=line(x,lineY,mid-70,lineY,8,.66)+line(mid+70,lineY,2*mid-x,lineY,8,.66);
    }
    if(opts.chords!==false&&items.length>=3){
      const name=chordLabel(items,sf);
      if(name&&x>chordEnd){
        const start=Math.max(left+40,Math.min(x-62,right-90*name.length));
        if(start>chordEnd){
          svg+=label(start,top+121,name,151,heavy+' text-anchor="start" class="fu-harmony"');
          chordEnd=start+name.length*90+56;
        }
      }
    }
    svg+=ornament(cols,c,ci,rhythmY,font,tab,opts.beams!==false);
    if(!tab&&!items.length){
      svg+='<g class="fu-rest" opacity=".61">'+numbered(x,pitchY,{num:0,oct:0},c.value,font,free,c.full?1:(c.end-c.at)/tpb,true)+'</g>';
    }
    let extra=strings;
    for(let k=0;k<items.length;k++){
      const {n,i}=items[k];
      const end=Math.min(m.end,n.end);
      const id='s'+part.ti+'n'+i+'b'+m.index;
      map.set(id,{tick:at,midi:n.midi,dur:end-at,sourceTick:n.start,sourceEnd:n.end,track:part.ti});
      svg+='<g id="'+id+'" class="note '+(tab?'tab-fret':'jp-note')+'" data-x="'+x+'">';
      let ty;
      if(tab){
        const pos=readFret(tab,part.frets[i],n.midi);
        const cy=y+212*(pos.index<0?extra++:pos.index);
        ty=cy-83;
        const sz=pos.index<0?121:159;
        svg+=label(x,cy+sz*.35,pos.label,sz,heavy+(pos.index<0?' class="fu-unassigned"':''));
        if(pos.shift)svg+=label(x-102,cy-38,(pos.shift>0?'↑':'↓').repeat(Math.abs(pos.shift)/12),103,heavy);
      }else{
        const cy=pitchY-(items.length-k-1)*(font+256);
        const info=jianpuNoteInfo(n.midi,sf);
        ty=cy-font*.83-Math.max(0,info.oct)*39;
        const q=(end-at)/tpb;
        svg+=numbered(x,cy,info,k===items.length-1?c.value:figure(q),font,free,q,k===items.length-1);
      }
      if(n.start<at)svg+=arc(left+13,ty,x-20,65);
      if(n.end>end)svg+=arc(x+25,ty,tab?Math.min(x+265,right-16):right-16,70);
      if(k===0&&opts.lyrics!==false&&at===n.start){
        const lyric=part.lyrics.get(at);
        if(lyric){
          const width=Math.min(free*1.6,(x-left)*2-24);
          const count=Array.from(lyric).length;
          const fit=count*142>width?' textLength="'+Math.max(80,round(width))+'" lengthAdjust="spacingAndGlyphs"':'';
          svg+=label(x,top+layout.h-69,lyric,143,'class="fu-lyric"'+fit);
        }
      }
      svg+='</g>';
    }
  }
  return svg+'</g>';
}
