import {onBeforeUnmount} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';

// Both the thumbnail grid and the layer stack use explicit grab handles.
// Reorder IDs only on release, never an index from a filtered view.
export function useThemeSorter({container,allowed,commit}){
  let frame=0;
  function cleanup(s){
    cancelAnimationFrame(frame);frame=0;
    const {item,target}=s.payload;
    item.style.removeProperty('translate');
    item.removeAttribute('data-dragging');
    target?.removeAttribute('data-drop');
  }
  function preview(s){
    const data=s.payload;
    const {list,item,left,top,from,entries}=data;
    const viewport=list.getBoundingClientRect();
    const sx=viewport.width/list.offsetWidth||1,sy=viewport.height/list.offsetHeight||1;
    const x=(s.x-viewport.left)/sx+list.scrollLeft;
    const y=(s.y-viewport.top)/sy+list.scrollTop;
    item.style.translate=(x-left)+'px '+(y-top)+'px';
    item.dataset.dragging='true';
    const inside=s.x>=viewport.left&&s.x<=viewport.right&&s.y>=viewport.top&&s.y<=viewport.bottom;
    const next=inside&&entries.find(v=>x>=v.left&&x<=v.right&&y>=v.top&&y<=v.bottom);
    if(data.target!==next?.node){
      data.target?.removeAttribute('data-drop');
      data.to=next&&next.id!==from&&allowed(from,next.id)?next.id:null;
      data.target=next?.node;
      if(next&&next.node!==item)next.node.dataset.drop=data.to?'allow':'deny';
    }
    if(frame||!inside)return;
    const margin=Math.min(40,viewport.height*.15);
    const step=s.y<viewport.top+margin?-10:s.y>viewport.bottom-margin?10:0;
    if(step)frame=requestAnimationFrame(()=>{
      frame=0;
      if(drag.state!==s)return;
      const before=list.scrollTop;
      list.scrollTop+=step;
      if(list.scrollTop!==before)preview(s);
    });
  }
  const drag=pointerDrag({
    start(event){
      const list=container.value,item=event.currentTarget.closest('[data-sort-id]');
      if(!list||!item||event.currentTarget.disabled)return false;
      const bounds=list.getBoundingClientRect();
      const sx=bounds.width/list.offsetWidth||1,sy=bounds.height/list.offsetHeight||1;
      const entries=Array.from(list.querySelectorAll('[data-sort-id]'),node=>{
        const r=node.getBoundingClientRect();
        return {node,id:node.dataset.sortId,left:(r.left-bounds.left)/sx+list.scrollLeft,
          top:(r.top-bounds.top)/sy+list.scrollTop,right:(r.right-bounds.left)/sx+list.scrollLeft,
          bottom:(r.bottom-bounds.top)/sy+list.scrollTop};
      });
      return {list,item,entries,from:item.dataset.sortId,left:(event.clientX-bounds.left)/sx+list.scrollLeft,
        top:(event.clientY-bounds.top)/sy+list.scrollTop};
    },
    move:(_,s)=>preview(s),
    commit:(_,s)=>{
      const {from,to,entries,list}=s.payload;
      const rows=list.querySelectorAll('[data-sort-id]');
      // Discard a stale target after list replacement, filtering or reordering.
      const current=container.value===list&&list.isConnected&&rows.length===entries.length&&
        entries.every(({node,id},index)=>node===rows[index]&&node.dataset.sortId===id);
      cleanup(s);
      if(current&&to&&allowed(from,to))commit(from,to);
    },
    cancel:(_,s)=>cleanup(s)
  });
  onBeforeUnmount(()=>drag.cancel());
  return drag;
}
