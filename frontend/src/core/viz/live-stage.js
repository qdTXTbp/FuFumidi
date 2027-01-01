import {prepareLightStage,prepareStoneStage} from './stage.js';
import {scenePages,pageAt,segmentable} from './stage-pages.js';

// One worker per visible stage. Only one frame may be outstanding. The
// transport decides the time of the next request, never the worker clock.
export function liveStage(song,options,trail,wake) {
  const direct=()=>trail?prepareLightStage(song,options):prepareStoneStage(song,options);
  if(!segmentable(song)||typeof Worker==='undefined'||typeof OffscreenCanvas==='undefined')return direct();
  let worker;
  try{worker=new Worker(new URL('./stage-worker.js',import.meta.url),{type:'module'});}
  catch{return direct();}
  const page=scenePages(song);
  const config=JSON.parse(JSON.stringify(options));
  const ready=new Set();
  let fallback=null,closed=false,active=-1,busy=false,generation=0;
  let image=null,old=null,stats=null,dirty=true,lastTime=-1,latest=null;
  let pressure=0,lowCost=0,lod=0;
  const fail=()=>{
    if(closed||!worker)return;
    worker.terminate();worker=null;
    image?.close();image=null;
    dirty=true;wake?.();
  };
  worker.onerror=e=>{e.preventDefault?.();fail();};
  worker.onmessageerror=fail;
  worker.onmessage=({data})=>{
    if(closed||!worker){data.image?.close();return;}
    if(data.failure){fail();return;}
    busy=false;
    if(data.prepared!=null){
      ready.add(data.prepared);
      dirty=true;wake?.();
      return;
    }
    if(data.generation!==generation||data.id!==active){
      data.image?.close();dirty=true;wake?.();return;
    }
    if(data.cost>15){pressure++;lowCost=0;}
    else {pressure=Math.max(0,pressure-1);lowCost=data.cost<7?lowCost+1:0;}
    if(pressure>=12||lowCost>210){
      lod=Math.max(0,Math.min(2,lod+(pressure>=12?1:-1)));
      pressure=lowCost=0;
    }
    image?.close();image=data.image;old=data.stamp;stats=data.stats;
    dirty=true;wake?.();
  };
  function prepare(id,reduced) {
    busy=true;
    for(const i of ready)if(i!==active)ready.delete(i);
    worker.postMessage({prepare:page(id),trail,id,active,options:config,reduced});
  }
  function invalidate(){
    generation++;
    image?.close();image=null;old=null;dirty=true;
  }
  function draw(ctx,time,w,h,playing){
    if(closed)return;
    dirty=false;
    if(!worker){
      fallback??=direct();
      return (fallback.draw||fallback.render).call(fallback,ctx,time,w,h,playing);
    }
    try{
      const id=pageAt(time);
      if(lastTime>=0 && (time<lastTime-.001 || time-lastTime>.45))invalidate();
      lastTime=time;active=id;
      const reduced=document.documentElement.classList.contains('reduce-motion');
      const quality=options.scenes?.[trail?'trail':options.aScene]?.quality||'auto';
      const scale=quality==='auto'?[1,.85,.7][lod]:1;
      const width=Math.max(1,Math.round(ctx.canvas.width*scale));
      const height=Math.max(1,Math.round(ctx.canvas.height*scale));
      const stamp=[width,height,w,h,time,reduced,playing].join(':');
      latest=stamp;
      if(image){ctx.clearRect(0,0,w,h);ctx.drawImage(image,0,0,w,h);}
      if(busy)return;
      if(!ready.has(id)){prepare(id,reduced);return;}
      if(playing && time+2<song.totalSec && pageAt(time+2)!==id && !ready.has(id+1)){
        prepare(id+1,reduced);return;
      }
      if(old===latest)return;
      busy=true;
      worker.postMessage({id,generation,stamp,time,width,height,w,h,reduced,trail,playing});
    }catch{fail();}
  }
  return {
    draw,render:draw,needsFrame:()=>dirty,
    getStats:()=>fallback?.getStats?.()||{...stats,thread:'worker',page:active,lod},
    seek(t){if(fallback)fallback.seek?.(t);else if(Math.abs(t-lastTime)>.001)invalidate();},
    dispose(){if(closed)return;closed=true;worker?.terminate();worker=null;image?.close();image=null;fallback?.dispose?.();},
  };
}
