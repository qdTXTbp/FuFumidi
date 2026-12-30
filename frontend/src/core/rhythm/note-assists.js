import { signed } from './calibration.js';

// A note-size or visibility challenge must not change touch hit-testing,
// the music clock, replay events or the positions of the judgment marks.
export const noteScale=mode=>mode==='easy'?1.22:mode==='hard'?.78:1;
const smooth=t=>t<=0?0:t>=1?1:t*t*(3-2*t);
export function visibility(y,h,veil){
  if(!veil||!h)return 1;
  const p=y/h;
  return p<.49?1-smooth((p-.295)/.085):smooth((p-.60)/.085);
}
// A single gradient replaces each long-note paint. A multi-stop smoothstep
// avoids hard cuts without compositing the entire screen again.
export function veilPaint(c,h,tint,veil,entry=0){
  if(!veil&&!entry)return tint;
  const g=c.createLinearGradient(0,0,0,h);
  const color=tint.slice(0,7),alpha=tint.length===9?parseInt(tint.slice(-2),16):255;
  if(entry){
    g.addColorStop(entry,color+'00');g.addColorStop(entry+.071,tint);
  }
  if(veil)for(const p of [.295,.316,.338,.359,.38,.6,.621,.642,.664,.685]){
    const hex=Math.round(visibility(p*h,h,true)*alpha).toString(16).padStart(2,'0');
    g.addColorStop(p,color+hex);
  }
  return g;
}
// A precise tail cannot explain a weak head. For strict holds, show the
// less accurate edge. A broken hold always reports the actual release.
const showRelease=(hit,mode)=>Number.isFinite(hit.release)&&
  (hit.grade==='miss'||mode==='hard'&&Math.abs(hit.release)>=Math.abs(hit.delta||0));
export const hitOffset=(hit,mode)=>showRelease(hit,mode)?hit.release:hit.delta;
export function offsetText(hit,mode,grades){
  const delta=hitOffset(hit,mode);
  const tail=showRelease(hit,mode);
  const side=delta<-16?grades?.early:delta>16?grades?.late:'';
  return [tail&&grades?.tail,side,signed(delta)].filter(Boolean).join(' ');
}

// Scoring and exported replay data keep the original four grades. Only
// the in-performance callout groups both intermediate timing windows.
export const callout=(hit,grades)=>{
  const name=hit.grade==='ok'?'good':hit.grade;
  return grades?.[name]||name.toUpperCase();
};
