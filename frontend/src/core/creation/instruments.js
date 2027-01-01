// Groups match the manual MuScriptor selector. Unknown programs are never an allowed guess.
const programs=[
  [0,3,'acoustic_piano'],[4,5,'electric_piano'],[6,7,'acoustic_piano'],[8,15,'chromatic_percussion'],
  [16,23,'organ'],[24,25,'acoustic_guitar'],[26,28,'clean_electric_guitar'],[29,31,'distorted_electric_guitar'],
  [32,32,'acoustic_bass'],[33,39,'electric_bass'],[40,40,'violin'],[41,41,'viola'],[42,42,'cello'],
  [43,43,'contrabass'],[44,45,'string_ensemble'],[46,46,'orchestral_harp'],[47,47,'timpani'],
  [48,49,'string_ensemble'],[50,51,'synth_strings'],[52,54,'voice'],[55,55,'orchestra_hit'],
  [56,56,'trumpet'],[57,57,'trombone'],[58,58,'tuba'],[59,59,'trumpet'],[60,60,'french_horn'],
  [61,63,'brass_section'],[64,65,'soprano_and_alto_sax'],[66,66,'tenor_sax'],[67,67,'baritone_sax'],
  [68,68,'oboe'],[69,69,'english_horn'],[70,70,'bassoon'],[71,71,'clarinet'],[72,79,'flutes'],
  [80,87,'synth_lead'],[88,95,'synth_pad'],
];
export function groupFor(tr){
  if(tr.isDrum||tr.ch===9)return 'drums';
  return programs.find(([lo,hi])=>tr.program>=lo&&tr.program<=hi)?.[2]||'';
}
export function limitsFor(raw){
  return !raw||['none','probe','adaptive','free','off'].includes(raw)?null:
    new Set(String(raw).split(',').map(s=>s.trim()).filter(Boolean));
}
export function allowedPart(track,allowed){
  if(!allowed)return true;
  if(!allowed.has(groupFor(track)))return false;
  // A track switching out of the selected family must stay intact.
  if(track.events?.some(e=>e.type==='program'&&!allowed.has(groupFor({ch:e.ch??track.ch,program:e.program}))))return false;
  return !track.notes.some(n=>n.ch!=null&&n.ch!==track.ch);
}
