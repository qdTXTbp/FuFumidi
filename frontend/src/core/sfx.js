// Original interface samples, generated offline with scripts/generate-ui-sfx.mjs.
// Inline WAVs also work from the installed file:// UI without a fetch or a network request.
import { reactive } from 'vue';
import clickUrl from '../assets/sfx/fu-click.wav?inline';
import navigateUrl from '../assets/sfx/fu-navigate.wav?inline';
import toggleUrl from '../assets/sfx/fu-toggle.wav?inline';
import toggle_offUrl from '../assets/sfx/fu-toggle-off.wav?inline';
import adjustUrl from '../assets/sfx/fu-adjust.wav?inline';
import notifyUrl from '../assets/sfx/fu-notify.wav?inline';
import successUrl from '../assets/sfx/fu-success.wav?inline';
import errorUrl from '../assets/sfx/fu-error.wav?inline';
import complete_brightUrl from '../assets/sfx/fu-complete-bright.wav?inline';
import complete_softUrl from '../assets/sfx/fu-complete-soft.wav?inline';
import complete_shortUrl from '../assets/sfx/fu-complete-short.wav?inline';

export const SFX_KEY = 'fufumidi_sfx_v1';
export const SFX_SOURCE = 'FuFumidi';

export const SFX_CATEGORIES = [
  { id:'ui', defaultVolume:.46, defaultEnabled:true },
  { id:'task', defaultVolume:.78, defaultEnabled:true },
  { id:'chime', defaultVolume:.85, defaultEnabled:true },
];

export const SFX_SCHEMES = {
  light:     { master:.55, ui:.25, task:.55, chime:.65, style:'soft' },
  standard:  { master:.8, ui:.46, task:.78, chime:.85, style:'bright' },
  immersive: { master:1, ui:.68, task:.86, chime:.95, style:'bright' },
};

// Normalized peaks, deliberately gentler UI transients than completion notices.
export const SFX_CUES = {
  click:           { url:clickUrl, gain:.55, gap:37 },
  navigate:        { url:navigateUrl, gain:.6, gap:55 },
  toggle:          { url:toggleUrl, gain:.55, gap:42 },
  toggle_off:      { url:toggle_offUrl, gain:.55, gap:42 },
  adjust:          { url:adjustUrl, gain:.43, gap:58 },
  notify:          { url:notifyUrl, gain:.48, gap:550 },
  success:         { url:successUrl, gain:.64, gap:240 },
  error:           { url:errorUrl, gain:.69, gap:220 },
  complete_bright: { url:complete_brightUrl, gain:.59, gap:320 },
  complete_soft:   { url:complete_softUrl, gain:.67, gap:300 },
  complete_short:  { url:complete_shortUrl, gain:.64, gap:180 },
};

function defaults() {
  return {
    v:3, enabled:true, master:SFX_SCHEMES.standard.master, scheme:'standard', chimeStyle:'bright',
    categories:Object.fromEntries(SFX_CATEGORIES.map(c=>[c.id,{enabled:c.defaultEnabled,volume:c.defaultVolume}])),
    events:{adjust:true, notify:true, success:true, error:true},
  };
}

function clamp(n,min,max) { return Math.max(min,Math.min(max,Number(n)||0)); }
const has = (obj,key) => Object.prototype.hasOwnProperty.call(obj,key);
function normalize(raw) {
  const d = defaults();
  const src = raw && typeof raw === 'object' ? raw : {};
  d.enabled = src.enabled !== false;
  d.master = clamp(src.master ?? d.master,0,1);
  if (src.scheme === 'custom' || has(SFX_SCHEMES,src.scheme)) d.scheme = src.scheme;
  if (['bright','soft','short'].includes(src.chimeStyle)) d.chimeStyle = src.chimeStyle;
  for (const c of SFX_CATEGORIES) {
    const item = src.categories?.[c.id];
    d.categories[c.id] = { enabled:item?.enabled !== false, volume:clamp(item?.volume ?? c.defaultVolume,0,1) };
  }
  for (const key of Object.keys(d.events)) d.events[key] = src.events?.[key] !== false;
  // Preserve old category levels and disabled switches. If a former preset's
  // values don't match the new mix, label those preserved values as custom.
  const preset = SFX_SCHEMES[d.scheme];
  if (preset && (d.master !== preset.master || d.chimeStyle !== preset.style ||
      SFX_CATEGORIES.some(c => d.categories[c.id].volume !== preset[c.id] || !d.categories[c.id].enabled)))
    d.scheme = 'custom';
  return d;
}
function read() {
  try { return normalize(JSON.parse(localStorage.getItem(SFX_KEY) || 'null')); }
  catch { return defaults(); }
}
export const sfxConfig = reactive(read());
export function saveSfxConfig(patch = null) {
  if (patch && typeof patch === 'object') Object.assign(sfxConfig,normalize({...sfxConfig,...patch}));
  adjustVoices();
  try { localStorage.setItem(SFX_KEY,JSON.stringify(sfxConfig)); } catch { /* Session only. */ }
}
export function setSfxEnabled(value) { sfxConfig.enabled = !!value; saveSfxConfig(); }
export function setSfxMaster(value) { sfxConfig.master = clamp(value,0,1); sfxConfig.scheme='custom'; saveSfxConfig(); }
export function setSfxCategory(id, patch) {
  if (!has(sfxConfig.categories,id)) return;
  const c = sfxConfig.categories[id];
  if (patch?.enabled != null) c.enabled = !!patch.enabled;
  if (patch?.volume != null) c.volume = clamp(patch.volume,0,1);
  sfxConfig.scheme = 'custom';
  saveSfxConfig();
}
export function setSfxEvent(key,on) {
  if (!has(sfxConfig.events,key)) return;
  sfxConfig.events[key] = !!on;
  saveSfxConfig();
}
export function applySfxScheme(id) {
  if (!has(SFX_SCHEMES,id)) return;
  const preset = SFX_SCHEMES[id];
  sfxConfig.scheme = id;
  sfxConfig.master = preset.master;
  sfxConfig.chimeStyle = preset.style;
  for (const c of SFX_CATEGORIES) sfxConfig.categories[c.id].volume = preset[c.id];
  if (SFX_CATEGORIES.some(c => !sfxConfig.categories[c.id].enabled)) sfxConfig.scheme = 'custom';
  saveSfxConfig();
}
export function resetSfx() { Object.assign(sfxConfig,defaults()); saveSfxConfig(); }

