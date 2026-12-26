// The stock window and option shape are part of the v1 replay format.
// Missing modifiers must have exactly the same behaviour and board as before.
export const NOTE_WINDOWS = Object.freeze({
  standard: Object.freeze([45,90,150]),
  easy: Object.freeze([68,125,200]),
  hard: Object.freeze([30,60,100])
});
export function modifiers(raw={}){
  return {
    ...(['easy','hard'].includes(raw.noteMode)?{noteMode:raw.noteMode}:{}),
    ...(raw.noMiss===true?{noMiss:true}:{}),
    ...(raw.veil===true?{veil:true}:{})
  };
}
export function modifierFlags(o){
  return [...(o.noteMode?['notes-'+o.noteMode]:[]),...(o.noMiss?['no-miss']:[]),...(o.veil?['veil']:[])];
}
export function applyModifiers(o,raw){
  const next=modifiers(raw);
  for(const key of ['noteMode','noMiss','veil'])if(!(key in next))delete o[key];
  Object.assign(o,next);
}
export function timingGrade(delta,windows){
  const ms=Math.abs(delta);
  return ms<=windows[0]?3:ms<=windows[1]?2:ms<=windows[2]?1:0;
}

// These are workstation preferences. They never leave this machine in a replay.
export function performanceOptions(raw){
  return {
    recommend:raw?.recommend!==false,
    autoSave:raw?.autoSave!==false,
    editorSound:raw?.editorSound!==false
  };
}
export const INSTRUMENT_PROGRAMS=Object.freeze({piano:0,musicbox:10,guitar:24,strings:40,flute:73});
export function playerInstrument(note,selection){
  if(note.cue||note.drum||!Object.hasOwn(INSTRUMENT_PROGRAMS,selection))return note;
  return {...note,program:INSTRUMENT_PROGRAMS[selection],bank:0};
}
