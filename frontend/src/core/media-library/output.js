// The audio library owns a branch of the existing context. Never change
// MIDI's compressor, EQ, output gain, or stored device selection here.
const clip=(x,min,max)=>Math.min(max,Math.max(min,Number.isFinite(+x)?+x:0));

export function playbackGain(row,on) {
  if(!on)return 1;
  const peak=Number(row?.peak);
  const db=clip(row?.gain,-60,12);
  // Without an encoded peak we can safely turn a track down, not up.
  const ceiling=Number.isFinite(peak)&&peak>0 ? 1/peak : 1;
  return Math.min(10**(db/20),ceiling);
}

export function stereoBalance(pan) {
  const p=clip(pan,-1,1);
  return [1-Math.max(0,p),1+Math.min(0,p)];
}

// Express fades in audible seconds and limit each to half a short track.
// Evaluating the envelope at the new media position also handles arbitrary
// seeks, late metadata, stalls and a mid-song playback-rate change.
export function fadePlan(time,duration,rate,seconds) {
  if(!(Number.isFinite(duration)&&duration>0))return {gain:1};
  const speed=clip(rate,.25,4);
  const fade=Math.min(clip(seconds,0,8),duration/(2*speed));
  if(!fade)return {gain:1};
  const position=clip(time,0,duration);
  const elapsed=position/speed, left=(duration-position)/speed;
  return {gain:Math.min(1,elapsed/fade,left/fade),rise:Math.max(0,fade-elapsed),
    fall:Math.max(0,left-fade),end:left};
}

export async function outputDevices(devices) {
  const all=await devices?.enumerateDevices?.()||[];
  return all.filter(d=>d.kind==='audiooutput' && d.deviceId && d.deviceId!=='default');
}

// Serialize setSinkId. A late device switch must never steal the output
// back from the MIDI engine after the listener has changed modes.
export function sinkController(ctx,devices,onFallback,{page=globalThis.document,host=globalThis.window}={}) {
  let previous='',wanted='',active=false,restoring=false,epoch=0,scan=0,deferredScan=false,tail=Promise.resolve();
  const supported=typeof ctx.setSinkId==='function';
  const current=()=>typeof ctx.sinkId==='string'?ctx.sinkId:'';
  const suspended=()=>ctx.state==='suspended'||ctx.state==='interrupted';
  const wakeEvents=[[page,'resume'],[page,'visibilitychange'],[host,'pageshow'],[host,'focus'],[ctx,'statechange']];
  function wake() {
    // Some drivers reset the sink without a devicechange event. Reapply
    // only a lost selection. Never start the transport on wake.
    if(!active || ctx.state!=='running')return;
    if(current()!==wanted)void select(wanted,false,true);
    if(deferredScan){deferredScan=false;void changed();}
  }
  function select(id,restore=false,force=false) {
    if(!force && !restore && active && id===wanted)return tail;
    if(!restore && !active) {
      // A rapid MIDI → audio switch can overtake the queued restore. At
      // that point current() may still be the last library device.
      if(!restoring)previous=current();
      restoring=false;
      active=true;
      devices?.addEventListener?.('devicechange',changed);
      for(const [target,event] of wakeEvents)target?.addEventListener?.(event,wake);
    }
    wanted=id;
    const key=++epoch;
    tail=tail.then(async()=>{
      if(key!==epoch || id===current() || ctx.state==='closed')return;
      try {
        if(!supported)throw Error('SINK_UNAVAILABLE');
        await ctx.setSinkId(id);
      } catch {
        if(key!==epoch)return;
        if(current() && supported)try { await ctx.setSinkId(''); } catch {}
        if(key===epoch && !restore) {
          wanted='';
          onFallback?.();
        }
      }
    }).catch(()=>{});
    return tail;
  }
  async function changed() {
    if(!wanted || !active || ctx.state==='closed')return;
    const key=epoch,request=++scan;
    // Sleeping drivers may temporarily report an empty device list.
    if(suspended()){deferredScan=true;return;}
    try {
      const available=await outputDevices(devices);
      if(key!==epoch||request!==scan||!active||ctx.state==='closed')return;
      if(suspended()){deferredScan=true;return;}
      if(!available.some(d=>d.deviceId===wanted)) {
        const wait=select('');
        onFallback?.();
        await wait;
      } else if(current()!==wanted) {
        // The OS may have reset this context to default during sleep.
        await select(wanted,false,true);
      }
    } catch {} // A failed enumeration does not prove that the device is gone.
  }
  function restore() {
    if(!active)return tail;
    active=false;
    deferredScan=false;
    restoring=true;
    devices?.removeEventListener?.('devicechange',changed);
    for(const [target,event] of wakeEvents)target?.removeEventListener?.(event,wake);
    const pending=select(previous,true), key=epoch;
    return pending.finally(()=>{if(key===epoch)restoring=false;});
  }
  return {select,restore,supported};
}

