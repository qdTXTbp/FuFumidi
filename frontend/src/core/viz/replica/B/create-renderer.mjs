/* FuFumidi adapter only. All scene math, drawing, motion and particles come from MIT JMBox Neo Trail.
 * Adapted from FuFumidi B package `jmbox/create-renderer.mjs` so FuFumidi can feed
 * its own song structure (`frontend/src/core/midi.js`) directly into the replica.
 * See README.md and vendor/LICENSE-JMBox-WebUI.txt in this directory. */
import { surfaceScale } from '../../../rhythm/surface-scale.js';
import { NeoRenderer } from './vendor/neo-renderer.mjs';
import { mapSongToB } from './from-song.mjs';

export const logicalWidth = 1280, logicalHeight = 720;
export const upstreamCommit = '6355b998e7c2182c1db8b0f81a99a5ffa6478dd5';
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

/** Source-compatible B events → JMBox MIDI data. Events use seconds + velocity 0..1. */
export function toJMBoxMidi(events, options = {}) {
  const channels = Array.from({ length: 16 }, () => ({ notes: [] }));
  let lastEventTime = 0;
  for (const e of events ?? []) {
    const startTime = Number(e.start ?? e.t);
    const pitch = Number(e.pitch ?? e.p ?? e.midi);
    const stopTime = Number(e.end ?? startTime + Number(e.duration ?? e.d ?? .1));
    if (!Number.isFinite(startTime) || !Number.isFinite(stopTime) || !Number.isInteger(pitch) || pitch < 0 || pitch > 127 || startTime < 0) continue;
    const v = Number(e.displayVelocity ?? e.velocity ?? e.v ?? .7);
    const midiVelocity = clamp(Math.round(Number.isFinite(v) ? v * 127 : 90), 1, 127);
    const channel = Number(e.channel ?? e.c ?? 0);
    channels[Number.isInteger(channel) ? clamp(channel, 0, 15) : 0].notes.push({
      startTime, stopTime: Math.max(startTime, stopTime), pitch, midiVelocity,
    });
    lastEventTime = Math.max(lastEventTime, stopTime);
  }
  const explicit = Number(options.duration);
  if (Number.isFinite(explicit)) lastEventTime = Math.max(lastEventTime, explicit);
  const resolution = Number(options.ticksPerQuarter ?? options.resolution) || 480;
  const tempoTrack = (options.tempos ?? options.tempoMap ?? [])
    .filter(x => Number.isFinite(x.tick) && Number.isFinite(x.time) && x.bpm > 0)
    .map(x => ({ timing: x.tick, time: x.time, value: x.bpm }))
    .sort((a, b) => a.timing - b.timing);
  const beatTrack = (options.meter ?? [])
    .filter(x => Number.isFinite(x.tick) && Number.isFinite(x.numerator) && Number.isFinite(x.denominator) && x.numerator > 0 && x.denominator > 0)
    .map(x => ({ timing: x.tick, value: [x.numerator, x.denominator] }))
    .sort((a, b) => a.timing - b.timing);
  return { channels, lastEventTime, header: { resolution }, tempoTrack, beatTrack };
}

/**
 * Create the JMBox Neo Trail renderer from B events (source-compatible API).
 * render(ctx, t, width, height): width/height are logical (CSS) pixels in the same
 * coordinate space as ctx's current transform; the internal canvas is resized on
 * demand (orientation-aware, bounded by the host) and drawn into ctx with drawImage.
 * seek(t): discards transient state; the next render() paints the frame.
 * dispose(): releases renderer state; render()/seek() become no-ops afterwards.
 */
