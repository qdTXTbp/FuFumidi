import {reorderVisible, sameOrder} from '../list-reorder.js';

// A cue or an imported playlist may refer to the same recording more than once.
// Occurrences in a manual list always pass a metadata filter together. Assign
// their ordinal within that ID only, never an absolute or a window index.
export function memberKeys(ids) {
  const counts=new Map();
  return ids.map(id=>{
    const count=(counts.get(id)||0)+1;
    counts.set(id,count);
    return count+':'+id;
  });
}
export function songId(key){return key.slice(key.indexOf(':')+1);}

export function manualOrder(rows, saved) {
  const byId=new Map(rows.map(row=>[row.id,row])),result=[];
  for(const id of saved || [])if(byId.delete(id))result.push(id);
  // Preserve the original newest-first order until a first drag.
  const recent=[...byId.values()].sort((a,b)=>(b.added||0)-(a.added||0));
  return recent.map(row=>row.id).concat(result);
}
export function moveMembers(all,visible,moving,target,before) {
  const keys=memberKeys(all);
  const next=reorderVisible(keys,visible,moving,target,before);
  return next===keys ? all : next.map(songId);
}

export function stepTarget(keys,group,step) {
  const selected=new Set(group);
  const first=keys.findIndex(id=>selected.has(id));
  if(first<0)return;
  if(step<0)return keys[first-1];
  for(let i=keys.length-1;i>=first;i--)if(selected.has(keys[i]))return keys[i+1];
}

export function appendReferences(current,ids,library){
  const seen=new Set(current),next=current.slice();
  for(const id of ids)if(!seen.has(id)&&library.has(id)){
    seen.add(id);next.push(id);
  }
  return next.length>current.length?next:current;
}

// Retain only local ID sequences. The history never contains source files or
// paths. Refuse stale undo rather than restoring an obsolete queue after play.
export function editHistory(stack,edit) {
  const result=[...stack.slice(-23),edit];
  let count=0;
  for(let i=result.length-1;i>=0;i--) {
    count+=result[i].before.length+result[i].after.length;
    if(count>160000&&i<result.length-1)return result.slice(i+1);
  }
  return result;
}
export function restorable(order,edit,redo){
  return edit && sameOrder(order,redo?edit.before:edit.after);
}