export function createOutput({ctx,synth,devices,onFallback}) {
  const sink=sinkController(ctx,devices,onFallback);
  const input=ctx.createGain(), replay=ctx.createGain(), fade=ctx.createGain();
  const left=ctx.createGain(),right=ctx.createGain(),direct=ctx.createGain();
  const split=ctx.createChannelSplitter(2),join=ctx.createChannelMerger(2);
  // Speaker downmix/upmix before independent attenuation. StereoPanner pans
  // one channel into the other and therefore is not a balance control.
  replay.channelCountMode='explicit';
  replay.channelCount=2;
  replay.channelInterpretation='speakers';
  input.connect(replay).connect(split);
  split.connect(left,0);split.connect(right,1);
  left.connect(join,0,0);right.connect(join,0,1);
  join.connect(fade);
  direct.connect(ctx.destination);
  const sources=new WeakMap();
  let current=null,media=null,mode=null,seconds=0;
  const events=['playing','pause','waiting','seeking','seeked','ratechange','durationchange','loadedmetadata'];
  function envelope(event) {
    const t=ctx.currentTime, param=fade.gain;
    const schedule=media?fadePlan(media.currentTime,media.duration,media.playbackRate,seconds):{gain:1};
    param.cancelScheduledValues(t);
    param.setValueAtTime(schedule.gain,t);
    if(!schedule.end || media.paused || media.seeking || event?.type==='waiting')return;
    if(schedule.rise>0)param.linearRampToValueAtTime(1,t+schedule.rise);
    if(schedule.fall>0)param.setValueAtTime(1,t+schedule.fall);
    param.linearRampToValueAtTime(0,t+schedule.end);
  }
  function attach(element) {
    if(element===media)return;
    if(media)for(const event of events)media.removeEventListener(event,envelope);
    current?.disconnect(input);
    current=null;
    media=element;
    if(element) {
      current=sources.get(element)||ctx.createMediaElementSource(element);
      sources.set(element,current);
      current.connect(input);
      element.volume=1;
      for(const event of events)element.addEventListener(event,envelope);
    }
    envelope();
  }
  function volume(value) {
    direct.gain.setTargetAtTime(clip(value,0,1),ctx.currentTime,.012);
  }
  function apply(row,prefs,vol) {
    const [l,r]=stereoBalance(prefs.balance);
    const at=ctx.currentTime;
    const raw=!!prefs.direct;
    if(mode!==raw) {
      fade.disconnect();
      fade.connect(raw?direct:synth.master);
      mode=raw;
    }
    seconds=clip(prefs.fade,0,8);
    // PCM segments have individual per-track gain nodes so gain switches on
    // their exact shared sample boundary, even when the UI thread is busy.
    const target=media?playbackGain(row,prefs.level):1;
    if(!media || media.paused) {
      replay.gain.cancelScheduledValues(at);
      replay.gain.setValueAtTime(target,at);
    } else replay.gain.setTargetAtTime(target,at,.012);
    left.gain.setTargetAtTime(l,at,.012);
    right.gain.setTargetAtTime(r,at,.012);
    if(!media || media.paused) {
      direct.gain.cancelScheduledValues(at);
      direct.gain.setValueAtTime(clip(vol,0,1),at);
    } else volume(vol);
    envelope();
    return sink.select(typeof prefs.output==='string'?prefs.output:'');
  }
  function dispose() {
    attach(null);
    for(const node of [input,replay,split,left,right,join,fade,direct])node.disconnect();
    return sink.restore();
  }
  return {ctx,input,sink,attach,volume,apply,dispose};
}
