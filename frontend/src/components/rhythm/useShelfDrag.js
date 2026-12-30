import {computed, nextTick, onBeforeUnmount, ref, shallowRef, watch} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {playlistEdits} from '../../core/playlist-edits.js';
import {sameOrder} from '../../core/list-reorder.js';
import {t} from '../../core/i18n.js';

// Sleeve face pans the rack. The exposed vinyl pulls out a track. The spine
// moves a user playlist. Only a playlist ID, never a view offset, is written.
export function useShelfDrag({host,shelf,groups,grid,page,selected,select,r,lists,marked,expanded}) {
  const edit=playlistEdits(lists,r.app);
  const floating=shallowRef(null), over=ref(''),side=ref(''), panning=ref(false);
  const menu=shallowRef(null),panel=ref(null);
  const custom=computed(()=>groups.value.filter(g=>g.playlist));
  const order=()=>custom.value.map(g=>g.playlist);
  const rowOf=group=>group?.items?.find(selected)||group?.items?.[0];
  const canTake=row=>!!row&&!r.loading&&!r.preparing&&r.active&&!r.run;
  const fixed=group=>!group.playlist||custom.value.length<2;
  function canAdd(row,group) {
    if(!row||!group)return false;
    if(group.id==='favorites')return !marked.value.has(row.id);
    return row.origin==='player'&&group.playlist&&!group.items.some(x=>x.id===row.id);
  }
  function add(row,group){
    if(!canAdd(row,group))return;
    if(row.origin==='player'){
      edit.add(group.id==='favorites'?'favorites':group.playlist,[row.id]);
    }else if(group.id==='favorites'){
      r.favorites=[...r.favorites,row.id];
      r.app.toast(t('已添加到「')+group.name+'」','ok',{action:{label:t('撤销'),run(){
        r.favorites=r.favorites.filter(x=>x!==row.id);
      }}});
    }
  }
  function audition(row) {
    if(!canTake(row))return;
    if(!selected(row)||!r.listening)select(row,true);
  }
  function step(group,delta){
    const ids=order(),id=group.playlist,dest=ids[ids.indexOf(id)+delta];
    if(dest)edit.sortLists(id,dest,delta<0);
  }
  let focus;
  function close(){
    panel.value?.close();
    menu.value=null;
    if(focus?.isConnected)focus.focus({preventScroll:true});
    focus=null;
  }
  function show(e,group,row=rowOf(group)) {
    if(!row&&!group?.playlist)return;
    focus=e.currentTarget;
    menu.value={group,row};
    nextTick(()=>panel.value?.showModal());
  }
  let frame=0;
  const stop=()=>{cancelAnimationFrame(frame);frame=0;};
  function clear(){
    stop();over.value='';side.value='';floating.value=null;panning.value=false;
  }
  function panTo(s){
    const d=s.payload;
    const x=d.x-s.dx,now=performance.now();
    if(now>d.time+4){d.speed=(x-d.last)/(now-d.time);d.time=now;d.last=x;}
    shelf.value.scrollLeft=x;
  }
  function coast(d){
    const el=shelf.value;
    if(!el||r.o.reduceMotion||matchMedia('(prefers-reduced-motion: reduce)').matches||performance.now()-d.time>85)return;
    const x=el.scrollLeft, start=performance.now(), distance=Math.max(-148,Math.min(148,d.speed*96));
    if(Math.abs(distance)<5)return;
    const tick=now=>{
      const f=Math.min(1,Math.max(0,(now-start)/240));
      el.scrollLeft=x+distance*(1-Math.pow(1-f,3));
      if(f<1)frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
  }
  function aim(s) {
    const {kind,group,row,box,origin}=s.payload;
    const at=document.elementFromPoint(s.x,s.y);
    const target=host.value?.contains(at)?at.closest('[data-group],.lv-hero'):null;
    const dst=target&&groups.value.find(g=>g.id===target.dataset.group);
    let valid=false,hint=t('无法放置到这里');
    over.value='';side.value='';
    if(kind==='playlist'){
      if(dst?.playlist&&dst.playlist!==group.playlist){
        valid=true;
        const hit=target.getBoundingClientRect();
        side.value=s.x<hit.left+hit.width/2?'before':'after';
        hint=(side.value==='before'?t('移到前面'):t('移到后面'))+' · '+dst.name;
        over.value=dst.id;
      }
    }else if(target?.classList.contains('lv-hero')&&canTake(row)){
      over.value='preview';valid=true;hint=t('试听')+' · '+row.title;
    }else if(canAdd(row,dst)){
      over.value=dst.id;valid=true;hint=t('添加到歌单')+' · '+dst.name;
    }else if(dst?.playlist||dst?.id==='favorites'){
      hint=marked.value.has(row.id)&&dst.id==='favorites'||dst.items?.some(x=>x.id===row.id)?
        t('已在目标列表中'):t('此歌单只收录播放器中的 MIDI');
    }
    floating.value={kind,group,row,hint,valid,
      style:{width:box.width+'px',height:box.height+'px',
        transform:'translate3d('+(box.left-origin.left+s.dx)+'px,'+(box.top-origin.top+s.dy)+'px,0)'}};
  }
  function scroll(s) {
    if(!drag.active)return;
    const el=grid.value||shelf.value, axis=grid.value||expanded.value?'scrollTop':'scrollLeft';
    if(el){
      const b=el.getBoundingClientRect(),v=axis==='scrollTop';
      const p=v?s.y:s.x,lo=v?b.top:b.left,hi=v?b.bottom:b.right;
      const d=p<lo+38?p-lo-38:p>hi-38?p-hi+38:0;
      if(d&&s.x>=b.left&&s.x<=b.right&&s.y>=b.top&&s.y<=b.bottom){
        el[axis]+=Math.sign(d)*Math.min(16,Math.ceil(Math.abs(d)/3));
      }
      // A wheel or trackpad can move the lists under a stationary pointer.
      if(s.payload.scrollAt!==el[axis]){s.payload.scrollAt=el[axis];aim(s);}
    }
    frame=requestAnimationFrame(()=>scroll(s));
  }
  const drag=pointerDrag({
    capture:false,
    start(e){
      stop();
      const el=e.currentTarget;
      const hit=e.target.closest('[data-disc],[data-spine],[data-song]');
      if(!hit){
        if(expanded.value||e.pointerType==='touch'||!shelf.value||shelf.value.scrollWidth<=shelf.value.clientWidth)return false;
        const x=shelf.value.scrollLeft;
        return {kind:'pan',x,last:x,speed:0,time:performance.now()};
      }
      const group=groups.value.find(g=>g.id===hit.closest('[data-group]')?.dataset.group);
      const row=hit.dataset.song?group?.items?.find(item=>item.id===hit.dataset.song):rowOf(group);
      const sort=hit.hasAttribute('data-spine');
      if(!group||(sort?fixed(group):!canTake(row)))return false;
      const piece=sort?hit.closest('[data-group]').querySelector('.lv-sleeve-face'):
        hit.querySelector('.lv-seal')||hit.closest('[data-group]')?.querySelector('.lv-sleeve-vinyl')||hit;
      return {kind:sort?'playlist':'disc',row,group,base:order(),root:el,box:piece.getBoundingClientRect(),
        origin:host.value.getBoundingClientRect()};
    },
    move(e,s){
      if(s.payload.kind==='pan'){panning.value=true;panTo(s);return;}
      aim(s);
      if(!frame)frame=requestAnimationFrame(()=>scroll(s));
    },
    commit(e,s){
      const {group,row,kind,base}=s.payload;
      // Pointerup at identical coordinates does not emit another move. Resolve
      // the live drop target and membership even if a scroll beat the next RAF.
      if(kind!=='pan')aim(s);
      const id=over.value,before=side.value==='before';
      const dst=groups.value.find(g=>g.id===id);
      clear();
      if(kind==='pan'){coast(s.payload);return;}
      if(!id||!sameOrder(base,order()))return;
      if(kind==='playlist'){
        if(dst?.playlist)edit.sortLists(group.playlist,dst.playlist,before);
      }else{
        const item=groups.value.find(g=>g.id===group.id)?.items?.find(x=>x.id===row.id);
        if(!canTake(item))return;
        if(id==='preview')audition(item);
        else add(item,dst);
      }
    },
    cancel:(_,s)=>{
      if(s.payload.kind==='pan'&&shelf.value)shelf.value.scrollLeft=s.payload.x;
      clear();
    },
  });
  function cancel(){drag.cancel('view');clear();close();}
  watch([page,expanded,()=>r.active,()=>r.tab,()=>r.run],cancel);
  onBeforeUnmount(cancel);
  return {drag,over,side,floating,panning,step,show,menu,panel,close,canAdd,add,audition,rowOf,custom,fixed,stop};
}
