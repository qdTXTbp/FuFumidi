import { clamp } from './score.js';
import { SIX_KEYS, keyboardEvent, midiEvent, padEvents } from './input.js';
import { listenForPerformance } from '../midiin.js';

// A short-lived capture handle for a game, mapping test or live chart take.
// Only game actions cross the boundary into the simulation / replay.
export function openControls({device,midiId,keys=SIX_KEYS,octave=0,action,pause,shift,
  targets=()=>[],pitched=()=>false,lost=()=>{},connected=()=>{},enabled=()=>true}) {
  let stopped=false,releaseMidi,prev=[],index=-1,wasConnected=false;
  const pressed=new Map(),pitches=new Map();
  const pointers=new Map();
  const press=(event,stamp)=>{
    if(!event||stopped)return;
    if(event.kind==='up'){
      if(!pressed.has(event.token))return;
      pressed.delete(event.token);pitches.delete(event.token);
    }else{
      if(!enabled()||pressed.has(event.token))return;
      pressed.set(event.token,event.lane);
      if(event.pitch!=null)pitches.set(event.token,event.pitch);
    }
    action(event,stamp);
  };
  function key(event){
    const down=event.type==='keydown';
    if(stopped||((event.isComposing||event.altKey||event.ctrlKey||event.metaKey)&&(down||!pressed.has('k:'+event.code))))return;
    const code=event.code;
    if(code==='Escape'||code==='Space'&&(enabled()||event.target===document.body)){
      event.preventDefault();event.stopPropagation();
      if(down&&!event.repeat)pause?.();
      return;
    }
    if(device!=='keyboard'||(down&&!enabled()))return;
    if(code==='BracketLeft'||code==='BracketRight'){
      event.preventDefault();event.stopPropagation();
      if(down&&!event.repeat){
        octave=clamp(octave+(code==='BracketLeft'?-1:1),-4,5);shift?.(octave);
      }
      return;
    }
    const next=targets();
    const input=keyboardEvent(code,down,{keys,octave,pitched:pitched(),extra:next[0]?.extra});
    if(!input||(!down&&!pressed.has(input.token)))return;
    event.preventDefault();event.stopPropagation();
    if(!event.repeat)press(input,event.timeStamp);
  }
  function pointerDown(e,lane,pitch=null){
    if(!['touch','pointer'].includes(device)||!enabled()||stopped||e.button>2)return;
    // Pointer events dispatch only the first mouse button. For desktop pads
    // opt into mousedown/up so a held left key can coexist with right taps.
    if(e.type==='mousedown'){
      if(device!=='pointer'||e.sourceCapabilities?.firesTouchEvents||e.button===1)return;
      e.preventDefault();
      press({kind:'down',token:'mouse:'+e.button,lane,pitch},e.timeStamp);return;
    }
    if(e.pointerType==='touch'&&device!=='touch')return;
    if(e.pointerType==='mouse'&&(device==='touch'||e.currentTarget.hasAttribute?.('data-rhythm-key')))return;
    e.preventDefault();
    const token='pnt:'+e.pointerId;
    try{e.currentTarget.setPointerCapture?.(e.pointerId);}catch{return;}
    pointers.set(e.pointerId,{token,pad:e.currentTarget});
    press({kind:'down',token,lane,pitch,...(e.pressure>0&&e.pressure!==.5?{velocity:Math.round(1+e.pressure*126)}:{})},e.timeStamp);
  }
  function mouseUp(e){
    if(device==='pointer')press({kind:'up',token:'mouse:'+e.button},e.timeStamp);
  }
  function pointerUp(e){
    const pointer=pointers.get(e.pointerId);if(!pointer)return;
    // A touch may transfer implicit capture from a child to the pad. Ignore
    // that transfer but release this lane if the pad itself loses capture.
    const {token,pad}=pointer;
    if(e.type==='lostpointercapture'&&e.target!==pad&&pad.hasPointerCapture?.(e.pointerId))return;
    pointers.delete(e.pointerId);press({kind:'up',token},e.timeStamp);
  }
  function releaseAll(){
    for(const token of pressed.keys())press({kind:'up',token},performance.now());
    pointers.clear();
  }
  function poll(){
    if(stopped||device!=='pad')return;
    const active=Array.from(navigator.getGamepads?.()||[]);
    const pad=index<0?active.find(Boolean):active[index];
    if(!pad?.connected){
      if(wasConnected){wasConnected=false;index=-1;prev=[];releaseAll();lost();}
      return;
    }
    if(!wasConnected){index=pad.index;wasConnected=true;connected(pad.id);}
    const state=padEvents(pad.buttons,prev,targets(),pitched()&&enabled(),octave,keys.length);
    if(state.octave!==octave){octave=state.octave;shift?.(octave);}
    prev=state.down;
    if(state.pause){pause?.();return;}
    for(const input of state.actions)press(input,performance.now());
  }
  async function connect(){
    if(device==='midi'){
      const release=await listenForPerformance(midiId,(m,at)=>{
        const e=midiEvent(m,keys.length);
        // A rapid retrigger is a new note-on even if a controller omits note-off.
        if(e?.kind==='down'&&pressed.has(e.token)&&m.type==='on')press({kind:'up',token:e.token},at);
        press(e,at);
      },()=>{releaseAll();lost();});
      if(stopped)release();else {releaseMidi=release;connected(midiId);}
    }
    if(device==='pad'){poll();if(!wasConnected)throw Error('noDevice');}
  }
  window.addEventListener('keydown',key,true);
  window.addEventListener('keyup',key,true);
  window.addEventListener('mouseup',mouseUp,true);
  window.addEventListener('pointerup',pointerUp,true);
  window.addEventListener('pointercancel',pointerUp,true);
  window.addEventListener('lostpointercapture',pointerUp,true);
  return {connect,pressed,pitches,releaseAll,pointerDown,poll,close(){
    if(stopped)return;
    stopped=true;releaseMidi?.();pressed.clear();pitches.clear();pointers.clear();
    window.removeEventListener('keydown',key,true);
    window.removeEventListener('keyup',key,true);
    window.removeEventListener('mouseup',mouseUp,true);
    window.removeEventListener('pointerup',pointerUp,true);
    window.removeEventListener('pointercancel',pointerUp,true);
    window.removeEventListener('lostpointercapture',pointerUp,true);
  }};
}
