import { Synth } from '../synth.js';
import { pickDefaultSoundfont, shouldLazyLoadDefaultGm } from '../default_soundfont.js';

// The player may not have been opened yet. Resolve the same default without
// constructing the shared transport or changing the user's saved selection.
export async function rhythmSoundfont(host = globalThis.window) {
  if (!host) return null;
  const setting = key => {
    try { return host.localStorage?.getItem(key); } catch { return null; }
  };
  if(host.__fufumidi_appliedSoundfont && host.__fufumidi_appliedSoundfont!=='internal')
    return host.__fufumidi_appliedSoundfont;
  const source = host.__fufumidi_activeSoundfont || setting('fufumidi_soundfont');
  if (source && source !== 'internal') return source;
  const bridge = host.fuBridge;
  if (!bridge) return source==='internal'?null:'web:generaluser';
  if (!shouldLazyLoadDefaultGm({ explicitSource: source, defaultGmFlag: setting('fufumidi_default_gm') })) return null;
  if (bridge.e2e && setting('fufumidi_e2e_audio') !== '1') return null;
  if (host.__fufumidi_defaultGmApplied === host.__fufumidi_appliedSoundfont && host.__fufumidi_defaultGmApplied)
    return host.__fufumidi_defaultGmApplied;
  return pickDefaultSoundfont(await bridge.soundfonts?.list?.())?.path || null;
}

export class RhythmBank {
  constructor(ctx, output) {
    this.engine = new Synth(ctx);
    // Feed the game's own volume, limiter, sink and pause controls exactly once.
    this.engine.compressor.disconnect();
    this.engine.compressor.connect(output);
    this.keys = new Map();
  }
  async load(source) {
    const result = await this.engine.setSoundfont(source);
    this.error=result.error||'';
    return result.using === 'sf2' && this.engine.sf2Ready;
  }
  control(e,time){this.engine.midiEvent(time,e);}
  play(n, pitch, velocity, time, end, manual) {
    const engine = this.engine;
    const ch = Number.isInteger(n.ch) && n.ch >= 0 && n.ch < 16 ? n.ch : n.drum ? 9 : 0;
    const note = { ch, trk: ch, midi: pitch, vel: velocity, prog: n.program ?? 0,
      bank: n.bank ?? 0, isDrum: !!n.drum };
    if (!manual) {
      engine.noteOn(time, note, end);
      return { stop() {} }; // Scheduled voices are stopped together by flush().
    }
    // A held player key can end early. A timed sequencer note-off left behind
    // by a previous strike would release the next strike of the same pitch.
    const id = ch * 128 + pitch;
    this.keys.get(id)?.stop();
    engine._ensureChannelType(ch, note.isDrum);
    if (!note.isDrum) engine._directApplyProgram(ch, note);
    engine.sf2.midiNoteOn(ch, pitch, velocity);
    let timer;
    const handle = { stop: () => {
      if (this.keys.get(id) !== handle) return;
      clearTimeout(timer);
      this.keys.delete(id);
      engine.sf2?.midiNoteOff(ch, pitch);
    } };
    this.keys.set(id, handle);
    timer = setTimeout(handle.stop, Math.max(40, (end - engine.ctx.currentTime) * 1000));
    return handle;
  }
  flush() {
    for (const held of this.keys.values()) held.stop();
    this.engine.allStop();
  }
  close() {
    this.flush();
    this.engine.clearSf2();
    this.engine.compressor.disconnect();
  }
}
