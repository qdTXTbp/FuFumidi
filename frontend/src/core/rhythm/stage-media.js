// Video is a muted follower. Read the current song position on every render,
// including pauses and seeks. No wall clock or accumulated frame deltas.
export function stageVideo(onError){
  let current=null,pending=null,last=null;
  function stop(){
    pending=null;
    current?.pause();
    current=last=null;
  }
  function sync(video,ms,paused,rate=1){
    if(video!==current){stop();current=video;}
    if(!video||!Number.isFinite(ms))return;
    const hold=paused||ms<0;
    const changed=!last||last.hold!==hold||last.rate!==rate||ms<last.ms;
    last={ms,hold,rate};
    try{
      if(hold){
        if(pending||!video.paused)video.pause();
        pending=null;
      }
      if(!(video.duration>0&&Number.isFinite(video.duration)))return;
      const time=Math.max(0,ms)/1000%video.duration;
      const drift=Math.abs(video.currentTime-time);
      // While playing, let a decoder finish a normal in-flight seek. A
      // scrub, a loop or a pause can always replace a stale target.
      const exact=hold||changed;
      const tolerance=exact ? .001 : .08*rate;
      if(drift>tolerance&&(exact||!video.seeking||drift>.8))video.currentTime=time;
      if(hold)return;
      if(video.playbackRate!==rate)video.playbackRate=rate;
      if(!video.paused||pending)return;
      const attempt=pending={};
      Promise.resolve(video.play()).catch(error=>{
        if(pending===attempt&&error?.name!=='AbortError')onError(video);
      }).finally(()=>{if(pending===attempt)pending=null;});
    }catch{pending=null;onError(video);}
  }
  return {sync,stop};
}
