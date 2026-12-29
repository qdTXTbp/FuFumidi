// One set of instruments for the live dashboard and for offline frames.
// Log frequency runs left to right, newest spectral slice is always at the top.
import { CHORD_TYPES } from '../analysis.js';
import { KEY_NAME } from '../util.js';

const meterFont = 'px Consolas, "Segoe UI", sans-serif';
const accent = ['#56beff','#65e8cd','#c7a7ff'];
const lightAccent = ['#0976db','#008572','#7f46d2'];
const palettes = [
  { paper:'#0d1525', fade:'#16243b', grid:'#27364d', dim:'#99acc7', text:'#edf5ff', signals:accent },
  { paper:'#f5f8fd', fade:'#e7effb', grid:'#d5e0f0', dim:'#576d89', text:'#1b3455', signals:lightAccent }
];
const heat = palettes.map((p,n) => Array.from({length:64},(_,i)=>{
  const v=i/63;
  return 'hsla('+Math.round(237-v*63)+',89%,'+Math.round(n?51-v*15:44+v*23)+'%,'+Math.min(1,.06+v*1.2)+')';
}));

export function lightPaper(css) {
  const s=String(css||'').trim();
  const rgb = s[0]==='#' ? (s.length===4 ? s.slice(1).split('').map(x=>parseInt(x+x,16))
    : [1,3,5].map(k=>parseInt(s.slice(k,k+2),16))) : s.match(/[\d.]+/g)?.map(Number);
  return !!(rgb && (rgb[0]*.21+rgb[1]*.72+rgb[2]*.07>148));
}

function base(ctx,w,h,id,light) {
  const p=palettes[+!!light];
  ctx.save();
  ctx.beginPath();ctx.rect(0,0,w,h);ctx.clip();
  const wash=ctx.createLinearGradient(0,0,w,h);
  wash.addColorStop(0,p.fade);wash.addColorStop(.85,p.paper);
  ctx.fillStyle=wash;ctx.fillRect(0,0,w,h);
  ctx.textBaseline='middle';
  ctx.font=(w<185?9:11)+meterFont;
  ctx.lineJoin='round';
  return {...p,ink:p.signals[id]};
}
const point=(x,y,r,a)=>[x+Math.sin(a)*r,y-Math.cos(a)*r];
function stroke(ctx,x,y,right,bottom,color,thick=1){
  ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(right,bottom);
  ctx.strokeStyle=color;ctx.lineWidth=thick;ctx.stroke();
}
export function frequencyRatio(hz,ceiling) { return Math.log1p(hz/120)/Math.log1p(ceiling/120); }
export function liveRow(analyser, bytes, count=64) {
  const row = new Float32Array(count);
  if (!analyser || !bytes?.length) return row;
  const rate=analyser.context.sampleRate;
  const maxHz=Math.min(rate/2,18000);
  for(let i=1;i<bytes.length;i++) {
    const hz=i*rate/analyser.fftSize;
    if(hz>maxHz) break;
    const j=Math.min(count-1,Math.floor(count*frequencyRatio(hz,maxHz)));
    const db=analyser.minDecibels+bytes[i]/255*(analyser.maxDecibels-analyser.minDecibels);
    row[j]=Math.max(row[j],Math.min(1,1+db/80));
  }
  return row;
}

