import {motion} from './stage-surfaces.js';
import {prepareLightStage,prepareStoneStage} from './stage.js';
import {restoreSongClock} from '../midi.js';

const canvas=new OffscreenCanvas(1,1);
const ctx=canvas.getContext('2d',{alpha:true});
const pages=new Map();
let generation=0;
function clear(){
  for (const stage of pages.values())stage.dispose?.();
  pages.clear();
}
canvas.addEventListener('contextlost',e=>{
  e.preventDefault();
  clear();
  self.postMessage({failure:'CANVAS_CONTEXT_LOST'});
});
self.onmessage=({data:m})=>{
  try {
    if (m.prepare) {
      motion(m.reduced);
      const song=restoreSongClock(m.prepare);
      if(!pages.has(m.id)) {
        const stage=m.trail?prepareLightStage(song,m.options):prepareStoneStage(song,m.options);
        pages.set(m.id,stage);
      }
      for(const [id,s] of pages)if(id!==m.id&&id!==m.active){s.dispose?.();pages.delete(id);}
      self.postMessage({prepared:m.id});
      return;
    }
    const stage=pages.get(m.id);
    if(!stage)throw Error('Missing live page');
    motion(m.reduced);
    if(canvas.width!==m.width)canvas.width=m.width;
    if(canvas.height!==m.height)canvas.height=m.height;
    ctx.setTransform(m.width/m.w,0,0,m.height/m.h,0,0);
    ctx.clearRect(0,0,m.w,m.h);
    if(generation!==m.generation)stage.seek?.(m.time);
    generation=m.generation;
    const start=performance.now();
    if(m.trail)stage.render(ctx,m.time,m.w,m.h,m.playing);
    else stage.draw(ctx,m.time,m.w,m.h,m.playing);
    const image=canvas.transferToImageBitmap();
    self.postMessage({image,id:m.id,stamp:m.stamp,time:m.time,generation,cost:performance.now()-start,
      stats:stage.getStats?.()},[image]);
  }catch(error){
    clear();
    self.postMessage({failure:String(error?.message||error)});
  }
};
