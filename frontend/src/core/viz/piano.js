// The projection is orthographic along the keys. Rendering and picking use
// the same unpressed key boundaries, so a pressed key never moves out from
// under the pointer. Coordinates are in the drawing canvas's logical units.
import { WHITE_MIDI, ensurePm } from '../viz.js';
import { blackTip, dimensions } from './piano-mesh.js';

export const clip = (n, a, b) => Math.max(a, Math.min(b, n));
export function pianoLayout(width, height, top, first, count, fx = {}) {
  const gap = width / count;
  const tilt = fx.keys3d === false ? 0 : clip(+fx.persp || 0, 0, 1);
  const blackEnd = top + (height - top) * (fx.keys3d === false ? .62 : blackTip * (.986-.028*tilt));
  return { width, height, top, first, count, gap, tilt, blackEnd };
}

export function keyCentre(pitch, layout) {
  const key = ensurePm()[pitch];
  if (!key) return -Infinity;
  const col = key.wkCount - layout.first;
  return (col + (key.isBlack ? keyOffset(col,layout) : .5)) * layout.gap;
}

// Raised black key tops project outward from the camera centre.
function keyOffset(col, layout) {
  return (col / layout.count - .5) * .36 * layout.tilt;
}

export function pickKey(layout, x, y) {
  if (!layout || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const { width, height, top, first, count, gap, blackEnd } = layout;
  if (x < 0 || x >= width || y < top || y >= height) return null;
  const u = x / gap;
  if (y < blackEnd) {
    const j = Math.round(u);
    if (j > 0 && j < count && Math.abs(u - j - keyOffset(j,layout)) <= dimensions.blackHalfWidth) {
      const m = WHITE_MIDI[first + j - 1];
      if (WHITE_MIDI[first + j] === m + 2) return m + 1;
    }
  }
  return WHITE_MIDI[first + Math.floor(u)] ?? null;
}

// Integrate the pointer segment across real key boundaries, including the end
// of the black keys. Index interpolation would invent sharps at the front.
export function crossedKeys(layout, a, b) {
  if (!layout) return [null];
  const dx = b.x - a.x, dy = b.y - a.y;
  const times = [0, 1];
  const add = f => { if (f > 0 && f < 1) times.push(f); };
  if (dy) for (const y of [layout.top, layout.blackEnd, layout.height]) add((y-a.y)/dy);
  if (dx) {
    const from = Math.max(0, Math.floor(Math.min(a.x,b.x)/layout.gap));
    const to = Math.min(layout.count, Math.ceil(Math.max(a.x,b.x)/layout.gap));
    for (let j=from; j<=to; j++) {
      const d = keyOffset(j,layout);
      for (const offset of [d-dimensions.blackHalfWidth,0,d+dimensions.blackHalfWidth]) add(((j+offset)*layout.gap-a.x)/dx);
    }
  }
  times.sort((a,b) => a-b);
  const result = [];
  const sample = t => {
    const key = pickKey(layout, a.x+t*dx, a.y+t*dy);
    if (result[result.length-1] !== key) result.push(key);
  };
  for (let i=1; i<times.length; i++) {
    if (times[i]-times[i-1] > 1e-7) sample((times[i]+times[i-1])*.5);
  }
  sample(1);
  return result;
}

export function pianoInput(getLayout, attack, release, now = () => performance.now()/1000) {
  const touches=new Map();
  let gestures=[];
  function point(event,layout,owner){
    const r=owner.getBoundingClientRect();
    return {x:(event.clientX-r.left)*layout.width/r.width,y:(event.clientY-r.top)*layout.height/r.height};
  }
  function change(contact,midi){
    if((contact.held?.pitch??null)===midi)return;
    const t=now();
    if(contact.held){
      contact.held.end=t;
      release(contact.held.handle);
      contact.held.handle=null;
      contact.held=null;
    }
    if(midi!=null){
      const {handle,velocity}=attack(midi);
      contact.held={pitch:midi,start:t,end:Infinity,vel:velocity,handle};
      gestures.push(contact.held);
    }
  }
  function stop(ev){
    const id=ev?.pointerId;
    const contact=touches.get(id);
    if(!contact)return;
    touches.delete(id);
    change(contact,null);
    try{
      if(contact.owner.hasPointerCapture?.(id))contact.owner.releasePointerCapture(id);
    }catch{}
  }
  function down(e){
    const layout=getLayout();
    if(e.button!==0 || touches.has(e.pointerId) || !layout)return;
    const owner=e.currentTarget;
    const last=point(e,layout,owner);
    const midi=pickKey(layout,last.x,last.y);
    if(midi==null)return;
    e.preventDefault();
    const contact={owner,last,held:null};
    touches.set(e.pointerId,contact);
    try{owner.setPointerCapture?.(e.pointerId);}catch{touches.delete(e.pointerId);return;}
    change(contact,midi);
  }
  function move(e){
    const contact=touches.get(e.pointerId);
    if(!contact)return;
    const layout=getLayout();
    if(!layout || !(e.buttons&1))return stop(e);
    for(const sample of [...(e.getCoalescedEvents?.()||[]),e]){
      const p=point(sample,layout,contact.owner);
      for(const m of crossedKeys(layout,contact.last,p))change(contact,m);
      contact.last=p;
    }
  }
  function snapshot(){
    const time=now();
    if(gestures.some(g=>g.end<time-1.2))gestures=gestures.filter(g=>g.end>=time-1.2);
    return {time,gestures};
  }
  function reset(){
    for(const pointerId of touches.keys())stop({pointerId});
    gestures.length=0;
  }
  return {down,move,stop,snapshot,reset};
}

export function keyMotion(age, duration, velocity, tail = 0, sustain = 0) {
  if (age < 0) return { press:0, light:0 };
  const v = clip(velocity / 127, 0, 1);
  const smooth = x => x*x*(3-2*x);
  const rise = smooth(clip((Math.min(age, Math.max(duration, .025)) + .006)/(.05-.03*v), 0, 1));
  const release = Math.max(0,age-Math.max(.025,duration));
  const press = rise * (1-smooth(clip(release/.08,0,1)));
  const after = Math.max(0,release-sustain);
  const light = (.21+.79*v) * (1 + .38*Math.exp(-age*23)) *
    (after > 0 ? (1-clip(after/Math.max(tail,.001),0,1))**2 : 1) *
    (release && sustain ? .35+.65*Math.exp(-release*14) : 1);
  return { press, light };
}

export function autoQuality() {
  let tier = 2, epoch = 0, slow = 0, fast = 0, frames = 0;
  return (time, interval, mode) => {
    // Keep sustained GPU contention in the sample. Only a genuine gap
    // (background tab, paused playback or system resume) resets the window.
    const gap = interval <= 0 || interval > 1500;
    if (mode !== 'auto' || gap || !epoch) {
      epoch = time;
      frames = slow = fast = 0;
      if (mode !== 'auto') return mode === 'low' ? 0 : mode === 'medium' ? 1 : 2;
      if (gap) return tier;
    }
    frames++;
    if (interval > 22) slow++;
    if (interval < 19) fast++;
    const elapsed = time - epoch;
    if (elapsed >= 2000 && slow > frames*.18) {
      tier = Math.max(0, tier-1);
      epoch = time; frames = slow = fast = 0;
    } else if (elapsed >= 10000) {
      if (fast > frames*.95) tier = Math.min(2,tier+1);
      epoch = time; frames = slow = fast = 0;
    }
    return tier;
  };
}
