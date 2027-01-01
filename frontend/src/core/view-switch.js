// KeepAlive moves an inactive tree out of the layout synchronously. Only animate
// the incoming root, never hold a route for a CSS leave animation or a timer.
const arrivals = new WeakMap();

export function reduceViewMotion(doc) {
  return !!(doc?.documentElement?.classList.contains('reduce-motion') ||
    doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

export function showView(el) {
  arrivals.get(el)?.cancel();
  arrivals.delete(el);
  if (!el?.animate || reduceViewMotion(el.ownerDocument)) return;
  const motion = el.animate([{ opacity: 0.88 }, { opacity: 1 }], {
    duration: 120, easing: 'cubic-bezier(.16,.8,.3,1)',
  });
  arrivals.set(el, motion);
  motion.onfinish = motion.oncancel = () => {
    if (arrivals.get(el) === motion) arrivals.delete(el);
  };
}

// Warm a module on intent, without mounting its component or starting a player.
// A failed prefetch must leave normal navigation free to retry the import.
const warmed = new WeakSet();
export function warmView(loader) {
  if (typeof loader !== 'function' || warmed.has(loader)) return;
  warmed.add(loader);
  try {
    Promise.resolve(loader()).catch(() => warmed.delete(loader));
  } catch {
    warmed.delete(loader);
  }
}
