import { shallowReactive, toRaw } from 'vue';

// Each document owns its chronology. Native editors still own their bounded snapshots.
const sessions = new WeakMap();
export function studioHistory(song) {
  if (!song?.studioId) return null;
  const key = toRaw(song);
  if (!sessions.has(key)) sessions.set(key,{undo:shallowReactive([]),redo:shallowReactive([])});
  return sessions.get(key);
}
/** @param {((doc: any, offset: number) => any) | undefined} [previous] */
export function rememberEdit(song,kind,undo,redo,previous = undefined) {
  const h = studioHistory(song);
  if (!h) return;
  h.undo.push({kind,undo,redo,previous});
  if (h.undo.length > 160) h.undo.shift();
  h.redo.length = 0;
}
export function forgetEdits(song,kind) {
  const h = studioHistory(song);
  if (!h) return;
  for (const stack of [h.undo,h.redo]) {
    for (let i=stack.length-1;i>=0;i--) if (stack[i].kind === kind) stack.splice(i,1);
  }
}
export function reflectEdit(song,kind,action) {
  const h = studioHistory(song);
  if (!h) return;
  const src = action === 'redo' ? h.redo : h.undo;
  for (let i=src.length-1;i>=0;i--) {
    if (src[i].kind !== kind) continue;
    const [entry] = src.splice(i,1);
    if (action !== 'drop') (action === 'redo' ? h.undo : h.redo).push(entry);
    return;
  }
}
export function runStudioEdit(song,action) {
  const stack = studioHistory(song)?.[action];
  if (!stack) return false;
  while (stack.length) {
    const entry = stack.at(-1);
    entry[action]();
    // A trimmed snapshot or a closed editor cannot consume this entry.
    if (stack.at(-1) !== entry) return true;
    stack.pop();
  }
  return false;
}