export function paintFrequency(ctx,w,h,rows,maxHz=18000,light=false) {
  const p=base(ctx,w,h,0,light), bottom=h-(h>56?20:14);
  const x0=7, span=Math.max(1,w-14), seam=Math.round(bottom*.43);
  const labels=w>250?[60,250,1000,4000,12000]:[100,1000,8000];
  const ticks=labels.filter(hz=>hz<maxHz);
  ctx.textAlign='center';
  for(const hz of ticks){
    const x=x0+span*frequencyRatio(hz,maxHz);
    stroke(ctx,x,3,x,bottom,p.grid);
    ctx.fillStyle=p.dim;
    ctx.fillText(hz>=1000?(hz/1000)+'k':hz,Math.max(11,Math.min(w-16,x)),(h+bottom)/2,32);
  }
  for (let j=0;j<=2;j++) {
    const y=seam+(bottom-seam)*j/2;
    stroke(ctx,x0,y,w-x0,y,p.grid);
  }
  const row=rows[0], step=span/(row?.length||64), height=(bottom-seam)/48;
  const palette=heat[+!!light];
  for(let j=0;j<Math.min(48,rows.length);j++) {
    if(!rows[j]) continue;
    const y=seam+height*j;
    for(let i=0;i<rows[j].length;i++){
      const v=rows[j][i];
      if(v<.035)continue;
      ctx.fillStyle=palette[Math.round(v*63)];
      ctx.fillRect(x0+step*i,y,step+.2,height+.2);
    }
  }
  const grad=ctx.createLinearGradient(0,0,0,seam);
  grad.addColorStop(0,p.signals[1]);grad.addColorStop(1,p.ink);
  ctx.fillStyle=grad;
  for(let i=0;i<(row?.length||64);i++) {
    const b=Math.max(1.2,(row?.[i]||0)*(seam-4));
    ctx.fillRect(x0+step*i,seam-b,Math.max(1,step*.77),b);
  }
  if(w>205 && h>80) {
    ctx.fillStyle=p.dim;ctx.textAlign='right';
    ctx.fillText('Hz',w-6,h-10);
    ctx.fillText('−2s',w-7,bottom-9);
  }
  ctx.restore();
}

export function levelDb(peak) {
  return peak>1e-5 ? (20*Math.log10(peak)).toFixed(1)+' dBFS' : '−∞ dBFS';
}
export function paintWave(ctx,w,h,channels,sampleRate=48000,light=false) {
  const p=base(ctx,w,h,1,light), n=channels.length || 1;
  const x0=7,width=Math.max(1,w-14),mh=h>60?23:14,height=h-mh;
  for(let i=0;i<=10;i++) {
    const x=x0+width*i/10;
    stroke(ctx,x,6,x,height,p.grid);
  }
  const lane=height/n;
  let peak=0;
  for(let c=0;c<n;c++){
    const samples=channels[c],len=samples?.length||0;
    const mid=lane*(c+.5);
    const hue=c?p.signals[0]:p.ink;
    stroke(ctx,x0,mid,w-x0,mid,p.dim,.7);
    if (lane>44) for(const k of [-1,1]) stroke(ctx,x0,mid+lane*.26*k,w-x0,mid+lane*.26*k,p.grid);
    // Preserve even very narrow transients when more than one sample maps to a pixel.
    const buckets=Math.min(len,Math.ceil(width*1.5));
    ctx.beginPath();
    for(let i=0;i<buckets;i++){
      let a=1,b=-1;
      for(let k=Math.floor(i*len/buckets);k<Math.floor((i+1)*len/buckets);k++) {
        const v=samples[k]; a=Math.min(a,v);b=Math.max(b,v);
      }
      peak=Math.max(peak,b,-a);
      const x=x0+width*i/Math.max(1,buckets-1);
      const y=mid-a*lane*.43;
      if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);
      if(b!==a)ctx.lineTo(x,mid-b*lane*.43);
    }
    ctx.strokeStyle=hue;ctx.lineWidth=1.35;ctx.stroke();
    if(!len)stroke(ctx,x0,mid,w-x0,mid,hue);
    if(n>1&&lane>34){
      ctx.fillStyle=p.dim;ctx.textAlign='left';ctx.fillText(c?'R':'L',x0,mid-lane*.32);
    }
  }
  const db=levelDb(peak);
  ctx.fillStyle=peak>=.999?'#fa6958':p.dim;
  ctx.textAlign='right';ctx.fillText(db,w-7,h-mh*.48,w*.58);
  const mw=Math.max(1,w-101);
  if (w>140) {
    const y=h-mh*.48;
    stroke(ctx,8,y,mw+8,y,p.grid,3);
    if(peak)stroke(ctx,8,y,mw*Math.min(1,Math.max(0,1+Math.log10(peak)/3))+8,y,p.ink,3);
  }
  if(w>250&&h>64&&channels[0]?.length){
    ctx.fillStyle=p.dim;ctx.textAlign='right';
    ctx.fillText((channels[0].length*1000/sampleRate).toFixed(1)+' ms',w-7,12);
  }
  ctx.restore();
}

