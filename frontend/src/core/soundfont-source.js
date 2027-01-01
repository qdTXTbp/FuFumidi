// A requested library is not an applied library. This module is also used by
// the independent rhythm synth; only the playback owner publishes global state.
export const initialSource = () => ({
  generation:0, requested:null, source:null, preset:null, requestedPreset:null,
  status:'idle', backend:null, ready:false, error:'', alternative:false,
});
const keyFor = path => 'fufumidi.audition.v1:' + path;
export function storedPreset(path) {
  try {
    const k=Number.parseInt(localStorage.getItem(keyFor(path)),10);
    if(Number.isSafeInteger(k) && k>=0 && k<65536*128) return k;
  } catch {}
  return null;
}
function remember(path,k) {
  try { localStorage.setItem(keyFor(path),String(k)); } catch {}
}

export function resolvePreset(presets, preferred) {
  if (!presets?.size) return null;
  let key=preferred;
  if (!presets.has(key)) {
    // Prefer an acoustic piano. Some standalone instruments expose ONLY a
    // nonzero bank or program. Never send an absent 0:0 in that case.
    const ordered=[...presets].sort((a,b)=>a-b);
    key=ordered.find(k=>k%128===0 && k>>7!==128)
      ?? ordered.find(k=>k%128<8 && k>>7!==128)
      ?? ordered.find(k=>k>>7!==128) ?? ordered[0];
  }
  return {bank:Math.floor(key/128),program:key%128,key,
    alternative:key!==(preferred??0)};
}

export function updateSource(synth, patch) {
  const next={...synth.soundfont,...patch};
  synth.soundfont=next;
  synth.onSoundfont?.(next);
}

export function selectPreset(synth, key) {
  if (!synth?.sf2Ready || !synth._sf2Presets?.has(key)) return false;
  synth.releaseManual();
  const state=synth.soundfont;
  const preset=resolvePreset(synth._sf2Presets,key);
  remember(state.source,key);
  updateSource(synth,{requestedPreset:key,preset,alternative:false});
  return true;
}

export function requestSource(synth, raw, { force=false }={}) {
  const source=raw||'internal', state=synth.soundfont;
  if(!force && state.requested===source) {
    if (state.status==='loading' && synth.sf2Loading) return synth.sf2Loading;
    if (state.status==='ready' && (source==='internal'||synth.sf2Ready)) {
      return Promise.resolve({ok:true,source,using:source==='internal'?'internal':'sf2',mode:state.backend});
    }
  }
  const generation=state.generation+1;
  const current=()=>generation===synth.soundfont.generation;
  const stale={ok:false,superseded:true};
  const previous=synth.sf2Loading;
  const requestedPreset=source==='internal'?null:storedPreset(source);
  synth.releaseManual();
  updateSource(synth,{generation,requested:source,requestedPreset,status:'loading',error:''});
  const task=(async()=>{
    // Superseded queued operations never start. Only one decoder owns a
    // FluidSynth instance at a time, including during a failed hot swap.
    await previous?.catch(()=>{});
    if(!current())return stale;
    try {
      let result;
      if(source==='internal'){
        synth.clearSf2();
        result={ok:true,using:'internal',mode:'internal',source};
      }else if(state.source===source && synth.sf2Ready && !force){
        result={ok:true,source,using:'sf2',mode:state.backend};
      }else result=await synth._loadSf2From(source,current);
      if(!current()){
        if(!state.ready || state.source==='internal')synth.clearSf2();
        return stale;
      }
      if(!result?.ok)throw Error(result?.error || 'SoundFont');
      const preset=source==='internal'?null:resolvePreset(synth._sf2Presets,requestedPreset);
      synth.releaseManual();
      updateSource(synth,{source,status:'ready',ready:true,preset,backend:result.mode,
        alternative:!!preset?.alternative});
      return result;
    } catch(error) {
      if(!current())return stale;
      if(!state.ready || state.source==='internal')synth.clearSf2();
      const message=String(error?.message || error);
      updateSource(synth,{status:'error',error:message,ready:state.ready});
      return {ok:false,using:state.source==='internal'?'internal':state.ready?'sf2':null,error:message};
    }
  })().finally(()=>{if(synth.sf2Loading===task)synth.sf2Loading=null;});
  synth.sf2Loading=task;
  return task;
}

// Reserve the second MIDI port for short-lived manual voices. Songs, CC
// automation and the sequencer are confined to channels 0–15.
export function audition(synth, note, velocity, {program,bank=0,volume=1,preview=false}={}) {
  const state=synth.soundfont;
  if(!state?.ready || state.status==='loading' || !synth.sf2Ready || !synth.sf2) return null;
  const preset=program==null?state.preset:resolvePreset(synth._sf2Presets,bank*128+program);
  if(!preset || !Number.isInteger(note) || note<0 || note>127) return null;
  const ch=preview?17:16, key=ch*128+note;
  const sf=synth.sf2;
  const voices=synth._manual;
  voices.get(key)?.stop(true);
  const start=synth.ctx.currentTime;
  let pending, released=false;
  const handle={channel:ch,note,source:state.source,bank:preset.bank,program:preset.program,
    stop(force=false) {
      if(voices.get(key)!==handle || (released&&!force))return;
      released=true;
      clearTimeout(pending);
      const off=()=>{
        if(voices.get(key)!==handle)return;
        voices.delete(key);
        try{sf.midiNoteOff(ch,note);}catch{}
      };
      const delay=force?0:Math.max(0,start+.026-synth.ctx.currentTime);
      if(delay>0)pending=setTimeout(off,Math.ceil(delay*1000));
      else off();
    }};
  try{
    sf.midiSetChannelType(ch,preset.bank===128);
    sf.midiProgramSelect(ch,synth._sf2Id,preset.bank,preset.program);
    sf.midiControl(ch,7,Math.round(100*Math.min(1,Math.max(0,volume))));
    sf.midiNoteOn(ch,note,velocity);
    voices.set(key,handle);
    return handle;
  }catch{return null;}
}
