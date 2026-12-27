import { clamp } from './score.js';

// Coarse and trial taps must remain unambiguous over the entire ±500 ms range.
// Fine passes have different periods so a beat slipped in one is visible.
export const rounds=[
  {interval:1200,count:6,min:4},
  {interval:570,count:12,min:8},
  {interval:435,count:12,min:8},
  {interval:1200,count:6,min:4}
];
export const signed=ms=>(Math.round(ms)>0?'+':'')+Math.round(ms)+' ms';
export const limitOffset=v=>clamp(Math.round(Number(v)||0),-500,500);
const median=a=>{
  const s=[...a].sort((a,b)=>a-b);
  return s.length?(s[(s.length-1)>>1]+s[s.length>>1])/2:0;
};
export function calibrationTaps(index,guess=0){
  const {interval,count,min}=rounds[index],start=1450;
  const pulses=Array.from({length:count},(_,i)=>start+i*interval);
  const values=new Map();
  // A manually entered trial value may be wrong by up to 1 s. Compare it
  // after measuring the taps, never use it to choose the nearest pulse.
  const fine=index===1||index===2;
  if(!fine)guess=0;
  const gate=fine?interval*.45:540;
  return {
    pulses,end:pulses.at(-1)+Math.max(600,guess+gate+60),
    tap(at){
      if(!Number.isFinite(at))return;
      const i=Math.round((at-start-guess)/interval);
      if(i<0||i>=count||values.has(i))return;
      const delta=at-pulses[i];
      if(Math.abs(delta-guess)>gate)return;
      values.set(i,delta);
      return delta;
    },
    estimate(){
      const all=[...values.values()],center=median(all);
      const mad=median(all.map(x=>Math.abs(x-center)));
      const good=all.filter(x=>Math.abs(x-center)<=Math.max(20,3*mad));
      const value=limitOffset(median(good));
      return {value,valid:good.length,total:all.length,mad:Math.round(mad),
        stable:good.length>=min&&mad<=(index===0?65:40)&&Math.abs(center)<=525};
    }
  };
}
export function suggestion(a,b){
  if(!a?.stable||!b?.stable||Math.abs(a.value-b.value)>20)return null;
  return limitOffset((a.value+b.value)/2);
}

// Map a performance timestamp to the sample playing at the output. A stale
// output timestamp (suspended context, changing sink) is not another delay
// to subtract. In that case the old context clock remains usable.
export function outputTime(ctx,now,stamp=now){
  const time=ctx.currentTime;
  let pair;
  try{pair=ctx.getOutputTimestamp?.();}catch{/* driver is changing */}
  const event=Number.isFinite(stamp)&&stamp>0?clamp(stamp,now-500,now):now;
  const elapsed=now-pair?.performanceTime;
  const projected=pair?.contextTime+elapsed/1000;
  const synced=pair?.contextTime>0&&pair?.performanceTime>0&&elapsed>=-30&&elapsed<=350&&
    projected<=time+.01&&time-projected<1;
  return {seconds:(synced?Math.min(time,projected):time)+(event-now)/1000,synced};
}
