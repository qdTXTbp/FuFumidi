import {segmentable,pagedStage} from './stage-pages.js';
import { enhancedStage } from './scenes/adapter.js';
import { sceneSnapshot } from './scenes/settings.js';
import { createCourt } from './stone-court.js';
import { measureMap } from '../measure_map.js';
import { pedalRelease, vizTrackColor } from '../viz.js';
import { noteColorOf } from './state/colors.js';
import { mapFuFumidiSong, prepareOrchestraSong, drawOrchestra } from './replica/A/index.mjs';
import { mapSongToB, createBRenderer } from './replica/B/index.js';

// Both stage renderers use the same preferences in the live and video paths.
export function stagePrefs(p={}) {
  return {
    ...(p.scenes?{scenes:sceneSnapshot(p.scenes)}:{}),
    aScene:p.aScene==='court' ? 'court' : 'classic',
    aLabels:['auto','all','off'].includes(p.aLabels) ? p.aLabels : 'auto',
    aFocus:p.aFocus !== false, aVoices:p.aVoices === true, aPulse:p.aPulse === true,
    bTilt:[45,60,75].includes(p.bTilt) ? p.bTilt : 60,
    bLinkMode:p.bLinkMode === 'lookahead' ? 'lookahead' : 'greedy',
    bSingleArc:p.bSingleArc === true, bSustain:p.bSustain !== false, bBalance:p.bBalance !== false,
  };
}

// Match the waterfall's color logic before camera, pedal or exposure effects.
// A track or one of the 128 pitches/velocities normally needs one conversion.
function stageColors(song, fx) {
  const tracks = song.tracks.map((_, i) => vizTrackColor(song, i));
  const mode = fx?.colorMode || fx?.colorBy || 'track';
  const cache = new Map();
  return (index, pitch, vel) => {
    const key = mode === 'track' ? index : mode === 'vel' ? vel : pitch;
    if (!cache.has(key)) cache.set(key, noteColorOf(fx, { color: tracks[index], pitch, vel }));
    return cache.get(key);
  };
}

function assignLanes(notes,profiles) {
  const parts = new Map((profiles||[]).filter(v=>!v.drum).map(v=>[v.key,{key:v.key,total:v.pitch,count:v.count}]));
  for (const n of notes) {
    if (n.isDrum) { n.lane = 9; continue; }
    const key = n.track*16 + n.channel;
    if (!parts.has(key)) parts.set(key,{key,total:0,count:0});
    const group = parts.get(key);
    if(!profiles) {group.total += n.pitch;group.count++;}
  }
  const ordered = [...parts.values()].sort((a,b) => a.total/a.count-b.total/b.count || a.key-b.key);
  ordered.forEach((g,i) => { g.lane = Math.floor(i*Math.min(9,ordered.length)/ordered.length); });
  for (const n of notes) if (!n.isDrum) n.lane = parts.get(n.track*16+n.channel).lane;
}

export function prepareStoneStage(song,opts={}) {
  if(segmentable(song))return pagedStage(song,page=>prepareStoneStage(page,opts));
  const original=()=>originalStone(song,opts);
  return enhancedStage(song,opts.aScene==='court'?'court':'classic',opts,original) || original();
}

function originalStone(song,opts) {
  const mapped = mapFuFumidiSong(song);
  // Only the old court accepts event colours. The upstream A and B palettes
  // stay intact; selected palettes are consumed by the enhanced timeline.
  if (opts.aScene === 'court') {
    const color = stageColors(song, opts.fx);
    for (const n of mapped.notes) n.color = color(n.track, n.pitch, Math.round(n.velocity * 127));
  }
  if (opts.aScene !== 'court' && opts.aVoices) assignLanes(mapped.notes,song.profiles);
  const meter = measureMap(song);
  const weights = new Map();
  if (opts.aPulse && song.secToTick) {
    for (const n of mapped.notes) {
      const tick = Math.round(song.secToTick(n.start));
      const bar = meter.at(meter.indexAt(tick));
      if (tick-bar.start > Math.min(song.tpb/8,bar.length/8)) continue;
      // Strong ensembles affect framing only up to a fixed ceiling.
      weights.set(bar.index,Math.min(1,(weights.get(bar.index)||0)+n.velocity*.6));
    }
  }
  const court = opts.aScene === 'court' ? createCourt(mapped,song,meter,opts) : null;
  const score = court ? null : prepareOrchestraSong(mapped,{terraces:opts.aVoices});
  return {score,draw(ctx,sec,w,h) {
    let zoom = 1;
    const reduced = typeof document !== 'undefined' && document.documentElement.classList.contains('reduce-motion');
    if (opts.aFocus && opts.aPulse && weights.size && !reduced && song.baseSec) {
      const bar = meter.at(meter.indexAt(song.secToTick(sec)));
      const elapsed = sec-song.baseSec(bar.start);
      const duration = Math.min(.85,song.baseSec(bar.end)-song.baseSec(bar.start));
      if (duration >= .32 && elapsed >= 0 && elapsed < duration)
        zoom += .015 * (weights.get(bar.index)||0) * Math.sin(Math.PI*elapsed/duration)**2;
    }
    ctx.save();
    try {
      if (court) return court.draw(ctx,sec,w,h,zoom,reduced);
      if (zoom !== 1) {
        ctx.translate(w*(1-zoom)*.5,h*(1-zoom)*.5);
        ctx.scale(zoom,zoom);
      }
      return drawOrchestra(ctx,sec,score,w,h,{
        labels:opts.aLabels==='off'?false:opts.aLabels,focus:opts.aFocus,useCurrentTransform:true,
      });
    } finally { ctx.restore(); }
  }};
}

// All changes are transient renderer inputs. Neither velocity nor note ends in
// the MIDI document are altered. Equal onsets receive equal exposure scaling.
export function trailEvents(song,opts) {
  const mapped = mapSongToB(song,{
    neoTrailTilt:opts.bTilt, neoTrailLinkMode:opts.bLinkMode, neoTrailSingleArc:opts.bSingleArc,
    stableCamera:opts.bBalance,
  });
  const events = mapped.events;
  const release = opts.bSustain && song.secToTick && song.baseSec ? pedalRelease(song) : null;
  const retrigger = new Map();
  let lo=events.length,hi=events.length;
  for (let i=events.length-1;i>=0;i--) {
    const e=events[i];
    const key=(e.trackIndex*16+e.channel)*128+e.pitch;
    if (release && !e.isDrum) {
      const end = Math.round(song.secToTick(e.end));
      const lifted = release({end,ch:e.channel},song.tracks[e.trackIndex]);
      const cap = retrigger.get(key) ?? Infinity;
      e.end = Math.max(e.end,Math.min(cap,song.baseSec(lifted)));
      e.duration = e.end-e.start;
      retrigger.set(key,e.start);
    }
    if (opts.bBalance) {
      while (lo && events[lo-1].start >= e.start-.10) lo--;
      while (hi && events[hi-1].start > e.start+.10) hi--;
      const exposure = Math.min(1,Math.sqrt(8/Math.max(1,hi-lo)));
      e.displayVelocity = Math.max(.06, e.velocity*exposure);
    }
  }
  return mapped;
}
export function prepareLightStage(song,opts={},fps) {
  if(segmentable(song))return pagedStage(song,page=>prepareLightStage(page,opts,fps));
  const original=()=>originalLight(song,opts,fps);
  return enhancedStage(song,'trail',opts,original) || original();
}
function originalLight(song,opts,fps) {
  const {events,options} = trailEvents(song,opts);
  if (fps>0) options.fixedDeltaTime = 1/fps;
  return createBRenderer(events,options);
}
