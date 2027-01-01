import { playVoice, presetFromMode } from '../synth.js';
import { activeVoice } from '../synth_voice.js';

// The selected playback bank already owns a decoder, a mixer and a master
// output. Never read its file again for a pointer gesture.
export function pianoMonitor(ensureAudio, settings, unavailable=()=>{}) {
  const voices = new Set();
  let synth, lastHint=-Infinity;
  function close(){
    for(const handle of voices)handle.stop(true);
    voices.clear();
    synth=null;
  }
  function warm(){
    const next=ensureAudio().synth;
    if(synth!==next){close();synth=next;}
    if(synth.ctx.state==='suspended')void synth.ctx.resume().catch(()=>{});
    return synth;
  }
  function attack(midi){
    const target=warm(), state=target.soundfont;
    const fx=settings();
    const velocity=Math.round(Math.min(127,Math.max(1,+fx.manualVelocity||90)));
    const volume=Math.min(1,Math.max(0,(fx.manualVolume??75)/100));
    const ctx=target.ctx, start=ctx.currentTime;
    let sf=null, gain=null, live=[];
    if(state?.ready && state.status!=='loading' && ctx.state!=='closed' && ctx.state!=='suspended'){
      if(state.source==='internal'){
        const voice=activeVoice();
        gain=ctx.createGain();
        gain.gain.value=volume*.52;
        gain.connect(target.master);
        playVoice(ctx,start,midi,velocity,presetFromMode(voice.mode,0,false),gain,start+600,live,1,voice);
      }else sf=target.audition(midi,velocity,{volume});
    }
    if(!sf && !gain){
      const now=performance.now();
      if(now-lastHint>=1500){unavailable(state);lastHint=now;}
      return {velocity,handle:{stop(){}}};
    }
    const handle={stop(force=false){
      if(!voices.delete(handle))return;
      if(sf){sf.stop(force);return;}
      const release=force ? ctx.currentTime : Math.max(start+.036,ctx.currentTime);
      gain.gain.setTargetAtTime(0,release,force ? .003:.037);
      for(const {o} of live){try{o.stop(release+(force ? .02:.21));}catch{}}
      if(live.length)live[0].o.onended=()=>gain.disconnect();
      else gain.disconnect();
    }};
    voices.add(handle);
    return {handle,velocity};
  }
  return {warm,attack,close};
}
