import {computed, nextTick, onBeforeUnmount, ref, watch} from 'vue';
import {pointerDrag} from '../core/direct-manipulation.js';
import {makeLongPress} from '../core/pointer.js';
import {sameOrder, selectionFor} from '../core/list-reorder.js';
import {playlistEdits} from '../core/playlist-edits.js';
import {t} from '../core/i18n.js';

export function useMidiReorder({app,playlist,listening,visibleSongs,libSort,bmSongs,bmSel,batchManagerPl,batchManagerOpen}) {
  const edit=playlistEdits(playlist,app);
  const dragId=ref(''),plDragId=ref(''),bmDragId=ref(''),ghost=ref(null);
  const canReorder=computed(()=>libSort.value==='default'&&!!playlist.activePlaylist);
  const canReorderPlaylists=computed(()=>playlist.playlists.length>1);
  const orderTip=computed(()=>canReorder.value?t('拖动排序'):libSort.value!=='default'?
    t('切回默认排序后可调整顺序'):t('当前视图按规则排序'));
  const idsFor=kind=>(kind==='pl'?playlist.playlists:kind==='bm'?bmSongs.value:visibleSongs.value).map(x=>x.id);
  const keyFor=kind=>kind==='bm'?batchManagerPl.value?.id:playlist.activePlaylistId;
  const anchor={bm:null,song:null};
  function group(kind,id){
    if(kind==='pl')return [id];
    const picked=kind==='bm'?bmSel.value:new Set(playlist.batchOn?playlist.batchSelection:[]);
    return picked.has(id)?idsFor(kind).filter(x=>picked.has(x)):[id];
  }
  function select(e,s,kind='song',force=false,from=null){
    if(e.detail>1&&(kind==='bm'||playlist.batchOn))return;
    if(kind==='song'&&!force&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!playlist.batchOn){
      anchor.song=s.id;return app.selectSong(s.id);
    }
    const previous=kind==='bm'?[...bmSel.value]:playlist.batchSelection;
    if(e.shiftKey&&!anchor[kind])anchor[kind]=from||app.currentId||s.id;
    const next=selectionFor(idsFor(kind),previous,anchor[kind],s.id,
      {range:e.shiftKey,additive:!e.shiftKey||e.ctrlKey||e.metaKey});
    if(!e.shiftKey||!anchor[kind])anchor[kind]=s.id;
    if(kind==='bm')bmSel.value=new Set(next);
    else {if(!playlist.batchOn)playlist.toggleBatch();playlist.setBatchSelected(next);}
  }
  function nudge(kind,id,direction,source){
    if(listening.audioMode||drag.active||kind==='bm'&&!batchManagerOpen.value)return;
    if(kind==='song'&&!canReorder.value)return;
    const ids=idsFor(kind), moving=group(kind,id), set=new Set(moving);
    const start=direction<0?ids.indexOf(moving[0]):ids.indexOf(moving.at(-1));
    if(start<0)return;
    const dest=ids[start+direction];
    if(!dest||set.has(dest))return;
    const changed=kind==='pl'?edit.sortLists(id,dest,direction<0):edit.move(keyFor(kind),ids,moving,dest,direction<0);
    if(!changed||!source)return;
    nextTick(()=>{
      // A keyed DOM move can blur its child. At the edge, the pressed
      // button is now disabled, so continue on the same row's checkbox.
      if(!source.isConnected)return;
      const doc=source.ownerDocument;
      if(doc.activeElement!==doc.body&&doc.activeElement!==source)return;
      const target=source.disabled?source.closest('[data-list-drag]')?.querySelector('input[type=checkbox]'):source;
      target?.focus({preventScroll:true});
      target?.scrollIntoView({block:'nearest',inline:'nearest'});
    });
  }
  function key(e,kind,id){
    if(!e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||!['ArrowUp','ArrowDown'].includes(e.key))return false;
    e.preventDefault();e.stopPropagation();
    nudge(kind,id,e.key==='ArrowUp'?-1:1,e.target);
    return true;
  }
  let aim=null,frame=0,last=0;
  const clearAim=()=>{
    aim?.el?.classList.remove('move-above','move-below','copy-here');
    aim=null;
  };
  function locate(s){
    const d=s.payload,at=document.elementFromPoint(s.x,s.y);
    if(!at)return null;
    const drop=at.closest('[data-midi-list]');
    if(drop&&d.kind!=='bm'){
      const id=drop.dataset.midiList;
      if(d.kind==='song')return {el:drop,kind:'copy',id,title:id==='favorites'?t('收藏'):playlist.playlists.find(p=>p.id===id)?.name};
      if(id!=='favorites'&&d.id!==id){
        const box=drop.getBoundingClientRect();
        return {el:drop,kind:'pl',id,before:s.y<box.top+box.height/2};
      }
      return null;
    }
    if(d.kind==='pl'||(d.kind==='song'&&!canReorder.value))return null;
    if(!d.viewport?.contains(at))return null;
    const el=at.closest('[data-midi-id]');
    if(!el)return at===d.viewport?{el:at,kind:d.kind,id:null,before:false}:null;
    if(d.picked.has(el.dataset.midiId))return null;
    const box=el.getBoundingClientRect();
    return {el,kind:d.kind,id:el.dataset.midiId,before:s.y<box.top+box.height/2};
  }
  function paint(s){
    const d=s.payload, to=locate(s);
    if(to?.el!==aim?.el||to?.before!==aim?.before||to?.id!==aim?.id){
      clearAim();aim=to;
      aim?.el.classList.add(aim.kind==='copy'?'copy-here':aim.before?'move-above':'move-below');
    }
    const detail=to?.kind==='copy'?t('添加到')+' · '+to.title:to?t('拖动排序'):
      (d.kind==='song'&&!canReorder.value?orderTip.value:t('松开取消'));
    ghost.value={text:d.label,detail,valid:!!to,count:d.moving.length,
      style:{width:d.width+'px',height:d.height+'px',transform:'translate3d('+(d.left+s.dx)+'px,'+(d.top+s.dy)+'px,0)'}};
  }
  function scroll(now){
    const s=drag.state;
    if(!s||!s.moved)return;
    const el=document.elementFromPoint(s.x,s.y)?.closest('.song-window,.pl-playlist-scroll');
    if(el){
      const b=el.getBoundingClientRect(),edge=Math.min(40,b.height*.28);
      const amount=Math.max(0,s.y-b.bottom+edge)-Math.max(0,b.top+edge-s.y);
      if(amount){el.scrollTop+=amount/edge*Math.min(32,Math.max(0,now-last))*.78;paint(s);}
    }
    last=now;frame=requestAnimationFrame(scroll);
  }
  function reset(){
    hold.cancel();clearAim();cancelAnimationFrame(frame);frame=0;
    ghost.value=null;plDragId.value=dragId.value=bmDragId.value='';
  }
  const hold=makeLongPress(e=>{
    const d=drag.state?.payload;
    if(!d||d.kind!=='song')return;
    drag.cancel('hold');select(e,d.item,'song',true);
  });
  const drag=pointerDrag({
    capture:false,
    start(e){
      const row=e.currentTarget;
      if(listening.audioMode||e.target.closest('input,button,a,select,[contenteditable=true]'))return false;
      const kind=row.dataset.listDrag;
      if(kind==='pl'&&!canReorderPlaylists.value)return false;
      const id=row.dataset.midiId||row.dataset.midiList;
      const item=(kind==='pl'?playlist.playlists:kind==='bm'?bmSongs.value:visibleSongs.value).find(x=>x.id===id);
      if(!item)return false;
      const b=row.getBoundingClientRect(),moving=group(kind,id);
      if(e.pointerType==='touch'&&kind==='song')hold.down(e);
      return {kind,id,item,label:item.name,source:keyFor(kind),ordered:idsFor(kind),
        moving,picked:new Set(moving),viewport:row.closest('.song-window'),top:b.top,left:b.left,width:b.width,height:b.height};
    },
    move(e,s){
      hold.cancel();
      const d=s.payload;
      (d.kind==='song'?dragId:d.kind==='pl'?plDragId:bmDragId).value=d.id;
      paint(s);
      if(!frame){last=performance.now();frame=requestAnimationFrame(scroll);}
    },
    tap:()=>hold.cancel(),cancel:reset,
    commit(e,s){
      const to=locate(s),d=s.payload;
      reset();
      if(!to||listening.audioMode||d.source!==keyFor(d.kind)||!sameOrder(d.ordered,idsFor(d.kind)))return;
      if(to.kind==='copy')edit.add(to.id,d.moving);
      else if(to.kind==='pl')edit.sortLists(d.id,to.id,to.before);
      else edit.move(d.source,d.ordered,d.moving,to.id,to.before);
    }
  });
  const stop=()=>{drag.cancel('view');reset();anchor.song=anchor.bm=null;};
  watch([()=>listening.audioMode,()=>playlist.activePlaylistId,()=>playlist.search,libSort,batchManagerOpen,
    batchManagerPl,()=>app.sidebarOpen,()=>app.rhythmSidebarOpen,()=>app.view],stop);
  onBeforeUnmount(stop);
  return {dragId,plDragId,bmDragId,ghost,canReorder,canReorderPlaylists,orderTip,
    down:drag.down,key,select,nudge,add:edit.add,group};
}
