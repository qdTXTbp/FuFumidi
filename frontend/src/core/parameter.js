// Common range/number snapping rules. Anchor to min, including negative values.
function digits(n) {
  const [text, exp] = Math.abs(Number(n)).toString().split('e');
  return Math.min(10,Math.max(0,(text.split('.')[1]?.length || 0)-Number(exp || 0)));
}
export function numericRange({min, max, step}) {
  const lo=Math.min(min,max), hi=Math.max(min,max);
  const quantum=Number.isFinite(step)&&step>0?step:1;
  const precision=Math.max(digits(quantum),digits(lo));
  const ticks=Math.max(0,Math.floor((hi-lo)/quantum+1e-8));
  const at=index=>Number((lo+Math.max(0,Math.min(ticks,index))*quantum).toFixed(precision));
  const index=value=>Math.round((value-lo)/quantum+1e-10);
  const parse=(text, fallback)=>{
    if(text==null||String(text).trim()===''||!Number.isFinite(Number(text)))return fallback;
    return at(index(Number(text)));
  };
  return {lo,hi,quantum,precision,ticks,at,parse,index};
}

// Use the logical axis of the native range. Preserve the grab offset on the thumb.
export function sliderAxis(box,vertical,reversed,length=16) {
  const span=vertical?box.height:box.width;
  const handle=Math.min(length,Math.max(0,span-1));
  const start=(vertical?box.top:box.left)+handle/2;
  const extent=Math.max(1,span-handle);
  const sign=reversed?-1:1;
  return {
    unit:sign/extent,
    relative:point=>(vertical?point.clientY:point.clientX),
    ratio:point=>(reversed?1:0)+sign*((vertical?point.clientY:point.clientX)-start)/extent,
    hit:handle/2/extent
  };
}

// Do not treat high-resolution trackpad deltas as one step per event.
export function wheelTicks(delta,mode,pending=0) {
  if (!Number.isFinite(delta)||delta===0) return {steps:0,rest:pending};
  if(mode===1||mode===2)return {steps:-Math.sign(delta),rest:0};
  const total=-delta+(delta*pending<0?pending:0);
  const steps=Math.trunc(total/50);
  return {steps:Math.sign(steps||0),rest:steps?0:total};
}