function volumeFor(category,key) {
  const c = sfxConfig.categories[category];
  if (!sfxConfig.enabled || !c?.enabled || (category !== 'chime' && sfxConfig.events[key] === false)) return 0;
  return clamp(sfxConfig.master*c.volume*SFX_CUES[key].gain,0,1);
}
function cueFor(name) {
  if (name === 'complete') return 'complete_'+sfxConfig.chimeStyle;
  return has(SFX_CUES,name) ? name : '';
}

// Decode the fixed-format generated files once, in memory. A new buffer source
// per trigger keeps a fast second click from cutting off the preceding release.
const levels = new Map();
const samples = new Map();
const fallbacks = new Map();
const lastAt = new Map();
let context;
let request = 0;
let previewing;
const now = () => globalThis.performance?.now?.() ?? Date.now();
const performanceArea = '.rh-stage[data-rhythm-stage],.rh-take[data-rhythm-stage],.beat-cal,.rec-cal,[data-sfx-dialog]';
function isPerforming() { return !!globalThis.document?.querySelector?.(performanceArea); }
function bufferFor(key) {
  if (samples.has(key)) return samples.get(key);
  // The generator and tests enforce a 44-byte PCM header, mono 48k/16.
  const raw = atob(SFX_CUES[key].url.split(',')[1]);
  const buffer = context.createBuffer(1,(raw.length-44)/2,48000);
  const channel = buffer.getChannelData(0);
  for (let n=0,p=44; n<channel.length; n++,p+=2) {
    const word = raw.charCodeAt(p) | raw.charCodeAt(p+1)<<8;
    channel[n] = (word<<16>>16) / 32768;
  }
  samples.set(key,buffer);
  return buffer;
}
function fallbackFor(key) {
  if (!fallbacks.has(key) && typeof Audio !== 'undefined') {
    const node = new Audio();
    node.preload = 'auto';
    node.src = SFX_CUES[key].url;
    fallbacks.set(key,node);
  }
  return fallbacks.get(key);
}
export function preloadSfx() {
  if (!sfxConfig.enabled || context && context.state !== 'closed') return;
  try {
    if (typeof AudioContext !== 'undefined') {
      context = new AudioContext({latencyHint:'interactive'});
      for (const key of Object.keys(SFX_CUES)) bufferFor(key);
    } else {
      for (const key of Object.keys(SFX_CUES)) fallbackFor(key);
    }
  } catch { /* An unavailable Web Audio device falls back on demand. */ }
}
function unlock() {
  if (!sfxConfig.enabled) return;
  preloadSfx();
  if (context?.state === 'suspended') context.resume().catch(()=>{});
}
function end(node) {
  if (!levels.delete(node)) return;
  if (node === previewing) previewing = null;
  try { if (node.pause) node.pause(); else node.stop(); } catch { /* Already finished. */ }
}
function adjustVoices() {
  if (!sfxConfig.enabled) ++request;
  for (const [node,{gain,key,category}] of levels) {
    const value = volumeFor(category,key);
    if (!value) end(node);
    else if (gain) gain.gain.value = value;
    else node.volume = value;
  }
}
function trigger(key,category,preview) {
  const value = volumeFor(category,key);
  if (!value || isPerforming()) return false;
  if (previewing) end(previewing);
  try {
    if (context?.state === 'running') {
      const buffer = bufferFor(key);
      const node = context.createBufferSource();
      const gain = context.createGain();
      node.buffer = buffer;
      gain.gain.value = value;
      node.connect(gain);
      gain.connect(context.destination);
      node.onended = () => {
        levels.delete(node);
        if (previewing === node) previewing = null;
        node.disconnect();
        gain.disconnect();
      };
      node.start();
      levels.set(node,{gain,key,category});
      if (preview) previewing = node;
      return true;
    }
  } catch { /* Use the same local file in the media element. */ }
  try {
    const node = fallbackFor(key);
    if (!node) return false;
    node.pause();
    node.currentTime = 0;
    node.volume = value;
    const item = {key,category};
    levels.set(node,item);
    node.onended = () => {
      if (levels.get(node) === item) levels.delete(node);
      if (previewing === node) previewing = null;
    };
    if (preview) previewing = node;
    node.play()?.catch?.(()=>{ if (levels.get(node) === item) end(node); });
    return true;
  } catch { return false; }
}

