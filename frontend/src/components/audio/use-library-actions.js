import {computed,ref,watch} from 'vue';
import {t} from '../../core/i18n.js';
import {selectionFor} from '../../core/list-reorder.js';
import {memberKeys,songId,stepTarget} from '../../core/media-library/order.js';
import {audioDrag,beforeRow,historyKeys,restoreFocus} from './audio-drag.js';
import {midiName,usePairDrop} from './pair-drop.js';

export function useLibraryActions(audio,app,{reset,link,select,canEdit,menu}){
  const keys=computed(()=>memberKeys(audio.visible.map(row=>row.id)));
  const table=computed(()=>audio.visible.map((row,i)=>({id:keys.value[i],row})));
  const selected=ref([]),anchor=ref(''),multi=ref(false);
  const marked=computed(()=>new Set(selected.value));
  const active=computed(()=>!!selected.value.length&&(multi.value||selected.value.length>1));
  const external=ref(''),manual=computed(()=>audio.canReorder);
  const {offer,importMidi,reset:cancelPair}=usePairDrop((row,id)=>{
    audio.pendingMidi={audioId:row.id,midiId:id};link(row);
  });

  function clear(){
    selected.value=[];anchor.value='';multi.value=false;
  }
  function choose(id,e={},from=''){
    const range=!!e.shiftKey;
    if(range&&!anchor.value)anchor.value=from||id;
    const additive=e.ctrlKey||e.metaKey||multi.value&&!range;
    selected.value=selectionFor(keys.value,selected.value,anchor.value,id,{range,additive});
    if(!range||!anchor.value)anchor.value=id;
    if(!selected.value.length)multi.value=false;
    const next=audio.byId.get(songId(marked.value.has(id)?id:selected.value.at(-1)||''));
    if(next)select(next);
    else audio.prefs.selected='';
  }
  function selectAll(){
    selected.value=keys.value.slice();anchor.value=selected.value[0]||'';multi.value=true;
  }
  function copy(target){
    if(target)audio.insert(selected.value.map(songId),target,true);
    menu.value=null;
  }
  function step(id,direction){
    const group=marked.value.has(id)?selected.value:[id];
    const target=stepTarget(keys.value,group,direction);
    if(target!==undefined)audio.reorderMembers(keys.value,group,target,direction<0);
  }
  function keyboard(e){
    if(e.target.closest('input,textarea,select,[contenteditable=true],.detail'))return;
    const cmd=e.metaKey||e.ctrlKey,id=e.target.closest('[data-audio-slot]')?.dataset.audioSlot;
    if(cmd&&e.key.toLowerCase()==='a')selectAll();
    else if((cmd&&e.key.toLowerCase()==='d')||e.key==='Escape'&&!menu.value)clear();
    else if(e.altKey&&id&&['ArrowUp','ArrowDown'].includes(e.key)&&manual.value)step(id,e.key==='ArrowUp'?-1:1);
    else if(cmd&&id&&e.key===' ')choose(id,e);
    else return historyKeys(e,audio);
    e.stopPropagation();e.preventDefault();restoreFocus(e.target);
  }
  const {drag,preview,held}=audioDrag({
    start(e){
      if(!canEdit.value||e.target.closest('button,input,select'))return false;
      const row=e.target.closest('[data-audio-slot]'),id=row?.dataset.audioSlot;
      if(!id)return false;
      const group=marked.value.has(id)?selected.value.slice():[id];
      return {id,group,handle:!!e.target.closest('.grip'),keys:keys.value,
        text:group.length>1?group.length+' · '+t('歌曲'):row.querySelector('b')?.textContent};
    },
    hold({id}){
      multi.value=true;
      if(!marked.value.has(id))choose(id);
    },
    hit(el,s){
      const entry=el?.closest('[data-audio-target]:not([data-read-only])');
      const target=entry?.dataset.audioTarget;
      audio.dropList=target&&target!=='all'&&target!==audio.prefs.list?target:'';
      if(audio.dropList)return {target,text:t('加入')+' · '+entry.querySelector('span')?.textContent};
      if(!el||!s.root.contains(el))return;
      if(!manual.value)return {blocked:true,text:t('自动排序中，可拖入歌单')};
      const row=el.closest('[data-audio-slot]');
      if(!row)return el===s.root?{id:null}:null;
      const id=row.dataset.audioSlot;
      if(!s.payload.group.includes(id))return {id,before:beforeRow(row,s.y)};
    },
    commit(hit,src){
      if(src.keys!==keys.value||!canEdit.value)return;
      if(hit.target)audio.insert(src.group.map(songId),hit.target,true);
      else if(hit.blocked)app.toast(t('自动排序中，可拖入歌单'),'warn');
      else if(hit.id!==undefined)audio.reorderMembers(src.keys,src.group,hit.id,hit.before);
    },
    reset(){audio.dropList='';},
  });
  watch(reset,()=>{drag.cancel();cancelPair();clear();});
  watch(keys,next=>{
    drag.cancel();
    if(!selected.value.length)return;
    selected.value=next.filter(id=>marked.value.has(id));
    if(!selected.value.length)clear();
  });
  function drop(e){
    external.value='';
    const files=Array.from(e.dataTransfer.files||[]);
    const id=e.target.closest('[data-audio-slot]')?.dataset.audioSlot;
    if(id&&files.length===1&&midiName(files[0].name))return importMidi(audio.byId.get(songId(id)),files[0]);
    const target=['queue','favorites'].includes(audio.prefs.list)?audio.prefs.list:undefined;
    void audio.ingest('drop',files,target);
  }
  return {keys,table,selected,marked,active,multi,manual,drag,preview,held,external,
    choose,selectAll,clear,copy,step,keyboard,drop,offer};
}
