import { INSTRUMENT_PROGRAMS } from './performance-options.js';
import { clamp } from './score.js';
import { SHOWS, PROJECTIONS, QUALITIES } from './show-clock.js';

// These display and audio preferences stay outside the replay. They never
// alter target times, judgement windows or the result of a replay.
const bounded=(v,f,min,max)=>Number.isFinite(v)?clamp(v,min,max):f;
export const FEEL={
  clear:[.15,.36,.06],beat:[.31,.42,.11],minimal:[0,.13,0]
};
export function feedbackPreset(preset){
  const [key,hit,wrong]=FEEL[preset];
  return {preset,key,hit,wrong,hold:1,tail:1,combo:1,break:1};
}
export function feel(raw={}){
  const preset=Object.hasOwn(FEEL,raw.preset)?raw.preset:'clear';
  const levels=FEEL[preset];
  const vol=(k,f)=>bounded(raw[k],f,0,1);
  return {
    lowLatency:raw.lowLatency!==false,
    instrument:Object.hasOwn(INSTRUMENT_PROGRAMS,raw.instrument)?raw.instrument:'song',
    preset,key:vol('key',levels[0]),hit:vol('hit',levels[1]),wrong:vol('wrong',levels[2]),
    fxEnabled:raw.fxEnabled!==false,
    hold:vol('hold',1),tail:vol('tail',1),combo:vol('combo',1),break:vol('break',1),
    backing:vol('backing',1),player:vol('player',1),sample:vol('sample',.75),click:vol('click',.65),
    speed:bounded(raw.speed,1.5,.5,2.6),width:bounded(raw.width,1,.62,1),
    line:bounded(raw.line,0,0,100),opacity:vol('opacity',1),
    production:SHOWS.includes(raw.production)?raw.production:'theme',
    projection:PROJECTIONS.includes(raw.projection)?raw.projection:'auto',
    quality:QUALITIES.includes(raw.quality)?raw.quality:'balanced',
    gap:bounded(raw.gap,.10,.02,.32),diagnostics:raw.diagnostics===true,
    visual:bounded(raw.visual,0,-300,300),
    flash:raw.flash!==false,delta:raw.delta!==false,contrast:!!raw.contrast
  };
}
export { feedback } from './feedback.js';
export function tapStats(values) {
  if(!values.length)return {median:0,jitter:0};
  const sorted=values.slice().sort((a,b)=>a-b);
  const percentile=p=>sorted[Math.floor((sorted.length-1)*p)];
  return {median:Math.round(percentile(.5)),jitter:Math.round(percentile(.9)-percentile(.1))};
}
