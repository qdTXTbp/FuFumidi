import { buildFxChain } from './track_fx.js';

export const groups = ['midi','voice','audio','backing'];
const clamp = (v,lo,hi) => Math.min(hi,Math.max(lo,Number(v)||0));
const linear = db => db <= -60 ? 0 : 10 ** (db/20);
export function mixSettings(data) {
  const out = { mono:!!data?.mono, limit:!!data?.limit };
  for (const id of [...groups,'master']) {
    const ch = data?.[id];
    out[id] = { gain:clamp(ch?.gain,-60,12), pan:clamp(ch?.pan,-1,1),
      send: id==='master' ? 0 : clamp(ch?.send,0,1), mute:!!ch?.mute, solo:id!=='master' && !!ch?.solo };
  }
  return out;
}
export function busTail(settings) {
  return settings && groups.some(id => settings[id]?.send > 0) ? 2 : 0;
}

// Acyclic by construction. Track outputs can only enter a group. Sends feed the return once.
export function createMixGraph(ctx,settings,nodes,live=false) {
  if (!settings) return null;
  const meters = {}, strips = {};
  const remember = node => { nodes?.push(node); return node; };
  // Monitor level is downstream of metering and limiting and never printed into an export.
  const monitor = live ? remember(ctx.createGain()) : null;
  if (monitor) monitor.connect(ctx.destination);
  const destination = monitor || ctx.destination;
  const master = remember(ctx.createGain());
  const fold = remember(ctx.createGain());
  let output = fold;
  const limiter = ctx.createDynamicsCompressor && remember(ctx.createDynamicsCompressor());
  if (limiter) {
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = .003;
    limiter.release.value = .075;
  }
  const makeStrip = (id,input,target) => {
    const gain = remember(ctx.createGain());
    input.connect(gain);
    let tail = gain;
    const panner = ctx.createStereoPanner && remember(ctx.createStereoPanner());
    if (panner) { gain.connect(panner); tail = panner; }
    tail.connect(target);
    if (live && ctx.createAnalyser) {
      const meter = remember(ctx.createAnalyser());
      meter.fftSize = 1024;
      tail.connect(meter);
      meters[id] = {meter, data:new Float32Array(meter.fftSize)};
    }
    return {input,gain,panner,tail};
  };
  strips.master = makeStrip('master',master,fold);
  for (const id of groups) strips[id] = makeStrip(id,remember(ctx.createGain()),master);
  let aux, limited;
  function update(raw) {
    const mix = mixSettings(raw);
    if (limited !== mix.limit) {
      if (limited != null) { output.disconnect(); limiter?.disconnect(); }
      limited = mix.limit;
      if (limited && limiter) { output.connect(limiter); limiter.connect(destination); }
      else output.connect(destination);
    }
    fold.channelCountMode = 'explicit';
    fold.channelCount = mix.mono ? 1 : 2;
    if (!aux && busTail(mix)) {
      aux = buildFxChain(ctx,[{type:'reverb', enabled:true, params:{mix:1,seconds:2,decay:2.5}}]);
      nodes?.push(...aux.nodes);
      aux.output.connect(master);
      for (const id of groups) {
        const strip = strips[id];
        strip.send = remember(ctx.createGain());
        strip.tail.connect(strip.send);
        strip.send.connect(aux.input);
      }
    }
    const solo = groups.some(id => mix[id].solo);
    for (const [id,strip] of Object.entries(strips)) {
      const channel = mix[id];
      const muted = channel.mute || (id !== 'master' && solo && !channel.solo);
      strip.gain.gain.value = muted ? 0 : linear(channel.gain);
      if (strip.panner) strip.panner.pan.value = channel.pan;
      if (strip.send) strip.send.gain.value = channel.send;
    }
  }
  function peaks() {
    const values = {};
    for (const [id,{meter,data}] of Object.entries(meters)) {
      meter.getFloatTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak,Math.abs(v));
      values[id] = Math.max(-90,20*Math.log10(peak));
    }
    return values;
  }
  update(settings);
  const setVolume = value => {
    if (monitor) monitor.gain.value = clamp(value,0,1);
  };
  return {update,peaks,setVolume,input:id => (strips[groups.includes(id) ? id : 'audio']).input};
}
