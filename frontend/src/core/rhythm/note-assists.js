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
export function hitOffset(hit,mode){
  const released=Number.isFinite(hit.release);
  return released&&(mode==='hard'||hit.grade==='miss')?hit.release:hit.delta;
}

// Scoring and exported replay data keep the original four grades. Only
// the in-performance callout groups both intermediate timing windows.
export const callout=(hit,grades)=>{
  const name=hit.grade==='ok'?'good':hit.grade;
  return grades?.[name]||name.toUpperCase();
};
