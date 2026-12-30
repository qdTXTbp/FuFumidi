import {inRange,velocityY} from './roll-layout.js';
import {themeColor,TRACK_FALLBACK} from '../palette.js';
import {noteName} from '../util.js';
import {DRUM_NAMES} from '../percussion.js';
import {t} from '../i18n.js';

export const partColor=index=>themeColor('--track-'+(index%8+1),TRACK_FALLBACK[index%8]);
function drumLabel(note){
  const names={35:t('底鼓'),36:t('底鼓'),38:t('军鼓'),40:t('军鼓'),42:t('闭镲'),46:t('开镲')};
  return names[note]||DRUM_NAMES[note]||'GM '+note;
}
export function drawRoll(canvas,view){
  const {layout,axis,parts,visible,track,muted,time,bars,rows,region,score,left,span,
    threshold,focus,tempo,lastTick,peaks,duration,preview}=view;
  const {gutter,top,body,end,lanes,strip,width:w,height:h,waveHeight,velocityHeight}=layout;
  const {x}=axis,aw=w-gutter;
  const ratio=Math.min(3,window.devicePixelRatio||1);
  if(canvas.width!==Math.round(w*ratio))canvas.width=Math.round(w*ratio);
  if(canvas.height!==Math.round(h*ratio))canvas.height=Math.round(h*ratio);
  const ctx=canvas.getContext('2d');
  ctx.setTransform(ratio,0,0,ratio,0,0);
  ctx.clearRect(0,0,w,h);
  const ink=themeColor('--ink'),soft=themeColor('--surface'),bg=themeColor('--canvas'),
    line=themeColor('--hairline'),secondary=themeColor('--steel'),accent=themeColor('--accent'),warn=themeColor('--amber');
  const rect=(color,x,y,width,height,opacity=1)=>{
    ctx.globalAlpha=opacity;ctx.fillStyle=color;ctx.fillRect(x,y,width,height);ctx.globalAlpha=1;
  };
  const label=(str,left,y,color=secondary,font='11px system-ui',maxWidth=w)=>{
    ctx.fillStyle=color;ctx.font=font;ctx.fillText(str,left,y,maxWidth);
  };
  const clip=(y,height)=>{
    ctx.save();ctx.beginPath();ctx.rect(gutter,y,aw,height);ctx.clip();
  };
  const row=(end-body)/rows.keys.length;
  const yOf=new Map(rows.keys.map((pitch,i)=>[pitch,body+i*row]));
  const hit={notes:[],anchors:[],stems:[],row};
  rect(bg,0,0,w,h);rect(soft,0,0,w,body);
  rect(soft,0,end,w,velocityHeight);rect(line,0,end,w,1);
  rect(line,0,body-1,w,1);
  // Separate the piano and drum rulers. Ghost tracks never change the selected pitch range.
  let lastLabel=-Infinity;
  for(const [i,pitch] of rows.keys.entries()){
    const y=yOf.get(pitch),black=!rows.drums&&[1,3,6,8,10].includes(pitch%12);
    if(black||rows.drums&&i%2)rect(soft,0,y,w,row);
    if(rows.drums||pitch%12===0)rect(line,0,y+row-1,w,1,.75);
    if(black)rect(secondary,0,y,gutter*.53,Math.max(1,row-.65),.68);
    if(!rows.drums&&!black)rect(line,0,y+row-1,gutter,1,.68);
    if((rows.drums||pitch%12===0||pitch%12===5&&row>=10)&&y-lastLabel>=11){
      label(rows.drums?drumLabel(pitch):noteName(pitch),8,y+row/2+3,ink,'10px system-ui',gutter-13);
      lastLabel=y;
    }
  }
  const t0=time.tick(left),t1=time.tick(left+span);
  const start=bars.indexAt(t0),last=bars.indexAt(t1);
  clip(0,h);
  const a=x(region.from),b=x(region.to);
  rect(accent,a,0,b-a,2,.95);
  if(a>gutter)rect(secondary,gutter,body,a-gutter,end-body,.065);
  if(b<w)rect(secondary,b,body,w-b,end-body,.065);
  const stride=Math.max(1,Math.ceil((last-start+1)*44/aw));
  let count=0;
  for(let j=start;j<=last;j+=stride){
    const bar=bars.at(j),gap=Math.max(1,Math.round(score.tpb*4/bar.den));
    const step=Math.max(gap,Math.ceil(bar.length/48));
    const ox=x(time.sec(bar.start));
    rect(line,Math.round(ox),0,1,h);
    label(String(j+1),ox+5,14,ink,'600 11px system-ui');
    if(stride>1)continue;
    for(let tick=bar.start;tick<bar.end&&count<2048;tick+=step){
      count++;
      const sx=x(time.sec(tick));
      if(tick!==bar.start){
        rect(line,Math.round(sx),lanes,1,h-lanes,.49);
        rect(secondary,sx,top-5,1,5,.56);
      }
      if(tempo&&tick>0&&tick<lastTick){
        rect(accent,sx-3,top-8,6,6,.82);hit.anchors.push({x:sx,tick});
      }
    }
  }
  for(const point of time.map){
    if(point.tick<t0||point.tick>t1)continue;
    const cx=x(time.sec(point.tick));
    rect(accent,cx,0,1,body,.38);
    if(tempo)label('♩ '+Math.round(6e7/point.us),cx+8,top-3,accent,'10px system-ui');
    if(point.tick)hit.anchors.unshift({x:cx,tick:point.tick});
  }
  if(waveHeight&&duration>0&&peaks?.length){
    const middle=lanes-waveHeight/2;
    rect(accent,gutter,middle,aw,1,.35);
    const factor=peaks.length/duration;
    for(let col=0;col<aw;col++){
      const idx=(left+col/aw*span)*factor;
      const stop=Math.min(peaks.length,Math.ceil(idx+span/aw*factor));
      let amp=0;
      for(let j=Math.floor(idx);j<stop;j++)amp=Math.max(amp,peaks[j]);
      const radius=Math.min(1,amp)*(waveHeight/2-3);
      if(radius>0)rect(accent,gutter+col,middle-radius,1,radius*2,.7);
    }
  }
  // Each miniature and its full note share an ID, not a position in the filtered list.
  for(const [i,p] of visible.entries()){
    const y=lanes+i*strip,selected=p.tr.id===track,color=partColor(p.index);
    rect(line,gutter,y,aw,1);
    if(selected)rect(color,gutter,y,aw,strip,.115);
    const opacity=muted.has(p.tr.id) ? .25 : (selected||!track) ? .97 : .65;
    for(const event of inRange(p.events,left,left+span)){
      const n=preview?.id===event.n.id?{...event.n,...preview.patch}:event.n;
      const yy=y+3+(p.hi-n.midi+1)/(p.hi-p.lo+2)*(strip-9);
      const l=x(time.sec(n.start)),r=x(time.sec(n.end));
      rect(color,l,yy,Math.max(2,r-l),2.7,opacity);
    }
  }
  ctx.restore();
  clip(body,end-body);
  const ordered=track?[...parts.filter(p=>p.tr.id!==track),...parts.filter(p=>p.tr.id===track)]:parts;
  let chosen;
  for(const p of ordered){
    const active=!track||p.tr.id===track;
    if(!active&&(rows.drums||muted.has(p.tr.id)))continue;
    const color=partColor(p.index);
    for(const event of inRange(p.events,left,left+span)){
      const n=preview?.id===event.n.id?{...event.n,...preview.patch}:event.n;
      const top=yOf.get(n.midi);
      if(top==null)continue;
      const height=rows.drums?Math.min(16,Math.max(2,row-3)):Math.max(1.5,row-.9);
      const y=top+Math.max(0,(row-height)*.5);
      const l=x(time.sec(n.start)),r=x(time.sec(n.end)),width=Math.max(3,r-l-.7);
      const fill=n.confidence!=null&&n.confidence<threshold?warn:color;
      const locked=n.locked||p.tr.locked,selected=n.id===(preview?.id||focus);
      const dim=muted.has(p.tr.id);
      if(rows.drums){
        const mid=y+height*.5,half=Math.min(8,height*.5);
        rect(fill,l,mid-1.5,width,3,dim ? .3 : .65);
        ctx.beginPath();ctx.moveTo(l,mid-half);ctx.lineTo(l+half,mid);
        ctx.lineTo(l,mid+half);ctx.lineTo(l-half,mid);ctx.closePath();
        ctx.fillStyle=fill;ctx.globalAlpha=dim ? .4 : 1;ctx.fill();ctx.globalAlpha=1;
        rect(bg,l-1,mid-1,2,2);
      }else rect(fill,l,y,width,height,!active ? .13 : dim ? .35 : .85);
      if(!active)continue;
      if(locked)rect(ink,l,y,Math.min(3,width),height,.8);
      const pad=rows.drums?Math.min(8,height*.5):0;
      const note={id:n.id,n,track:p.tr.id,l:l-pad,y,width:Math.max(pad*2,width+pad),height,locked,drum:rows.drums};
      if(selected)chosen=note;
      hit.notes.push(note);
      if(velocityHeight&&l>=gutter&&l<=w)hit.stems.push({...note,x:l,y:velocityY(n.vel,layout),fill,dim});
    }
  }
  if(chosen){
    ctx.strokeStyle=ink;ctx.lineWidth=1.4;
    ctx.strokeRect(chosen.l-.5,chosen.y-.5,chosen.width+1,chosen.height+1);
  }
  ctx.restore();
  if(velocityHeight){
    clip(end,velocityHeight);
    rect(line,gutter,velocityY(64,layout),aw,1,.7);
    for(const stem of hit.stems){
      const selected=stem.id===(preview?.id||focus);
      rect(selected?ink:stem.fill,stem.x-1,stem.y,2,h-stem.y-4,stem.dim ? .36 : .83);
      ctx.fillStyle=selected?ink:stem.fill;
      ctx.beginPath();ctx.arc(stem.x,stem.y,selected?3.6:2.5,0,Math.PI*2);ctx.fill();
    }
    ctx.restore();
    label(t('力度'),9,end+velocityHeight/2+4);
    if(chosen)label(String(chosen.n.vel),gutter-26,end+velocityHeight/2+4,ink);
  }
  rect(line,gutter-1,0,1,h);
  label(t('小节'),9,top/2+4);
  if(waveHeight)label(t('原声'),9,lanes-waveHeight/2+4,accent);
  return hit;
}
