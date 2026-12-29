import {reorderVisible, sameOrder} from './list-reorder.js';
import {t} from './i18n.js';

// Each undo is conditional on the exact list we wrote. A new edit, cloud
// reconciliation or removal must never be undone by a stale notification.
export function playlistEdits(playlist,app) {
  const listById=id=>playlist.playlists.find(p=>p.id===id);
  function notify(message,undo) {
    app.toast(message,'ok',{action:{label:t('撤销'),run(){
      if (!undo())app.toast(t('列表已更改，未撤销后续操作'),'warn');
    }}});
  }
  function change(id,prev,next,message) {
    if (sameOrder(prev,next))return false;
    const save=(expected,value)=>{
      const list=id==='favorites'?null:listById(id);
      if (!list&&id!=='favorites')return false;
      if (!sameOrder(list?list.songIds:playlist.favorites,expected))return false;
      if (list) {list.songIds=value.slice();playlist.persist();}
      else {playlist.favorites=value.slice();playlist.persistFavs();}
      return true;
    };
    if(!save(prev,next))return false;
    notify(message,()=>save(next,prev));
    return true;
  }
  function add(id,ids) {
    const list=listById(id);
    if(!list&&id!=='favorites')return false;
    const valid=new Set(app.midiSongs.map(row=>row.id));
    if(!ids.length||ids.some(s=>!valid.has(s)))return false;
    const prev=(list?list.songIds:playlist.favorites).slice();
    const next=[...prev],known=new Set(prev);
    for(const sid of ids)if(!known.has(sid)){next.push(sid);known.add(sid);}
    if(next.length===prev.length){app.toast(t('已在目标列表中'));return false;}
    const title=list?list.name:t('收藏');
    return change(id,prev,next,t('已添加到「')+title+'」 · '+(next.length-prev.length));
  }
  function move(id,visible,ids,target,before=true) {
    const list=listById(id);
    if(!list)return false;
    const prev=list.songIds.slice();
    const next=reorderVisible(prev,visible,ids,target,before);
    return change(id,prev,next,t('已调整曲目顺序')+' · '+list.name);
  }
  function sortLists(id,target,before=true) {
    const prev=playlist.playlists.map(p=>p.id);
    const next=reorderVisible(prev,prev,[id],target,before);
    if(next===prev)return false;
    const save=(expected,order)=>{
      if(!sameOrder(playlist.playlists.map(p=>p.id),expected))return false;
      const all=new Map(playlist.playlists.map(p=>[p.id,p]));
      playlist.playlists=order.map(k=>all.get(k));
      playlist.persist();
      return true;
    };
    if(!save(prev,next))return false;
    notify(t('已调整歌单顺序'),()=>save(next,prev));
    return true;
  }
  return {add,move,sortLists};
}
