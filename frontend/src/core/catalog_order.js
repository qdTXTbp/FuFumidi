import {ref, nextTick, onBeforeUnmount, onDeactivated} from 'vue';
import {isPinned, mergeSubsetOrder, saveOrder} from './usermeta.js';
import {t} from './i18n.js';

// Preserve the absolute slots of filtered-out items and the other pin group.
// Do not turn a drag onto an unrelated collection into an invisible reorder.
export function catalogMove(all, shown, from, to, isTop, key) {
  if(!from || !shown.includes(from) || !all.includes(from))return null;
  const pinned=isTop(from);
  const visible=[...new Set(shown)].filter(id=>isTop(id)===pinned);
  const i=visible.indexOf(from);
  const j=key==='Home'?0:key==='End'?visible.length-1:key==='ArrowUp'?i-1:key==='ArrowDown'?i+1:visible.indexOf(to);
  if(i===j||j<0||j>=visible.length)return null;
  const available=new Set(all);
  if(!visible.every(id=>available.has(id)))return null;
  visible.splice(j,0,...visible.splice(i,1));
  return mergeSubsetOrder([...available],visible);
}

export function useCatalogOrder(kind, getAll, notify) {
  const dragging=ref('');
  let writing=false;
  const pinned=id=>isPinned(kind,{id});
  function finish(){
    dragging.value='';
    window.removeEventListener('blur',finish);
    window.removeEventListener('keydown',cancel,true);
  }
  function cancel(e){ if(e.key==='Escape')finish(); }
  function start(id,e){
    if(writing || !id || e.target!==e.currentTarget){ e.preventDefault();return; }
    dragging.value=id;
    if(e.dataTransfer){
      e.dataTransfer.effectAllowed='move';
      e.dataTransfer.setData('text/plain',String(id));
    }
    window.addEventListener('blur',finish);
    window.addEventListener('keydown',cancel,true);
  }
  async function shift(from,to,ids,key,card){
    if(!from || writing || from===to)return;
    const next=catalogMove(getAll(),ids,from,to,pinned,key);
    if(!next){
      if(!key)notify(t('只能在同一分组内排序，置顶项与普通项分开。'));
      return;
    }
    writing=true;
    try {
      if(!await saveOrder(kind,next))throw Error('order');
      await nextTick();
      if(card?.isConnected && (document.activeElement===card||document.activeElement===document.body)){
        card.focus({preventScroll:true});
        card.scrollIntoView({block:'nearest',inline:'nearest'});
      }
    } catch { notify(t('排序未保存，请重试。')); }
    finally { writing=false; }
  }
  function drop(to,ids){
    const from=dragging.value;
    finish();
    if(from)return shift(from,to,ids);
  }
  function onKey(e,id,getVisible){
    if(e.target!==e.currentTarget || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
       !['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
    e.preventDefault();
    e.stopPropagation();
    if(!writing)return shift(id,null,getVisible(),e.key,e.currentTarget);
  }
  // Only inspect the current group when its menu is open. A large catalogue
  // can have hundreds of cards, with most of their menus never opened.
  function bounds(id,ids) {
    const group=[...new Set(ids)].filter(x=>pinned(x)===pinned(id));
    const index=group.indexOf(id);
    return { up:index>0, down:index>=0 && index<group.length-1 };
  }
  function move(id,ids,key,trigger) {
    if (!['ArrowUp','ArrowDown','Home','End'].includes(key)) return;
    if (!writing && trigger?.isConnected) return shift(id,null,ids,key,trigger);
  }
  onBeforeUnmount(finish);
  onDeactivated(finish);
  return {dragging,start,finish,drop,onKey,move,bounds};
}