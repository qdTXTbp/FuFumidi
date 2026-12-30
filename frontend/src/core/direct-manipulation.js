import {beginGesture, updateGesture} from './gesture.js';
import {palmRejected, pointerTypeOf} from './pointer.js';

// A drag owns only the pointer which started it. Keep the listeners outside
// Vue's render cycle so a virtual row may leave the screen during a gesture.
const owners = new WeakMap();
// Persistent capture-phase shortcuts run before the drag's temporary key
// listener. Let Escape and history commands cancel the current preview first.
export const hasPointerDrag = view => owners.has(view);
function suppressClick(view, id, held) {
  const guard = new AbortController();
  const options = {capture:true, signal:guard.signal};
  const cleanup = () => { clearTimeout(timer); guard.abort(); };
  // Esc, blur or a lost capture can precede pointerup by several seconds.
  // A subsequent down always disarms the previous guard before a new tap.
  let timer;
  if (held) {
    view.addEventListener('pointerup', e => {
      if (e.pointerId === id) timer = setTimeout(cleanup, 700);
    }, options);
    view.addEventListener('pagehide', cleanup, options);
  } else timer = setTimeout(cleanup, 700);
  view.addEventListener('pointerdown', cleanup, options);
  view.addEventListener('click', e => {
    if (e.detail === 0 || (e.pointerId > 0 && e.pointerId !== id)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cleanup();
  }, options);
}

/** Bind down to the grab area and call cancel on deactivate/unmount.
 * start returns gesture-local payload, or false to leave native input alone.
 * Preview may mutate temporary view state only. A tap never commits a drag. */
export function pointerDrag(opts = {}) {
  let live = null;
  const button = opts.button ?? 0;
  const mask = button === 1 ? 4 : button === 2 ? 2 : 1;
  function capture(s) {
    if (s.captured) return true;
    try {
      s.root.setPointerCapture(s.id);
      s.captured = true;
      return true;
    } catch {
      cancel('capture');
      return false;
    }
  }
  function finish(reason, e) {
    const s = live;
    if (!s || (e && s.id !== e.pointerId)) return false;
    live = null;
    owners.delete(s.view);
    s.listeners.abort();
    if (s.root.hasPointerCapture?.(s.id)) s.root.releasePointerCapture(s.id);
    if (reason || s.moved || opts.consumeTap) suppressClick(s.view,s.id,!!reason && reason!=='pointercancel');
    if (reason) opts.cancel?.(reason,s);
    else if (s.moved) opts.commit?.(e,s);
    else opts.tap?.(e,s);
    return true;
  }
  function cancel(reason = 'cancel') {return finish(reason);}
  function motion(e, last = false) {
    const s = live;
    if (!s || e.pointerId !== s.id) return;
    if (!last && !(e.buttons & mask)) return cancel('buttons');
    if (e.clientX === s.x && e.clientY === s.y) return;
    s.x = e.clientX;
    s.y = e.clientY;
    const g = updateGesture(s.gesture, s);
    s.dx = g.dx;
    s.dy = g.dy;
    s.moved = g.moved;
    if (!s.moved || (!last && !capture(s))) return;
    if (e.cancelable) e.preventDefault();
    try {opts.move?.(e,s);} catch (err) {cancel('error');throw err;}
  }
  function down(e) {
    const root = e.currentTarget, view = root.ownerDocument.defaultView;
    if (live || owners.has(view) || e.button !== button || e.isPrimary === false ||
        (e.defaultPrevented && !opts.allowPrevented) || palmRejected(e)) return false;
    const kind = pointerTypeOf(e);
    const s = {root,view,id:e.pointerId,kind,originX:e.clientX,originY:e.clientY,
      x:e.clientX,y:e.clientY,dx:0,dy:0,moved:false,captured:false};
    s.gesture = beginGesture(null, {point:s,button,thresholdPx:opts.threshold ?? (kind==='touch'?7:4)});
    s.payload = opts.start?.(e,s);
    if (s.payload === false) return false;
    live = s;
    owners.set(view, s);
    s.listeners = new AbortController();
    const at = (event, handler, src=view) => src.addEventListener(event,handler,
      {capture:true, signal:s.listeners.signal});
    at('pointermove', ev => motion(ev));
    at('pointerup', ev => {
      if (ev.pointerId !== s.id) return;
      motion(ev,true);
      if (live === s) finish('',ev);
    });
    at('pointercancel', ev => finish('pointercancel',ev));
    at('lostpointercapture', ev => {
      if (ev.target === root && s.captured) finish('lostpointercapture',ev);
    },root);
    at('blur', ev => {if (ev.target === view) cancel('blur');});
    at('pagehide', () => cancel('pagehide'));
    at('visibilitychange', () => {if (root.ownerDocument.hidden) cancel('hidden');},root.ownerDocument);
    at('keydown', ev => {
      if (ev.isComposing || ev.keyCode===229 || ev.defaultPrevented) return;
      if (ev.key!=='Escape') {
        if (ev.altKey || !(ev.ctrlKey||ev.metaKey) || !['z','y'].includes(ev.key?.toLowerCase())) return;
        // The field may still own focus during a pointer gesture elsewhere.
        // End the gesture without eating the field's native undo/redo command.
        if (ev.target?.isContentEditable || ev.target?.closest?.('textarea,input:not([type=range]):not([type=checkbox]):not([type=radio])')) {
          cancel('history');
          return;
        }
      }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      cancel(ev.key==='Escape'?'escape':'history');
    });
    at('contextmenu', ev => {
      if (!s.moved) {cancel('contextmenu');return;}
      ev.preventDefault();
      ev.stopImmediatePropagation();
    });
    at('dragstart', ev => {if (root.contains(ev.target)) ev.preventDefault();});
    return opts.capture === false || capture(s);
  }
  return {down,cancel,get active(){return !!live;},get state(){return live;}};
}
