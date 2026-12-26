import { clamp } from './score.js';

export const DUETS=['hands','melody','bass'];
export const GOALS=['rhythm','syncopation','combo','bass','dynamics','chords'];
export const PARTNER_KEYS=['KeyQ','KeyW','KeyE','KeyU','KeyI','KeyO'];
export function practiceOptions(raw){
  const partner=DUETS.includes(raw.duet)?raw.duet:'';
  const hand=['left','right'].includes(raw.hand)?raw.hand:'';
  return {
    ...(partner?{duet:partner}:{}),...(!partner&&hand?{hand}:{}),
    ...(GOALS.includes(raw.challenge)?{challenge:raw.challenge,grade:clamp(Math.round(raw.grade)||1,1,3)}:{}),
    ...(raw.dynamic===true?{dynamic:true}:{})
  };
}
export function roleOf(t,music,split) {
  if(!split)return 1;
  const note=music.notes[t.refs[0]];
  if(split==='melody'&&note)return note.track===music.lead?1:2;
  if(split==='bass'&&note)return note.pitch<52||note.drum?2:1;
  return t.lane<3?1:2;
}
export function activeHand(t,hand){
  return !hand||t.kind==='pedal'||(hand==='left'?t.lane<3:t.lane>=3);
}
export function partnerEvent(e){
  // MIDI pedal and note tokens keep the channel in the second field.
  const token=e.token.replace(/^([mp]):(\d+)/,(_,p,ch)=>p+':'+(Number(ch)+16));
  return {...e,token:token+':b',player:2};
}
export function phraseResponse(stats){
  const percent=stats.total?Math.round(stats.credit*100/stats.total):0;
  return percent>=88?'bloom':percent>=62?'sail':'calm';
}
export function conductGesture(t,velocity,grade){
  const target=t.kind==='cut'?50:t.kind==='cue'?100:t.kind==='accent'?112:80;
  const gain=t.kind==='cut'?.64:t.kind==='cue'?1:.65+(velocity||target)/210;
  const intent=velocity?Math.max(0,1-Math.abs(velocity-target)/80):1;
  return {kind:t.kind,gain,score:Math.round(intent*grade*100/3)};
}
