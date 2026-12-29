import {memberKeys,songId} from './order.js';

// A list can contain the same recording multiple times. Never use that
// recording ID as an occurrence index or as the identity of an edit.
export function currentSlot(slots,id,cursor){
  if(!id)return '';
  if(cursor?.id===id){
    if(!cursor.slot)return '';
    if(slots.includes(cursor.slot)&&songId(cursor.slot)===id)return cursor.slot;
  }
  const first='1:'+id;
  return slots.includes(first)?first:'';
}

export function queueStep(slots,id,cursor,mode,dir=1,ended=false){
  if(!slots.length||ended&&mode==='once')return null;
  const active=currentSlot(slots,id,cursor);
  const slotAt=i=>({id:songId(slots[i]),slot:slots[i]});
  const idx=slots.indexOf(active);
  if(mode==='shuffle'){
    const other=slots.filter(s=>songId(s)!==id);
    const options=other.length?other:slots;
    const slot=options[Math.floor(Math.random()*options.length)];
    return {id:songId(slot),slot};
  }
  if(mode==='repeatOne'&&dir>0&&idx>=0)return slotAt(idx);
  // Removing a playing entry does not stop it or retarget another copy.
  // Its successor now occupies the gap. Previous goes to the entry before it.
  const removed=id&&cursor?.id===id&&!cursor.slot;
  const successor=removed?slots.indexOf(cursor.next):-1;
  const gap=successor<0?slots.length:successor;
  let next=removed?(dir>0?gap:gap-1):
    idx<0?(dir>0?0:slots.length-1):idx+dir;
  if(mode==='loopAll')next=(next+slots.length)%slots.length;
  else if(removed&&(next<0||next>=slots.length)||ended&&next>=slots.length)return null;
  return slotAt(Math.max(0,Math.min(next,slots.length-1)));
}

// 'order' is the permutation in the old occurrence namespace. It survives
// two equal IDs crossing and can be inverted even after another track starts.
export function moveCursor(cursor,before,after,order,undo=false){
  if(!cursor||!order)return cursor;
  const from=memberKeys(before),to=memberKeys(after);
  // A new item added after a detached tail is its first real successor.
  if(!undo&&!cursor.slot&&!cursor.next&&to.length>from.length)return {...cursor,next:to[from.length]};
  const index=from.indexOf(cursor.slot||cursor.next);
  if(index<0)return cursor;
  const original=undo?order:from;
  const target=undo?to:order;
  const at=target.indexOf(original[index]);
  if(at>=0)return cursor.slot?{id:cursor.id,slot:to[at]}:{...cursor,next:to[at]};
  const kept=new Map(target.map((s,i)=>[s,i]));
  for(let i=index+1;i<original.length;i++){
    const link=kept.get(original[i]);
    if(link!==undefined)return {id:cursor.id,slot:'',next:to[link]};
  }
  return {id:cursor.id,slot:'',next:''};
}