export function createBRenderer(events = [], options = {}) {
  const data = toJMBoxMidi(events, options);
  const canvas = document.createElement('canvas');
  const initial = surfaceScale(logicalWidth,logicalHeight,Math.min(2,globalThis.window?.devicePixelRatio || 1)) /
    Math.min(2,globalThis.window?.devicePixelRatio || 1);
  let w = logicalWidth*initial, h = logicalHeight*initial;
  let disposed = false;
  // A real isolated canvas retains the exact upstream context and works with host canvases that
  // are hidden, already transformed, or have other layers. Upstream resize reads this rectangle.
  canvas.getBoundingClientRect = () => ({ width: w, height: h });
  const settings = {
    rendererMode: 'neo-trail',
    ...(options.ticksPerSecond ? { showBarLines: false } : {}),
    ...Object.fromEntries(['neoTrailTilt', 'neoTrailSingleArc', 'neoTrailLinkMode', 'neoLegacyPalette', 'showBarLines', 'maxNoteDuration', 'fixedDeltaTime']
      .filter(k => options[k] != null).map(k => [k, options[k]])),
  };
  const neo = new NeoRenderer(canvas, settings);
  neo.resize(); // first layout/first frame (empty score); setMidiData then installs the score
  neo.setMidiData(data);
  if (options.stableCamera) {
    // The upstream initializer randomizes both fields for every new canvas.
    // Keep the seed local. Seeking and recreating the export renderer must
    // reproduce the same sky without touching the host's random generator.
    let seed = 0x17a5b47;
    function sample() {
      seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
      return seed / 4294967296;
    }
    for (const star of neo._mode.stars) {
      star.x=sample(); star.y=sample();
      star.s=.6+1.1*sample(); star.p=2*Math.PI*sample();
    }
    for (const mote of neo._mode.dust) {
      mote.x=3.2*sample()-1.6; mote.t0=11*sample(); mote.c=sample()<.5;
    }
  }
  const notes = data.channels.reduce((sum, c) => sum + c.notes.length, 0);
  const dur = Number(options.duration);
  let previousTime, paintedTime;
  // Sample the local pitch centre from score time, independent of the last
  // rendered frame. This also avoids sweeping across the screen on a seek.
  function cameraAt(time) {
    const {notes,lo,hi} = neo.score;
    let a=0,b=notes.length;
    while (a<b) {
      const mid=(a+b)>>>1;
      if (notes[mid].start<time-1) a=mid+1;
      else b=mid;
    }
    let sum=0, weight=0;
    for (let i=a;i<notes.length && notes[i].start<time+1.5 && i<a+512;i++) {
      const n=notes[i];
      if (n.ch===9) continue;
      const x=(n.start-time+1)/2.5;
      const w=Math.sin(Math.PI*x)**2*(.3+.7*n.vel/127);
      sum += ((n.note-lo)/Math.max(1,hi-lo)*2-1)*w;
      weight+=w;
    }
    const center=.63*sum/Math.max(.25,weight);
    const mode=neo._mode;
    const end=Number.isFinite(mode.endT) ? clamp((time-mode.endT+3)/6,0,1) : 0;
    return end ? center+(mode.endX-center)*end : center;
  }

  // Reset the native renderer's transient state on transport seeks. The ordinary
  // forward frame path calls the original renderer without modifying its scene state.
  function seek(t) {
    if (disposed || !Number.isFinite(t)) return;
    const time = Math.max(0, t);
    neo.particles.length = 0;
    neo.energy = 0;
    neo._mode.layout(neo); // resets the Trail camera and mode layout (vendor API)
    neo._resync(time);
    neo.playing = false;
    previousTime = time;
    paintedTime = undefined;
  }

  return Object.freeze({
    width: logicalWidth,
    height: logicalHeight,
    duration: Number.isFinite(dur) ? Math.max(0, dur) : data.lastEventTime + .65,
    getStats: () => ({
      duration: data.lastEventTime, notes, engine: 'JMBox Neo Trail', upstreamCommit,
    }),
    render(ctx, t, width = logicalWidth, height = logicalHeight) {
      if (disposed || !ctx || !Number.isFinite(t) || !(width > 0 && height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return;
      const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
      const m = ctx.getTransform?.();
      const desired = m ? Math.max(Math.hypot(m.a,m.b),Math.hypot(m.c,m.d)) : dpr;
      const scale = surfaceScale(width,height,desired);
      const rw = Math.max(1, Math.round(width * scale)) / dpr;
      const rh = Math.max(1, Math.round(height * scale)) / dpr;
      if (w !== rw || h !== rh || neo.dpr !== dpr) {
        w = rw; h = rh; paintedTime = undefined;
        neo.resize(); // upstream reads our getBoundingClientRect and rebuilds its buffers
      }
      if (previousTime != null && (t < previousTime - .001 || t - previousTime > .45)) seek(t);
      if (paintedTime !== t) {
        if (options.stableCamera) {
          neo._mode.cam = cameraAt(t);
          // The Trail mode integrates its own second camera move with delta.
          // Its drawing uses absolute score time, so suppress only this drift.
          neo.settings.fixedDeltaTime = 0;
        }
        neo.renderFrame(t);
        previousTime = paintedTime = t;
      }
      ctx.drawImage(canvas, 0, 0, width, height);
    },
    seek,
    dispose() {
      if (disposed) return;
      disposed = true;
      neo.dispose();
    },
  });
}

/** FuFumidi song entry point: maps the song structure and returns the same renderer API. */
export function createSongRenderer(song, options = {}) {
  const mapped = mapSongToB(song, options);
  return createBRenderer(mapped.events, mapped.options);
}
export const createBRendererFromSong = createSongRenderer;

export default createBRenderer;
