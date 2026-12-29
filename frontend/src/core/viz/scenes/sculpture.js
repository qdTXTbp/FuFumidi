// Classic staircase concept: 音跃Animato. Standalone enhanced renderer.
// The host retains its existing credits and owns both time and audio.
import { clamp, randomAt } from './timeline.js';
import { prepareSculpture, sculptureCamera, sculpturePose, visibleSteps } from './sculpture-motion.js';
import { sculptureGL } from './sculpture-gl.js';
import { renderFallback } from './sculpture-canvas.js';

export function sculptureFrame(tl,rows,sec,width,height,opts={}) {
  const cam=sculptureCamera(tl,rows,sec,width,height,opts);
  const lod=opts.quality==='low'?1:opts.quality==='medium'?2:3;
  const style=opts.style==='opera'?1:opts.style==='obsidian'?2:0;
  const actors=[],blocks=[];
  for(const row of rows){
    const pose=sculpturePose(row.steps,sec,opts.reducedMotion,cam.beat);
    if(pose){
      const lead=pose.lead;
      actors.push({...pose,x:pose.x-cam.offset,z:row.z,rgb:lead.rgb,kind:2,
        name:row.name,seed:randomAt(lead.seed),voices:lead.v,lift:pose.bottom});
    }
    for(const step of visibleSteps(row,cam,pose,lod)){
      const l=Math.max(-60,step.left-cam.offset),r=Math.min(60,step.right-cam.offset);
      if(r<=l)continue;
      const x=(l+r)*.5,hx=(r-l)*.5,lead=step.lead;
      const age=sec-step.start;
      const tail=.78*Math.exp(-Math.max(0,sec-step.end)*9)+.22*Math.exp(-Math.max(0,sec-step.release)*9);
      const energy=age<0?0:(.43+.33*lead.v+.24*Math.exp(-age*13))*tail;
      const tile={x,y:step.height*.5,z:row.z,hx,hy:step.height*.5,hz:.631,
        radius:Math.min(.047,hx*.22),rgb:lead.rgb,energy,accent:lead.accent,kind:1,
        seed:randomAt(lead.seed),voices:step.notes.length};
      if(pose&&Math.abs(pose.x-cam.offset-x)<hx+pose.dx+.45){
        tile.contactX=pose.x-cam.offset-x;tile.contactWidth=pose.dx;
        tile.contactDepth=pose.hz;tile.lift=pose.bottom-step.height;
      }
      blocks.push(tile);
    }
  }
  const plinths=blocks.length;
  blocks.push(...actors,{kind:0,x:0,y:-.08,z:cam.mid,hx:44,hy:.08,hz:44,rgb:[0,0,0]});
  return {cam,lod,style,background:!!opts.background,actors,blocks,plinths};
}

function labels(c,scene,mode) {
  if(mode===false||mode==='off')return;
  const {cam,actors,style}=scene;
  const size=clamp(Math.min(cam.width,cam.height)*.018,10,34);
  const points=actors.map(a=>{
    const [x,y]=cam.project(a.x,a.y,a.z);
    const w=cam.scale*(a.dx*cam.a+a.hz*cam.b)*1.08;
    const h=cam.scale*(a.dy*cam.c+(a.dx*cam.b+a.hz*cam.a)*cam.d)*1.08;
    return {a,x,y,w,h};
  });
  const used=[];
  c.font='500 '+size+'px "Segoe UI", "Microsoft YaHei", sans-serif';
  c.textBaseline='middle';c.textAlign='center';
  for(const {a,x,y,h:ext} of points) {
    if(!a.name||a.hx*cam.scale<8 || (mode!=='all'&&used.length>3))continue;
    const text=Array.from(a.name).slice(0,22).join('');
    const w=Math.min(c.measureText(text).width+size*1.28,cam.width*.26),h=size*1.62;
    const left=clamp(x-w*.5,8,cam.width-w-8),top=y-ext-h-size*.15;
    if(top<8 || left<0 || top+h>cam.height)continue;
    if(used.some(r=>left<r.x+r.w+4 && left+w>r.x-4 && Math.abs(top-r.y)<h+5))continue;
    if(points.some(p=>p.a!==a&&p.x+p.w>left&&p.x-p.w<left+w&&p.y+p.h>top&&p.y-p.h<top+h))continue;
    c.fillStyle=style?'rgba(10,12,16,.86)':'rgba(255,252,242,.92)';
    c.beginPath();c.roundRect(left,top,w,h,h*.24);c.fill();
    c.fillStyle=a.lead.color;c.beginPath();c.arc(left+size*.42,top+h*.5,size*.16,0,Math.PI*2);c.fill();
    c.fillStyle=style?'#f6ecdf':'#3b3429';
    c.fillText(text,left+w*.5+size*.16,top+h*.49,w-size);
    used.push({x:left,y:top,w});
  }
}

// With fallback:'original' an unsuccessful draw hands a pristine destination
// to the host. Otherwise the same score, camera and poses run on 2D Canvas.
// onFallback receives an Error once per failure transition. Deliberately
// selecting low quality does not count as an error.
export function createSculpture() {
  let timeline,split,rows,gpu,dead=false,gpuError,lastReason;
  return {
    draw(c,tl,sec,width,height,opts={}){
      if(dead||!tl||!Number.isFinite(sec)||![width,height].every(n=>Number.isFinite(n)&&n>0))return;
      const byVoice=opts.byVoice??opts.aVoices??true;
      if(tl!==timeline||split!==byVoice){
        timeline=tl;split=byVoice;rows=prepareSculpture(tl,byVoice);
      }
      const scene=sculptureFrame(tl,rows,sec,width,height,opts);
      let reason=null,backend='webgl2';
      c.save();
      try{
        if(scene.lod>1){
          try{
            if(gpu===undefined)gpu=sculptureGL();
            reason=gpu?gpu.draw(c,scene):gpuError?.message||'SCULPTURE_NO_WEBGL2';
          }catch(e){
            gpuError=e;reason=e.message||'SCULPTURE_GPU_FAILED';
            gpu?.destroy();gpu=null;
          }
        }else{
          if(gpu){gpu.destroy();gpu=undefined;}
          reason='SCULPTURE_LOW_QUALITY';
        }
        const notify=reason&&scene.lod>1&&reason!==lastReason;
        lastReason=reason;
        if(notify)opts.onFallback?.(gpuError||new Error(reason));
        if(reason)backend=opts.fallback==='original'?'original':'canvas';
        if(backend==='canvas')renderFallback(c,scene);
        if(backend!=='original')labels(c,scene,opts.aLabels??'auto');
      }finally{c.restore();}
      return {backend,reason,actors:scene.actors.length,steps:scene.plinths};
    },
    destroy(){dead=true;gpu?.destroy();gpu=timeline=rows=null;},
  };
}
