// Each gesture is a single baked one-shot. A dry contact leads into a swept,
// damped body. The two are centred so the attack survives a mono downmix.
// No instrument samples, song pitches or per-note synthesis in the input path.
const materials={
  //        length ms  start/end Hz   decay ms  mode   air  touch seed
  clear:      [ 30, 2250,  815,  4.3, 2.13, .21, .84,  41],
  beat:       [ 58,  635,  130,  9.4, 2.91, .15, .76,  43],
  piano:      [ 38, 1490,  830,  6.8, 2.67, .22, .52,  47],
  musicbox:   [ 68, 2330, 1720, 12.7, 2.56, .07, .34,  53],
  guitar:     [ 42, 1140,  430,  7.1, 2.32, .42, .85,  59],
  strings:    [ 66,  950,  580, 11.8, 3.14, .52, .31,  61],
  flute:      [ 54, 1360, 1560, 10.4, 1.76, .65, .26,  67],
  hit:        [ 55, 1430, 2220,  6.8, 2.39, .09, .24,  71],
  good:       [ 42, 1260,  615,  5.7, 2.38, .29, .34,  73],
  hold:       [ 74, 1220,  465, 13.3, 2.76, .20, .41,  79],
  tail:       [ 85,  760, 2010, 12.9, 2.62, .09, .14,  83],
  combo:      [104, 1830, 2960, 11.1, 1.79, .12, .17,  89],
  wrong:      [ 64,  480,  155,  8.1, 2.83, .41, .33,  97],
  break:      [102,  505,   97, 16.6, 2.41, .46, .42, 101],
  select:     [ 43, 1640,  955,  6.7, 2.25, .19, .57, 103],
  enter:      [ 98,  530, 1360, 15.2, 2.18, .13, .21, 107],
  result:     [182,  540, 1550, 19.0, 2.72, .06, .08, 109],
  failed:     [112,  560,  210, 16.5, 2.85, .24, .18, 113],
};

// Irregular, very short grains, never a sequence of notes. Only the fine
// spray spreads sideways. Keep its polarity and the same onset in both ears.
const spray={
  //       offset ms, length ms, centre Hz, weight, balance
  hit:    [[1.6,4,4920,.20,0]],
  tail:   [[7,7,4260,.22,-.25],[16,6,5510,.13,.43]],
  combo:  [[5,6,5100,.32,.25],[13,8,3380,.23,-.52],[29,6,4690,.16,.53],[43,8,5820,.10,-.48]],
  enter:  [[10,8,2980,.21,.34],[23,7,4650,.14,-.31]],
  result: [[9,9,3850,.20,-.19],[21,7,5480,.21,.37],[40,10,3230,.18,-.51],
           [66,8,4760,.14,.58],[82,9,5790,.10,-.54],[119,11,3850,.06,.60]],
};

function render(kind,rate){
  if(!Object.hasOwn(materials,kind)||!Number.isFinite(rate)||rate<8000||rate>384000)throw RangeError('cue');
  const [ms,f0,f1,decay,ratio,noise,impact,seed]=materials[kind];
  const data=new Float32Array(Math.round(ms*.001*rate));
  const step=2*Math.PI/rate,limit=rate*.43;
  const soft=kind==='result'||kind==='failed';
  const dark=soft||kind==='break'||kind==='wrong';
  const attack=soft ? 1.65 : dark ? .72 : .32;
  const fast=1-Math.exp(-(dark?2450:5650)*step),slow=1-Math.exp(-(dark?610:1580)*step);
  const noiseGain=Math.sqrt(rate/48000);
  let x=seed*197,lo=0,hi=0,phase=0,mode=0;
  function grain(){
    x=(Math.imul(x,1664525)+1013904223)|0;
    hi+=fast*(x/2147483648-hi);lo+=slow*(hi-lo);
    return (hi-lo)*noiseGain;
  }
  for(let i=0;i<data.length;i++){
    const t=i*1000/rate,u=t/decay;
    const window=Math.min(1,t/attack,(data.length-1-i)*1000/rate/3.5);
    const edge=grain(),damping=Math.exp(-u);
    const freq=f1+(f0-f1)*damping;
    const partial=Math.sin(mode);
    const touch=(1.65*edge+.46*partial)*impact*Math.exp(-t/1.55);
    const body=(1-noise)*(Math.sin(phase)+.31*partial*damping)+noise*edge*2.2;
    // Pressure settles into the surface. A broken streak gives way to a
    // short dull scrape instead of a loud fault buzzer.
    const texture=kind==='hold' ? .46*partial*u : kind==='break' ? 2.1*edge*u : 0;
    data[i]=window*(touch+(body+texture)*damping);
    phase+=step*freq;
    mode+=step*Math.min(limit,ratio*freq);
  }
  const grains=spray[kind]||[];
  const channels=grains.length>1?[data,data.slice()]:[data];
  for(const [delay,length,hz,amount,pan] of grains){
    const start=Math.round(delay*rate*.001),size=Math.round(length*rate*.001);
    let angle=0;
    for(let j=0;j<size;j++){
      const u=j/size;
      const arc=Math.sin(Math.PI*u);
      const light=amount*arc*arc*(.78*Math.sin(angle)+grain());
      data[start+j]+=light*(1-pan);
      if(channels[1])channels[1][start+j]+=light*(1+pan);
      angle+=step*Math.min(limit,hz*(1.17-.36*u));
    }
  }
  let peak=0;
  for(const ch of channels)for(let i=0;i<ch.length;i++)peak=Math.max(peak,Math.abs(ch[i]));
  const scale=.77/peak;
  for(const ch of channels)for(let i=0;i<ch.length;i++)ch[i]*=scale;
  return channels;
}

export function transient(kind,rate){return render(kind,rate)[0];}

// Preview, gameplay and results use separate contexts. Reuse only the most
// recent device-rate PCM, never any user's clip or a previous context's nodes.
let bakedRate=0,baked;
const banks=new WeakMap();
export function impacts(ctx){
  if(banks.has(ctx))return banks.get(ctx);
  if(bakedRate!==ctx.sampleRate||!baked){
    baked=Object.keys(materials).map(kind=>[kind,render(kind,ctx.sampleRate)]);
    bakedRate=ctx.sampleRate;
  }
  const buffers={};
  for(const [kind,channels] of baked){
    const buffer=ctx.createBuffer(channels.length,channels[0].length,ctx.sampleRate);
    channels.forEach((data,i)=>buffer.getChannelData(i).set(data));
    buffers[kind]=buffer;
  }
  banks.set(ctx,buffers);
  return buffers;
}
