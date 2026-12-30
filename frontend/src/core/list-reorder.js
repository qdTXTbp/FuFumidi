/** Apply a move to visible slots only. Sorting/filtering may change during
 * a drag: ignore stale or ambiguous IDs rather than guessing an index. */
export function reorderVisible(all, visible, moving, target, before=true) {
  const selected = new Set(moving);
  const shown = new Set(visible);
  if (!selected.size || shown.size !== visible.length || selected.size !== moving.length ||
      (target !== null && (!shown.has(target) || selected.has(target))) ||
      moving.some(id => !shown.has(id))) return all;
  let found = 0;
  for (const id of all) {
    if (shown.has(id) && id !== visible[found++]) return all;
  }
  if (found !== visible.length) return all;
  const rest = [], group = [];
  for (const id of visible) (selected.has(id) ? group : rest).push(id);
  const at = target === null ? rest.length : rest.indexOf(target)+(before?0:1);
  const order = rest.slice(0,at).concat(group,rest.slice(at));
  if (order.every((id,i)=>id===visible[i])) return all;
  let i = 0;
  return all.map(id=>shown.has(id)?order[i++]:id);
}

// Only undo if the affected list is still exactly the result of this edit.
export function sameOrder(actual, expected) {
  return !!actual && !!expected && actual.length===expected.length && actual.every((id,i)=>id===expected[i]);
}

export function selectionFor(ids, selected, anchor, id, {range=false,additive=false}={}) {
  const next = new Set(additive ? selected : []);
  const a=ids.indexOf(anchor), b=ids.indexOf(id);
  if (b<0) return selected;
  if (range && a>=0) {
    for(let i=Math.min(a,b);i<=Math.max(a,b);i++)next.add(ids[i]);
  } else if(next.has(id)) next.delete(id);
  else next.add(id);
  return ids.filter(x=>next.has(x));
}
