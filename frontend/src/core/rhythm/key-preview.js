import { MusicClock } from './audio.js';
import { feel } from './feel.js';
import { feedbackLevel } from './feedback.js';

// A short-lived, unshared graph. Repeated keystrokes reuse the same sink.
// Stale opens must not play a delayed note after leaving the editor/settings.
export function keyPreview(r,onError) {
  let active=null,ready,timer;
  function stop(){
    clearTimeout(timer);
    const clock=active;
    active=null;
    clock?.close();
  }
  async function play(lane=0,kind='key'){
    if(!r.o.volume||!feedbackLevel(r.feel,kind)){stop();return;}
    let clock;
    try{
      if(active&&(active.output!==r.output||active.feel.lowLatency!==r.feel.lowLatency||active.tapSfx!==r.tapSfx?.bytes))stop();
      if(!active){
        active=new MusicClock({notes:[]},{targets:[],extras:[]},{volume:r.o.volume,speed:1,offset:0},
          {output:r.output,feedback:r.feel,tapSfx:r.tapSfx?.bytes});
        ready=active.prepare();
      }
      clock=active;
      clearTimeout(timer);
      timer=setTimeout(stop,2500);
      await ready;
      if(active!==clock)return;
      clock.feel=feel(r.feel);
      clock.volume(r.o.volume);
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
