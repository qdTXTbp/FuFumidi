// Original non-pitched UI gestures. The short contact sound, body resonance and
// surface noise are combined offline into a single one-shot. No score note,
// sample pack or pitch-tracking work is involved in a live input callback.
const materials={
  //           ms  attack Hz  end Hz  decay  inharmonic mode  noise  contact  seed
  clear:      [ 30, 1780,  740, 5.4, 2.43, .18, .69,  41],
  beat:       [ 58,  525,  122, 5.1, 2.91, .21, .79,  43],
  piano:      [ 38, 1430,  840, 5.6, 2.67, .22, .52,  47],
  musicbox:   [ 68, 2200, 1960, 4.9, 2.56, .07, .34,  53],
  guitar:     [ 42, 1140,  430, 5.7, 2.32, .42, .85,  59],
  strings:    [ 66,  950,  580, 5.1, 3.14, .52, .31,  61],
  flute:      [ 54, 1360, 1560, 5.2, 1.76, .65, .26,  67],
  hit:        [ 55, 1810, 1160, 5.2, 2.29, .06, .28,  71],
  good:       [ 42, 1070,  630, 6.2, 2.38, .24, .36,  73],
  hold:       [ 74,  870,  445, 4.6, 2.76, .26, .51,  79],
  tail:       [ 85,  920, 1810, 4.7, 2.62, .10, .22,  83],
  combo:      [104, 2450, 2620, 4.6, 1.79, .09, .15,  89],
  wrong:      [ 64,  358,  142, 6.2, 2.83, .44, .52,  97],
  break:      [102,  405,   86, 5.1, 2.41, .53, .79, 101],
};

export function transient(kind,rate){
  if(!Object.hasOwn(materials,kind)||!Number.isFinite(rate)||rate<8000||rate>384000)throw RangeError('cue');
  const [ms,f0,f1,decay,ratio,noise,impact,seed]=materials[kind];
  const data=new Float32Array(Math.round(ms*.001*rate));
  const dt=1/rate,step=2*Math.PI*dt;
  // Two rate-independent one-poles turn deterministic noise into a dry edge.
  const fast=1-Math.exp(-4900*step),slow=1-Math.exp(-1450*step);
  let x=seed*197,lo=0,hi=0,phase=0,mode=0,peak=0;
  for(let i=0;i<data.length;i++){
    const t=i*dt,u=i/data.length;
    const window=Math.min(1,t/.00048,(data.length-1-i)*dt/.0035);
    x=(Math.imul(x,1664525)+1013904223)|0;
    hi+=fast*(x/2147483648-hi);lo+=slow*(hi-lo);
    const grain=hi-lo;
    const freq=f1+(f0-f1)*Math.exp(-6*u);
    const body=Math.sin(phase)+.32*Math.sin(mode)*Math.exp(-4*u);
    phase+=step*freq;
    mode+=step*Math.min(rate*.44,ratio*freq);
    const touch=(grain*1.1+.48*Math.sin(phase*1.53))*impact*Math.exp(-t/.0019);
    const resonance=((1-noise)*body+noise*grain*2.1)*Math.exp(-decay*u);
    // A quieter second texture distinguishes sustained pressure, release,
    // milestones and broken streaks without generating a second perceived tap.
    let detail=0;
    if(kind==='hold')detail=.32*Math.sin(mode)*u*11*Math.exp(-8*u);
    if(kind==='tail')detail=.22*Math.sin(mode)*u*15*Math.exp(-6*u);
    if(kind==='combo')detail=.34*Math.sin(mode)*u*13*Math.exp(-5*u);
    if(kind==='break')detail=.84*grain*u*16*Math.exp(-7*u);
    data[i]=window*(touch+resonance+detail);
    peak=Math.max(peak,Math.abs(data[i]));
  }
  const scale=.77/peak;
  for(let i=0;i<data.length;i++)data[i]*=scale;
  return data;
}

const banks=new WeakMap();
export function impacts(ctx){
  if(banks.has(ctx))return banks.get(ctx);
  const buffers={};
  for(const kind of Object.keys(materials)){
    const data=transient(kind,ctx.sampleRate);
    const buffer=ctx.createBuffer(1,data.length,ctx.sampleRate);
    buffer.getChannelData(0).set(data);
    buffers[kind]=buffer;
  }
  banks.set(ctx,buffers);
  return buffers;
}
