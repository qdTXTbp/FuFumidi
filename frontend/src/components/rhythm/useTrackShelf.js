import { computed, ref } from 'vue';
import { usePlaylistStore } from '../../stores/playlist';
import { t } from '../../core/i18n.js';
import { sleeveScene } from '../../core/rhythm/library-art.js';
import { LIBRARY } from '../../core/rhythm/repertoire.js';
import { albumGroups, playlistGroups, libraryCover, catalogueLinks } from '../../core/rhythm/library.js';

// History and drafts are keyed by MIDI fingerprint and sequence. Use all
// linked player IDs so a recording belongs to every playlist containing it.
export function useTrackShelf(r){
  const lists=usePlaylistStore(),selected=ref('');
  const index=computed(()=>{
    const {groups,loose,local,copies,players}=playlistGroups(r.app.songs,lists.playlists,r.local);
    const tags=r.app.tagsMap();
    const {originals}=catalogueLinks(LIBRARY.map(entry=>({entry,id:entry.id,musicKey:entry.key})),
      new Map([...players].map(([id,entry])=>[id,{entry,id,musicKey:copies.get(id)?.key}])),[]);
    const shelves=[],sleeves=new Map();
    function add(id,name,items){
      const keys=new Set();
      for(const row of items){
        const key=row.key||copies.get(row.id)?.key||originals.get(row.id)?.musicKey;
        if(!key)continue;
        keys.add(key);
        const item=sleeves.get(key)||{id:row.id||key,scene:sleeveScene(row),shelves:[]};
        item.shelves.push(name);
        if(!item.cover)item.cover=libraryCover(tags[row.id]?.cover);
        sleeves.set(key,item);
      }
      if(keys.size)shelves.push({id,name,keys});
    }
    for(const group of albumGroups(LIBRARY))add(group.id,group.id==='selection'?t('精选歌单'):group.name,group.items);
    for(const group of groups)add(group.id,group.name,group.items);
    add('loose',t('未归类'),loose);
    add('local',t('我的曲子'),local);
    return {shelves,sleeves};
  });
  const shelves=computed(()=>index.value.shelves);
  const filter=computed(()=>shelves.value.find(item=>item.id===selected.value));
  const includes=key=>!filter.value||filter.value.keys.has(key);
  const sleeve=(key,scene)=>index.value.sleeves.get(key)||{id:key,scene:scene||'night',shelves:[]};
  return {shelves,selected,includes,sleeve};
}