export function playSfx(name, category = 'ui', preview = false) {
  const key = cueFor(name);
  if (!key || !has(SFX_CUES,key) || !volumeFor(category,key) || isPerforming()) return false;
  const time = now();
  const id = category+'/'+key;
  if (!preview && time-(lastAt.get(id) ?? -Infinity) < SFX_CUES[key].gap) return false;
  preloadSfx();
  const token = ++request;
  if (!preview) lastAt.set(id,time);
  if (context?.state === 'suspended') {
    // Never play an old backlog after autoplay is unlocked or a device changes.
    context.resume().then(()=>{
      if (request === token && now()-time < 160) trigger(key,category,preview);
    }).catch(()=>{});
    return true;
  }
  return trigger(key,category,preview);
}
export function previewSfx(name,category) { return playSfx(name,category,true); }
export function playDoneChime(failed = false) {
  return playSfx(failed ? 'error' : 'complete','chime');
}

// Only a committed gesture should make a sound. Block the whole composed path
// so nested icons and labels cannot leak clicks into calibration or playback.
const quiet = '[data-no-sfx],[data-rhythm-key],[data-sfx-preview],[data-sfx-dialog],[data-rhythm-stage],'+
  '.beat-cal,.rh-stage,.rec-cal,.role-refs,.comparison,[inert],[aria-disabled="true"],:disabled,'+
  '[contenteditable="true"],textarea,[role="slider"],[draggable="true"]';
const actionable = 'button,a[href],summary,[role="button"],[role="switch"],[role="tab"],.tab,.nav-item,.side-item,.song-tab,.gp-tab';
export function uiCue(target, type = 'click') {
  if (!target?.closest || target.closest(quiet)) return '';
  if (type === 'change') {
    if (target.matches('input[type="checkbox"],input[type="radio"]')) {
      if (target.parentElement?.closest('[role="switch"]')) return '';
      return target.checked ? 'toggle' : 'toggle_off';
    }
    return target.matches('select,input[type="range"]') ? 'adjust' : '';
  }
  if (target.closest('input,select,option')) return '';
  const button = target.closest(actionable);
  if (!button || button.disabled) return '';
  if (button.matches('[role="tab"],.tab,.nav-item,.side-item,.song-tab,.gp-tab,[data-cover-step]')) return 'navigate';
  const state = button.getAttribute('aria-checked') ?? button.getAttribute('aria-pressed');
  if (state != null) return state === 'true' ? 'toggle_off' : 'toggle';
  if (button.matches('summary')) return button.parentElement?.open ? 'toggle_off' : 'toggle';
  return 'click';
}

export function installSfxClicks() {
  if (typeof document === 'undefined' || document.__fuSfxClickInstalled) return;
  document.__fuSfxClickInstalled = true;
  let gesture;
  const listen = (name,fn) => document.addEventListener(name,fn,{passive:true,capture:true});
  listen('pointerdown', e => {
    gesture = null;
    if (e.isTrusted === false || e.isPrimary === false || e.button !== 0 || !sfxConfig.enabled) return;
    gesture = {id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};
    if (e.target?.closest?.(actionable) && !e.target.closest(quiet)) unlock();
  });
  listen('pointermove',e => {
    if (gesture && gesture.id === e.pointerId && !gesture.moved &&
        Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)>5) gesture.moved=true;
  });
  listen('pointercancel',()=>{ gesture=null; });
  listen('dragstart',()=>{ if (gesture) gesture.moved=true; });
  listen('keydown',e=>{
    gesture=null;
    if ((e.key==='Enter' || e.key===' ') && e.target?.closest?.(actionable) && !e.target.closest(quiet)) unlock();
  });
  const activate = e => {
    if (e.isTrusted === false || !sfxConfig.enabled || e.defaultPrevented || gesture?.moved) return;
    if (e.type === 'click' && (e.button !== 0 || (e.detail>0 && !gesture))) return;
    const cue = uiCue(e.target,e.type);
    if (cue) playSfx(cue,'ui');
  };
  listen('click',activate);
  listen('change',activate);
}
