import { LEVELS, clamp } from './score.js';

export const LEGACY_LEVELS=Object.freeze({easy:3,hard:9,adaptive:6,original:15});
export function levelOf(value){
  if(Object.hasOwn(LEGACY_LEVELS,value))return LEGACY_LEVELS[value];
  return LEVELS.includes(String(value))?Number(value):6;
}
// Migrate UI choices at the preferences boundary, never by mutating a replay.
export function normalPreferences(raw={}){
  const rawNotes=raw.level==='original'||raw.rawNotes===true;
  const entry=raw.entry==='ranked'?'ranked':'free';
  const adaptive=!rawNotes&&entry!=='ranked'&&(raw.level==='adaptive'||raw.adaptive===true);
  return {...raw,level:String(levelOf(raw.level)),rawNotes,adaptive,entry,hidden:false};
}

// Timing is measured at the player's speed, in wall-clock milliseconds.
// Each row relaxes a physical limit or admits a new rhythmic gesture.
//       gap, attacks/s, chord, finger rest, shortest hold, phrase share
const rows=[
  [520, 2,1,670, Infinity,.18],
  [425, 3,1,565, 1250,.25],
  [350, 4,1,490, 1100,.32],
  [285, 4,1,420,  960,.40],
  [235, 5,2,355,  840,.47],
  [205, 6,2,300,  740,.53],
  [170, 7,2,260,  650,.59],
  [145, 8,2,225,  570,.65],
  [123,10,3,197,  510,.71],
  [107,11,3,175,  455,.77],
  [ 92,13,3,155,  405,.82],
  [ 80,15,4,140,  365,.87],
  [ 68,17,4,125,  330,.92],
  [ 58,19,5,110,  300,.96],
  [ 48,22,6, 96,  270,1.0]
];
export function levelProfile(value,options={}){
  const level=levelOf(value),lanes=options.lanes===6?6:4;
  const raw=options.rawNotes===true;
  const simple=options.strategy==='simple'&&!raw, exact=options.strategy==='exact';
  const pointer=options.device==='pointer';
  const speed=clamp(Number(options.speed)||1,.25,2);
  const [gap,peak,chord,repeat,hold,share]=rows[level-1];
  const sole=pointer||simple;
  return {
    level,lanes,raw,speed,
    gap:raw?0:Math.ceil(Math.max(pointer?100:0,gap*(simple?1.1:exact ? .9:1))*speed),
    peak:raw?Infinity:Math.min(peak+(exact&&level>6?2:0),sole?10:lanes===4?18:24),
    chord:pointer?1:raw?lanes:Math.min(chord,simple?1:lanes),
    repeat:raw?0:Math.ceil(repeat*speed),
    release:raw?0:Math.ceil(Math.max(40,repeat*.42)*speed),
    hold:Math.ceil((raw?300:hold)*speed),share:raw?1:share
  };
}