export function liveHarmony(notes) {
  const sounding=notes.filter(n=>Number.isInteger(n.midi)&&n.midi>=0&&n.midi<=127&&
    n.ch!==9&&!n.isDrum&&!n.muted&&n.vel!==0).map(n=>n.midi).sort((a,b)=>a-b);
  const pcs=[...new Set(sounding.map(m=>m%12))];
  const bass=pcs[0];
  const names=pcs.map(k=>KEY_NAME[k]);
  // Do not assert a triad on the basis of a subset of a larger sonority.
  for(const root of pcs) {
    const kind=CHORD_TYPES.find(({s})=>s.length===pcs.length && s.every(i=>pcs.includes((root+i)%12)));
    if(kind)return { pcs,names,root,bass,name:KEY_NAME[root]+kind.suffix+(bass===root?'':'/'+KEY_NAME[bass]) };
  }
  return { pcs,names,root:null,bass,name:pcs.length===1 ? names[0]+(Math.floor(sounding[0]/12)-1) : '' };
}
export function paintHarmony(ctx,w,h,notes,light=false) {
  const p=base(ctx,w,h,2,light), chord=liveHarmony(notes);
  const {pcs,name,names}=chord;
  const radius=Math.max(0,Math.min(h*.34,w*.19,82));
  const ring=radius>=27;
  const x=ring?Math.min(w*.33,radius+24):0, y=h*.5;
  if (ring){
    const tonePoint=(i,r=radius)=>point(x,y,r,i*Math.PI/6);
    ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);ctx.strokeStyle=p.grid;ctx.lineWidth=1.4;ctx.stroke();
    if (pcs.length>1) {
      ctx.beginPath();
      for(const i of [...pcs].sort((a,b)=>a-b))ctx.lineTo(...tonePoint(i));
      ctx.closePath();ctx.fillStyle=p.ink+'2e';ctx.fill();
      ctx.strokeStyle=p.ink;ctx.lineWidth=1.4;ctx.stroke();
    }
    ctx.textAlign='center';
    for(let i=0;i<12;i++){
      const on=pcs.includes(i);
      ctx.fillStyle=on?(i===chord.root?p.signals[1]:p.ink):p.dim;
      ctx.beginPath();ctx.arc(...tonePoint(i),on?4.2:1.65,0,Math.PI*2);ctx.fill();
      if(radius>42||i%3===0){
        ctx.font=(on?'bold ':'')+(radius>52?11:9)+meterFont;
        ctx.fillStyle=on?p.text:p.dim;ctx.fillText(KEY_NAME[i],...tonePoint(i,radius+11));
      }
    }
  }
  const left=ring?x+radius+15:2, width=Math.max(8,w-left-6);
  const mid=left+width*.5;
  ctx.textAlign='center';ctx.fillStyle=pcs.length?p.text:p.dim;
  ctx.font='600 '+Math.max(12,Math.min(37,h*.24,width*.25))+'px "Segoe UI",sans-serif';
  const detail=names.join('  ·  ');
  ctx.fillText(name||detail||'—',mid,h*(ring?.37:.33),width);
  if(h>46&&name&&pcs.length>1){
    ctx.font='600 '+Math.min(13,h*.13)+meterFont;ctx.fillStyle=p.ink;
    ctx.fillText(detail,mid,h*.58,width);
  }
  const unit=Math.min(14,width/12), start=mid-6*unit;
  for(let i=0;i<12;i++) {
    ctx.fillStyle=pcs.includes(i)?p.ink:([1,3,6,8,10].includes(i)?p.grid:p.dim+'76');
    ctx.fillRect(start+unit*i,h*.78,Math.max(1,unit*.76),Math.min(11,h*.09));
  }
  ctx.restore();
  return chord;
}
