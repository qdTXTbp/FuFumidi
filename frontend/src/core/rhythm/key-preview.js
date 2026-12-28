import { MusicClock } from './audio.js';
import { feel } from './feel.js';
import { feedbackLevel } from './feedback.js';

// A short-lived, unshared graph. Repeated keystrokes reuse the same sink.
// Stale opens must not play a delayed note after leaving the editor/settings.
export function keyPreview(r,onError) {
  let active=null,ready,timer,serial=0;
  function stop(){
    serial++;
    clearTimeout(timer);
    const clock=active;
    active=null;
    clock?.close();
  }
  async function play(lane=0,kind='key',volume=r.o.volume){
    if(!Number.isFinite(volume)||volume<=0||!feedbackLevel(r.feel,kind)){stop();return;}
    // A short menu gesture should never wait for the user's tap file decoder.
    const sample=kind==='key'?r.tapSfx?.bytes:undefined;
    const started=performance.now();
    let clock;
    try{
      if(active&&(active.output!==r.output||active.feel.lowLatency!==r.feel.lowLatency||active.tapSfx!==sample))stop();
      if(!active){
        active=new MusicClock({notes:[]},{targets:[],extras:[]},{volume,speed:1,offset:0},
          {output:r.output,feedback:r.feel,tapSfx:sample});
        ready=active.prepare();
      }
      clock=active;
      const ticket=++serial;
      clearTimeout(timer);
      timer=setTimeout(stop,2500);
      await ready;
      if(active!==clock||ticket!==serial||!feedbackLevel(r.feel,kind))return;
      if((kind==='select'||kind==='enter')&&performance.now()-started>160)return;
      clock.feel=feel(r.feel);
      clock.volume(volume);
      clock.fx.trigger(kind,lane);
    }catch(e){
      if(clock===active||!clock){
        stop();
        onError?.(e);
      }
    }
  }
  return {play,stop};
}
