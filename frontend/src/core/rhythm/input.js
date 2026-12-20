import { clamp } from './score.js';
export const DEFAULT_KEYS=['KeyD','KeyF','KeyJ','KeyK'];
export const PIANO='ZSXDCVGBHNJM'.split('').map(l=>'Key'+l).concat([
  'KeyQ','Digit2','KeyW','Digit3','KeyE','KeyR','Digit5','KeyT','Digit6','KeyY','Digit7','KeyU','KeyI'
]);
export const PAD=[14,13,0,1,5];
export const PAD_TEXT=['←','↓','A','B','RB'];
// Two octaves, labelled by actual pitch. Pointer input must never inherit
// the expected answer, otherwise a strict performance cannot register mistakes.
export function pianoKeys(octave=0){
  const base=48+clamp(octave,-4,5)*12;
  let whites=0;
  const keys=PIANO.map((_,i)=>{
    const black=[1,3,6,8,10].includes(i%12);
    return {pitch:base+i,black,left:black?whites-.32:whites++,width:black?.64:1};
  });
  return keys.filter(k=>k.pitch<=127).map(k=>({...k,left:k.left*100/whites,width:k.width*100/whites}));
}
export function padHint(pitch,octave=0){
  const step=Math.floor(pitch/12)-5-octave;
  return (step?(step>0?'→':'↑')+(Math.abs(step)>1?Math.abs(step):'')+' ':'')+
    (pitch%12<4?'':pitch%12<8?'LT+':'RT+')+PAD_TEXT[pitch%4];
}
export function keyName(s){return s?.replace(/^Key|^Digit/,'')||'';}
export function pianoCode(pitch,octave){return PIANO[pitch-48-octave*12]||'';}
export function keyForTarget(t,pitched,octave,keys=DEFAULT_KEYS) {
  if(t.kind==='pedal')return '⇧';
  if(!pitched||t.extra)return keyName(keys[t.lane]);
  return keyName(pianoCode(t.pitch,octave))|| (t.pitch<48+octave*12?'[':']');
}
export function keyboardEvent(code,down,{pitched,octave=0,keys=DEFAULT_KEYS,extra=false}){
  let lane=keys.indexOf(code),pitch=null;
  if(code==='ShiftLeft'||code==='ShiftRight')lane=4;
  else if(pitched&&!extra){
    const idx=PIANO.indexOf(code);
    if(idx<0&&down)return null;
    if(idx>=0){
      pitch=48+octave*12+idx;
      if((pitch<0||pitch>127)&&down)return null;
      lane=pitch%4;
    }
  }
  if(down && lane<0)return null;
  return {kind:down?'down':'up',token:'k:'+code,lane,pitch};
}
export function midiEvent(n) {
  if(n.type==='cc'&&n.cc===64)return {kind:n.cv>=64?'down':'up',token:'p:'+n.ch,lane:4,pitch:null};
  if(n.type!=='on'&&n.type!=='off')return null;
  return {kind:n.type==='on'?'down':'up',token:'m:'+n.ch+':'+n.midi,
    pitch:n.midi,lane:([0,0,1,1,2,3,3,0,0,1,1,2])[n.midi%12]};
}
export function padEvents(buttons,previous=[],targets=[],pitched=false,octave=0){
  const down=Array.from(buttons,b=>!!b?.pressed);
  const actions=[];
  // Standard Gamepad mapping. LT / RT select the second / third group of
  // semitones. D-pad up and right transpose a whole octave before the attack.
  if(pitched){
    const diff=Number(down[15]&&!previous[15]||false)-Number(down[12]&&!previous[12]||false);
    octave=clamp(octave+diff,-5,5);
  }
  const shift=down[7]?8:down[6]?4:0;
  PAD.forEach((key,lane)=>{
    if(!!down[key]===!!previous[key])return;
    const playPitch=pitched&&lane!==4&&!targets[0]?.extra;
    const pitch=playPitch?60+octave*12+shift+lane:null;
    if(down[key]&&pitch>127)return;
    actions.push({kind:down[key]?'down':'up',token:'g:'+key,lane,pitch});
  });
  return {down,actions,octave,pause:!!down[9]&&!previous[9]};
}
export const deviceOffsetKey=(input,id,output)=>[input,id||'default',output||'default'].join('|');
export function estimateOffset(taps) {
  if(taps.length<3)throw Error('tapMore');
  const values=taps.slice().sort((a,b)=>a-b);
  const middle=values[Math.floor(values.length/2)];
  const safe=values.filter(v=>Math.abs(v-middle)<90);
  if(safe.length<3)throw Error('tapMore');
  return clamp(Math.round(safe.reduce((a,b)=>a+b,0)/safe.length),-500,500);
}
