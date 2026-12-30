import { stageTimeline } from './timeline.js';
import { scenePrefs, sceneQuality } from './settings.js';
import { createTrail } from './trail.js';
import { createSculpture } from './sculpture.js';
import { createCourt } from './court.js';
import { surfaceScale } from '../../rhythm/surface-scale.js';

const factories = {classic:createSculpture,court:createCourt,trail:createTrail};
const reduced = () => typeof document !== 'undefined' &&
  document.documentElement?.classList?.contains('reduce-motion');

// Render at the destination's pixel density, not the desktop's DPR. The same
// page may contain a scaled video canvas, a zoomed player and a game background.
export function targetSize(ctx,w,h) {
  const m=ctx.getTransform?.();
  const factor=m ? Math.max(Math.hypot(m.a,m.b),Math.hypot(m.c,m.d)) : 1;
  const scale=surfaceScale(w,h,factor);
  return [Math.max(1,Math.round(w*scale)),Math.max(1,Math.round(h*scale))];
}

export function enhancedStage(song,scene,options,makeOriginal) {
  const style=scenePrefs(scene,options.scenes?.[scene]);
  if(style.style==='original')return null;
  const offline=!!options.offline;
  const config={...options,...style,timeOfDay:style.style,
    // With the opt-in original renderer, the host must perform and report
    // the switch itself. Canvas fallback is still an enhanced scene.
    onFallback:options.fallback==='original'?undefined:options.onFallback,
    byVoice:scene==='trail'?style.byVoice:options.aVoices,
    link:options.bSingleArc?'single':options.bLinkMode==='lookahead'?'forward':'double'};
  const quality=sceneQuality(style.quality,offline);
  const fixedMotion=style.reducedMotion||!!options.reducedMotion||(offline&&reduced());
  let timeline,artist,previous,closed=false;
  const release=()=>{
    const old=artist;
    artist=null;timeline=null;
    if(old?.destroy)old.destroy();
    else old?.dispose?.();
  };
  function fallback(err){
    release();
    if(offline)throw err; // never silently change the style mid-stream
    previous=makeOriginal();
    options.onFallback?.(err,'original');
  }
  try {
    timeline=stageTimeline(song,scene,config);
    artist=factories[scene]();
  }catch(err){fallback(err);}
  function draw(ctx,sec,w,h,playing=true){
    if(closed||!ctx||![w,h,sec].every(Number.isFinite)||w<=0||h<=0)return;
    if(artist){
      const start=performance.now(), [px,py]=targetSize(ctx,w,h);
      ctx.save();
      try{
        ctx.scale(w/px,h/py);
        const info=artist.draw(ctx,timeline,Math.max(0,sec),px,py,{
          ...config,quality:quality.value,reducedMotion:fixedMotion||(!offline&&reduced()),
        });
        if(info?.backend==='original')throw new Error(info.reason||'STAGE_UNAVAILABLE');
        if(playing)quality.record(sec,performance.now()-start);
        return info;
      }catch(err){fallback(err);}
      finally{ctx.restore();}
    }
    return scene==='trail'?previous.render(ctx,sec,w,h):previous.draw(ctx,sec,w,h);
  }
  return {
    draw,render:draw,seek(t){previous?.seek?.(t);},
    getStats:()=>({scene,style:previous?'original':style.style,quality:quality.value,
      notes:timeline?.events.length||0,duration:timeline?.duration||0}),
    dispose(){
      if(closed)return;
      closed=true;release();previous?.dispose?.();previous=null;
    },
  };
}
