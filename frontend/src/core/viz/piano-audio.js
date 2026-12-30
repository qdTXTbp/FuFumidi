import { playVoice } from '../synth.js';
import { RhythmBank, rhythmSoundfont } from '../rhythm/soundfont.js';

// Never change the song's channel program or send its sequencer a note-off.
// While a dedicated copy of the selected bank loads, play the local piano
// immediately; a slow bank must never replay an already released gesture.
export function pianoMonitor(ensureAudio, settings) {
  let bus, bank, target, source, ready = false;
  const voices = new Set();
  function close() {
    for (const v of voices) v.stop(true);
    voices.clear();
    bank?.close();
    bus?.disconnect();
    target = bus = source = bank = null;
    ready = false;
  }
  function warm() {
    const {ctx,synth} = ensureAudio();
    const selected = window.__fufumidi_appliedSoundfont || 'internal';
    if (target === synth && selected === source) return;
    close();
    target = synth;
    source = selected;
    bus = ctx.createGain();
    bus.connect(synth.master);
    if (selected === 'internal') return;
    const current = bank = new RhythmBank(ctx,bus);
    rhythmSoundfont().then(async path => {
      if (bank !== current || !path) return;
      const ok = await current.load(path);
      if (bank === current) ready = ok;
      else current.close();
    }).catch(() => { if (bank === current) ready = false; });
  }
  function attack(midi) {
    warm();
    const {ctx} = target;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const fx = settings();
    const velocity = Math.min(127, Math.max(1, +fx.manualVelocity || 90));
    const time = ctx.currentTime;
    bus.gain.setTargetAtTime(Math.max(0,Math.min(1,(fx.manualVolume ?? 75)/100)), time, .002);
    const active = ready && bank ? bank.play({ch:0},midi,velocity,time,time+600,true) : null;
    const live = [];
    const gain = active ? null : ctx.createGain();
    if (gain) {
      gain.gain.value = .52;
      gain.connect(bus);
      playVoice(ctx,time,midi,velocity,'piano',gain,time+600,live);
    }
    const handle = { stop(force = false) {
      if (!voices.delete(handle)) return;
      // A pointer sample may cross many keys. Allow a short audible attack
      // even if the next note-on arrives in this very same audio quantum.
      const delay = force ? 0 : Math.max(0, time+.036-ctx.currentTime);
      if (active) {
        if (delay) setTimeout(active.stop, delay*1000);
        else active.stop();
      } else {
        const end = ctx.currentTime + delay;
        gain.gain.setTargetAtTime(0,end,force ? .003 : .037);
        for (const {o} of live) o.stop(end+(force ? .02 : .21));
        if (live.length) live[0].o.onended = () => gain.disconnect();
      }
    }};
    voices.add(handle);
    return {handle,velocity};
  }
  return { warm, attack, close };
}
