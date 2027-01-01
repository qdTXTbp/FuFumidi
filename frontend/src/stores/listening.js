import { guideActions } from '../core/guide_actions.js';
import { defineStore } from 'pinia';
import { markRaw } from 'vue';
import {reorderVisible,sameOrder} from '../core/list-reorder.js';
import {manualOrder,moveMembers,memberKeys,songId,appendReferences,editHistory,restorable} from '../core/media-library/order.js';
import {currentSlot,queueStep,moveCursor} from '../core/media-library/queue.js';
import {mergeManifests} from '../core/media-library/manifests.js';
import {smartCount,smartItems,smartRule} from '../core/media-library/smart.js';
import { useAppStore } from './app';
import { usePlaylistStore } from './playlist';
import { useTabsStore } from './tabs';
import { t } from '../core/i18n.js';
import {decodeErrorCode,decodeErrorMessage} from '../core/media-library/decode-errors.js';
import {saveBatch,candidatesFor,restoreAssociation} from '../core/media-library/pairing.js';
import {currentResult,transcriptionCandidates,transcriptionRecord} from '../core/media-library/workflow.js';
import { AUDIO_DEFAULT, AUDIO_STATE, SPLIT_SNAPSHOT, audioRecord, snapshotOf, installSplit } from '../core/media-library/split.js';

const api=()=>window.fuBridge?.localAudio;
const prefKey='fufumidi_audio_view_v1';
const defaults=()=>({mode:'midi',tab:'library',list:'all',view:'songs',sort:'added',reverse:false,query:'',group:'',copy:false,
  selected:'',playMode:'order',level:false,balance:0,fade:0,output:'',gapless:false,visual:'bars'});
const pref=()=>{try{return {...defaults(),...JSON.parse(localStorage.getItem(prefKey)||'{}')};}catch{return defaults();}};
const strings=(ids,byId)=>ids.map(id=>byId.get(id)).filter(Boolean);
const sortText=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
const toItem=row=>({id:row.id,kind:'audio',name:row.title||row.displayName,song:null,audio:markRaw(row),
  meta:{fp:row.fp,size:row.size,path:row.path,dur:row.duration,time:row.added}});
const asRow=s=>s.audio||{id:s.id,legacy:true,title:s.name,displayName:s.name,added:s.meta?.time||0,
  duration:s.meta?.dur||0,size:s.meta?.size,fp:s.meta?.fp,versions:s.versions,path:s.meta?.path||'',artist:'',tags:''};

function audioErrorText(code) {
  const msg={linkChanged:t('原音频或 MIDI 已变更，请重新关联'),AUDIO_RELOCATE:t('文件已移动或已更改'),AUDIO_CHANGED:t('文件内容与原记录不同'),
    AUDIO_LIMIT:t('超出本机缓存限制'),AUDIO_SPACE:t('可用磁盘空间不足'),ENOSPC:t('可用磁盘空间不足'),AUDIO_SAVE:t('音频曲库未能保存'),
    EEXIST:t('文件已存在'),AUDIO_INVALID:t('无法读取音频'),AUDIO_DECODE:t('无法读取音频'),
    ENOENT:t('文件不存在'),EACCES:t('无权读取文件'),EPERM:t('无权读取文件'),
    AUDIO_PATH:t('文件格式或路径不受支持'),AUDIO_TIMEOUT:t('读取超时'),
    AUDIO_STREAM:t('未找到音轨'),AUDIO_DURATION:t('无法读取时长'),AUDIO_CUE:t('无效的分轨范围'),
    AUDIO_FFMPEG:t('找不到 FFmpeg'),AUDIO_LIST:t('无效的歌单')};
  return msg[code]||decodeErrorMessage(code,t)||t('音频操作失败');
}
function notify(err) {
  const code=err?.error||err?.message||err;
  if(code==='AUDIO_CANCELLED')return;
  useAppStore().toast(audioErrorText(code),'warn',{detail:String(code||'')});
}
export function groupKeys(row,view) {
  if(view==='album')return [row.album||t('未知专辑')];
  if(view==='artist')return [row.artist||t('未知艺术家')];
  if(view==='genre')return [row.genre||t('未分类')];
  if(view==='folder')return [row.folder||t('未分类')];
  if(view==='tags'){
    const values=String(row.tags||'').split(/[,，;；、]/).map(x=>x.trim()).filter(Boolean);
    return values.length?[...new Set(values)]:[t('未分类')];
  }
  return [];
}
export const useListening=defineStore('listening',{
  state:()=>({
    prefs:pref(), ready:false,locked:false,loading:false,issue:'',progress:null,importErrors:[],
    // Transient interaction state is never written to either index.
    undoEdits:[],redoEdits:[],dropList:'',pendingMidi:null,
    libraryOrder:[],playlists:[], favorites:[], privateLists:[], stats:{}, queueIds:[], queueCursor:null, links:[], origins:{}, transcriptions:[], midiMode:'order',
    missing:{}, decoding:false, target:'', decoded:false, detailId:'', menuId:'', alignmentId:'', alignmentFocus:null, lastReport:null,
  }),
  getters:{
    suggestions(){
      const linked=new Set(this.links.map(l=>JSON.stringify([l.audioId,l.midiId])));
      const songs=useAppStore().midiSongs;
      return transcriptionCandidates(this.transcriptions,this.byId,songs,candidatesFor(this.library,songs,this.origins))
        .filter(r=>!linked.has(JSON.stringify([r.audioId,r.midiId])));
    },
    audioMode:s=>s.prefs.mode==='audio',
    library(){return useAppStore().songs.filter(s=>s.kind==='audio').map(asRow);},
    byId(){return new Map(this.library.map(row=>[row.id,row]));},
    active(){return this.playlists.find(p=>p.id===this.prefs.list);},
    manualLists(){return this.playlists.filter(p=>!p.smart);},
    smartCounts(){return Object.fromEntries(this.playlists.filter(p=>p.smart).map(p=>[p.id,smartCount(p.smart,this.library,this.favs,this.stats)]));},
    favs:s=>new Set(s.favorites),
    current(){return this.byId.get(useAppStore().currentId)||null;},
    selected(){return this.byId.get(this.prefs.selected)||this.current||null;},
    queue(){return strings(this.queueIds,this.byId);},
    queueSlots(){
      const rows=this.queueIds.length || this.queueCursor?.slot==='' ? this.queue : this.library;
      return memberKeys(rows.map(r=>r.id));
    },
    activeSlot(){return currentSlot(this.queueSlots,this.current?.id,this.queueCursor);},
    counts(){
      const values=Object.values(this.stats);
      return {all:this.library.length,favorites:this.favorites.length,queue:this.queue.length,
        recent:values.filter(x=>x.last).length,most:values.filter(x=>x.c>0).length};
    },
    canReorder(){
      if(this.active?.smart)return false;
      const {list,sort,reverse}=this.prefs;
      return list==='queue'||(sort==='added'&&!reverse&&!['recent','most'].includes(list));
    },
    natural(){return manualOrder(this.library,this.libraryOrder);},
    filtered(){
      const {query,list,sort,reverse}=this.prefs;
      let items;
      if(list==='favorites')items=strings(this.favorites,this.byId);
      else if(list==='queue')items=this.queue;
      else if(list==='recent'||list==='most')items=this.library.filter(s=>this.stats[s.id]?.c);
      else if(this.active?.smart)items=smartItems(this.active.smart,this.library,this.favs,this.stats);
      else if(this.active)items=strings(this.active.songIds,this.byId);
      else items=strings(this.natural,this.byId);
      const q=String(query??'').normalize('NFKC').toLocaleLowerCase().trim();
      if(q)items=items.filter(s=>[s.title,s.displayName,s.artist,s.album,s.genre,s.tags,s.folder,s.codec]
        .some(x=>x && String(x).normalize('NFKC').toLocaleLowerCase().includes(q)));
      if(list==='queue'||this.active?.smart)return items;
      const key=sort==='added'?(list==='recent'?'last':list==='most'?'c':'order'):sort;
      if(key!=='order')items=[...items].sort((a,b)=>{
        if(key==='c'||key==='last')return (this.stats[b.id]?.[key]||0)-(this.stats[a.id]?.[key]||0);
        if(key==='added'||key==='duration')return (b[key]||0)-(a[key]||0);
        if(key==='trackNumber')return Number(a.trackNumber||0)-Number(b.trackNumber||0);
        return sortText.compare(a[key]||'',b[key]||'');
      });
      return reverse?[...items].reverse():items;
    },
    groups(){
      const map=new Map();
      if(this.prefs.view==='songs')return [];
      for(const s of this.filtered)for(const value of groupKeys(s,this.prefs.view)){
        if(!map.has(value))map.set(value,{id:value,sample:s,count:0});
        map.get(value).count++;
      }
      return [...map.values()].sort((a,b)=>sortText.compare(a.id,b.id));
    },
    visible(){
      const {view,group}=this.prefs;
      return group&&view!=='songs'?this.filtered.filter(row=>groupKeys(row,view).includes(group)):this.filtered;
    },
  },
  actions:{
    notify,
    savePrefs(){
      try{localStorage.setItem(prefKey,JSON.stringify(this.prefs));}
      catch{useAppStore().toast(t('音频曲库未能保存'),'warn');}
    },
    persist(){
      if(this.locked || !this.ready)return;
      const {libraryOrder,playlists,favorites,stats,privateLists,queueIds,queueCursor,links,origins,transcriptions}=this;
      try{
        const raw=JSON.stringify({version:1,libraryOrder,playlists,favorites,stats,privateLists,queueIds,queueCursor,links,origins,transcriptions,activePlaylistId:this.prefs.list});
        localStorage.setItem(AUDIO_STATE,raw);
        if(this.issue===t('音频曲库未能保存'))this.issue='';
        void window.fuBridge?.dbKvSet?.(AUDIO_STATE,JSON.parse(raw)).catch(()=>{this.issue=t('音频曲库未能保存');});
        return true;
      }catch{this.issue=t('音频曲库未能保存');useAppStore().toast(this.issue,'warn');}
    },
    rememberSource(id,path) {
      if(!id||!path||this.locked)return;
      const list=this.origins[id]||[];
      if(!list.includes(path))this.origins[id]=[path,...list].slice(0,12);
    },
    rememberTranscription(source,midi,task) {
      const previous=this.transcriptions;
      const record=transcriptionRecord(previous,source,midi,task);
      if(previous.includes(record))return record;
      this.transcriptions=[record,...previous];
      if(this.persist())return record;
      this.transcriptions=previous;
      return null;
    },
    confirmLinks(pairs) {
      const previous=this.links;
      try {
        const midis=new Map(useAppStore().midiSongs.map(m=>[m.id,m]));
        const results=new Map();
        for(const r of this.transcriptions){
          const key=JSON.stringify([r.audioId,r.midiId]);
          if(!results.has(key)&&currentResult(r,this.byId.get(r.audioId),midis.get(r.midiId)))results.set(key,r);
        }
        this.links=saveBatch(previous,pairs.map(p=>{
          const source=results.get(JSON.stringify([p.audioId,p.midiId]));
          return source?{...p,source:'transcription',taskId:source.taskId}:p;
        }),this.byId,midis);
        if(this.persist())return true;
        this.links=previous;
      }catch(e){notify(e);}
      return false;
    },
    restoreLink(previousPair,audioId,midiId) {
      const previous=this.links;
      try {
        const midis=new Map(useAppStore().midiSongs.map(m=>[m.id,m]));
        this.links=restoreAssociation(previous,previousPair,this.byId.get(audioId),midis.get(midiId),midis);
        if(this.persist())return true;
      }catch(e){notify(e);}
      this.links=previous;
      return false;
    },
    unlink(pair){
      const old=this.links;
      this.links=old.filter(p=>p.midiId!==pair.midiId||p.audioId!==pair.audioId);
      if(this.persist())return true;
      this.links=old;return false;
    },
    async boot(app) {
      const bridge=window.fuBridge, pl=usePlaylistStore(), def=t('默认歌单');
      this.midiMode=app.playMode;
      try {
        for(const s of app.songs)if(audioRecord(s))s.kind='audio';
        for(const key of [SPLIT_SNAPSHOT,AUDIO_STATE]){
          if(!localStorage.getItem(key)){
            const backup=await bridge?.dbKvGet?.(key);
            if(backup?.version===1)localStorage.setItem(key,JSON.stringify(backup));
          }
        }
        const snapshot=snapshotOf(pl,JSON.parse(localStorage.getItem('fufumidi_stats')||'{}'),app.songs);
        const {midi,audio,original}=installSplit(localStorage,snapshot,def);
        if(original && bridge?.dbKvSet) {
          await bridge.dbKvSet(SPLIT_SNAPSHOT,original);
          await bridge.dbKvSet(AUDIO_STATE,audio);
        }
        if(midi){
          pl.$patch(midi);
          pl.persist();pl.persistFavs();
          await pl.flushDb();
        } else if(audio.privateLists?.length) {
          // A SQL-only recovery may include older mixed lists.
          pl.playlists=pl.playlists.filter(p=>!audio.privateLists.includes(p.id));
        }
        const oldIds=new Set(snapshot.ids);
        if(oldIds.size){
          for(const p of pl.playlists)p.songIds=p.songIds.filter(k=>!oldIds.has(k));
          pl.favorites=pl.favorites.filter(k=>!oldIds.has(k));
        }
        for(const k of ['playlists','favorites','privateLists','stats','queueIds','queueCursor','links','origins'])if(audio[k])this[k]=audio[k];
        if(Array.isArray(audio.libraryOrder))this.libraryOrder=audio.libraryOrder;
        if(Array.isArray(audio.transcriptions))this.transcriptions=audio.transcriptions;
        if(!localStorage.getItem(prefKey) && audio.activePlaylistId!==AUDIO_DEFAULT)this.prefs.list=audio.activePlaylistId;
      }catch(e){
        this.locked=true;this.issue=t('音频曲库暂时只读');
        app.toast(this.issue,'warn',{detail:e.message});
      }
      if(api()){
        try{
          let after=0;
          for(;;){
            const batch=await api().page(after);
            if(batch.error)throw Error(batch.error);
            app.songs.push(...batch.rows.map(toItem));
            if(!batch.more)break;
            if(batch.next<=after)throw Error('AUDIO_PAGE');
            after=batch.next;
            await new Promise(resolve=>setTimeout(resolve,0));
          }
        }catch(e){this.issue=t('曲库读取失败');notify(e);}
      }
      this.ready=true;
    },
    selectList(id){
      this.prefs.list=id;this.prefs.group='';this.prefs.query='';this.prefs.tab='library';
      if(id==='queue')this.prefs.view='songs';
      this.savePrefs();
    },
    browse(mode){
      if(!['midi','audio'].includes(mode))return;
      this.prefs.mode=mode;this.savePrefs();
    },
    setView(view){
      this.prefs.view=view;this.prefs.group='';this.savePrefs();
    },
    newList(name,ids=[]){
      if(this.locked||!this.ready||this.loading||!name?.trim())return;
      const id='audio:list:'+crypto.randomUUID();
      const previous=this.playlists;
      this.playlists=[...previous,{id,name:name.trim().slice(0,120),songIds:ids.filter(key=>this.byId.has(key))}];
      if(this.persist())return id;
      this.playlists=previous;
    },
    saveSmart(id,name,input){
      const smart=smartRule(input);
      if(!smart||this.locked||!this.ready||this.loading||!name?.trim())return false;
      const prev=this.playlists.find(p=>p.id===id);
      if(id&&!prev?.smart)return false;
      const list={id:id||'audio:smart:'+crypto.randomUUID(),name:name.trim().slice(0,120),songIds:[],smart};
      const before=this.playlists;
      this.playlists=prev?before.map(p=>p.id===id?list:p):[...before,list];
      if(!this.persist()){
        this.playlists=before;
        return false;
      }
      this.selectList(list.id);
      return true;
    },
    async create(ids=[]){
      if(this.locked||!this.ready||this.loading)return;
      const name=await useAppStore().promptDialog({title:t('新建歌单')});
      const id=this.newList(name,ids);if(id)this.selectList(id);
    },
    async editList(list,remove){
      if(!list || this.locked || !this.ready || this.loading)return;
      const app=useAppStore();
      if(remove){
        if(!await app.confirmDialog({title:t('删除歌单'),msg:list.smart?t('仅删除智能规则，保留全部曲目'):t('仅移除歌单，保留音频和原文件')}))return;
        const previous=this.playlists,selected=this.prefs.list===list.id;
        this.playlists=this.playlists.filter(p=>p.id!==list.id);
        if(selected)this.prefs.list='all';
        if(!this.persist()){
          this.playlists=previous;
          if(selected)this.prefs.list=list.id;
          return;
        }
        if(selected)this.selectList('all');
      }else{
        const name=await app.promptDialog({title:t('重命名'),value:list.name});
        if(!name?.trim())return;
        const previous=list.name;
        list.name=name.trim().slice(0,120);
        if(!this.persist())list.name=previous;
      }
    },
    orderOf(target){
      if(target==='lists')return this.playlists.map(p=>p.id);
      if(target==='queue')return this.queueIds;
      if(target==='favorites')return this.favorites;
      if(target==='all')return this.natural;
      return this.manualLists.find(p=>p.id===target)?.songIds;
    },
    applyOrder(target,ids){
      if(target==='lists'){
        const catalog=new Map(this.playlists.map(p=>[p.id,p]));
        this.playlists=ids.map(id=>catalog.get(id));
      }else if(target==='queue')this.queueIds=ids;
      else if(target==='favorites')this.favorites=ids;
      else if(target==='all')this.libraryOrder=ids;
      else this.playlists.find(p=>p.id===target).songIds=ids;
    },
    editOrder(target,before,after,slots=null){
      if(this.locked||!this.ready||!before||!sameOrder(this.orderOf(target),before))return false;
      if(sameOrder(before,after)&&(target!=='queue'||!slots||sameOrder(memberKeys(before),slots)))return false;
      const edit={target,before:before.slice(),after:after.slice()};
      if(target==='queue'){
        edit.slots=slots||memberKeys(after);
        edit.previousCursor=this.queueCursor;
        this.queueCursor=moveCursor(this.queueCursor,before,after,edit.slots);
        edit.nextCursor=this.queueCursor;
      }
      this.applyOrder(target,after);
      if(!this.persist()){
        this.applyOrder(target,before);
        if(edit.slots)this.queueCursor=edit.previousCursor;
        return false;
      }
      this.undoEdits=editHistory(this.undoEdits,markRaw(edit));
      this.redoEdits=[];
      return true;
    },
    undoList(redo=false){
      if(this.locked||this.loading||!this.ready)return false;
      const stack=redo?this.redoEdits:this.undoEdits;
      const edit=stack.at(-1);
      if(!edit)return false;
      const current=this.orderOf(edit.target);
      if(!restorable(current,edit,redo)){
        stack.pop();useAppStore().toast(t('列表已更改，已跳过过期操作'),'warn');return false;
      }
      const next=(redo?edit.after:edit.before).slice(),previous=this.queueCursor;
      if(edit.slots){
        this.queueCursor=previous===(redo?edit.previousCursor:edit.nextCursor)
          ?(redo?edit.nextCursor:edit.previousCursor)
          :moveCursor(previous,current,next,edit.slots,!redo);
      }
      this.applyOrder(edit.target,next);
      if(!this.persist()){this.applyOrder(edit.target,current);this.queueCursor=previous;return false;}
      stack.pop();(redo?this.undoEdits:this.redoEdits).push(edit);
      useAppStore().toast(redo?t('已重做'):t('已撤销'),'ok');
      return true;
    },
    reorderLists(id,target,before=true){
      const ids=this.orderOf('lists');
      return this.editOrder('lists',ids,reorderVisible(ids,ids,[id],target,before));
    },
    reorderMembers(visible,group,target,before=true){
      if(!this.canReorder||this.loading)return false;
      const id=this.prefs.list, order=this.orderOf(id);
      if(id==='queue'){
        const slots=reorderVisible(memberKeys(order),visible,group,target,before);
        return this.editOrder(id,order,slots.map(songId),slots);
      }
      return !!order && this.editOrder(id,order,moveMembers(order,visible,group,target,before));
    },
    insert(ids,target,announce=false){
      const order=this.orderOf(target);
      if(this.locked||!order||target==='all'||target==='lists')return false;
      const next=appendReferences(order,ids,this.byId);
      const ok=this.editOrder(target,order,next);
      if(announce){
        const name=target==='queue'?t('播放队列'):target==='favorites'?t('我的收藏'):this.playlists.find(p=>p.id===target)?.name;
        if(ok)useAppStore().toast(name+' · '+t('已加入')+' '+(next.length-order.length),'ok');
        else if(next===order)useAppStore().toast(t('已在列表中'),'warn');
      }
      return ok;
    },
    toggle(id){
      if(this.locked||!this.byId.has(id))return;
      const next=this.favs.has(id)?this.favorites.filter(x=>x!==id):[...this.favorites,id];
      this.editOrder('favorites',this.favorites,next);
    },
    track(id){
      this.stats[id]={c:(this.stats[id]?.c||0)+1,last:Date.now()};this.persist();
    },
    removeMembers(keys){
      const target=this.prefs.list;
      if(this.active?.smart||(!this.active&&!['queue','favorites'].includes(target)))return false;
      const order=this.orderOf(target),slots=memberKeys(order),remove=new Set(keys);
      const remaining=slots.filter(key=>!remove.has(key));
      return this.editOrder(target,order,remaining.map(songId),remaining);
    },
    async hide(row){
      const app=useAppStore();
      if(row.legacy||this.locked||!await app.confirmDialog({title:t('从音频曲库移除'),msg:t('仅移除本机索引，保留原文件')}))return;
      const res=await api().hide(row.id);
      if(res?.error)return notify(res);
      if(app.currentId===row.id){
        app.stopPlay();app.releaseAudio();this.switched(app,'midi');
        app.currentId=null;app.totalSec=0;
        try{if(localStorage.getItem('fufumidi_active')===row.id)localStorage.removeItem('fufumidi_active');}catch{}
      }
      app.songs=app.songs.filter(s=>s.id!==row.id);
      useTabsStore().forget(row.id);
      this.libraryOrder=this.libraryOrder.filter(id=>id!==row.id);
      this.favorites=this.favorites.filter(id=>id!==row.id);
      const kept=memberKeys(this.queueIds).filter(key=>songId(key)!==row.id),next=kept.map(songId);
      this.queueCursor=this.queueCursor?.id===row.id?null:moveCursor(this.queueCursor,this.queueIds,next,kept);
      this.queueIds=next;
      for(const p of this.playlists)p.songIds=p.songIds.filter(id=>id!==row.id);
      delete this.stats[row.id];delete this.missing[row.id];
      if(this.prefs.selected===row.id){this.prefs.selected='';this.savePrefs();}
      if(this.detailId===row.id)this.detailId='';
      if(this.menuId===row.id)this.menuId='';
      if(this.alignmentId===row.id)this.alignmentId='';
      if(this.alignmentFocus?.audioId===row.id)this.alignmentFocus=null;
      if(this.pendingMidi?.audioId===row.id)this.pendingMidi=null;
      this.persist();
    },
    replace(row){
      // Cover and label overrides can succeed when the source is offline.
      // Only a successful open, import or relocation proves it is back.
      if(!row?.id)return;
      const app=useAppStore(),item=app.songs.find(s=>s.id===row.id&&s.kind==='audio');
      if(item)Object.assign(item,toItem(row));
    },
    verifiedSource(original,source){
      if(!original)return;
      const current=this.byId.get(original.id);
      // An explicit relocation or tag write during a preload takes priority.
      if(!current || current.fp!==original.fp || current.path!==original.path || current.mtimeMs!==original.mtimeMs)return false;
      if(source && (source.path!==current.path || source.mtimeMs!==current.mtimeMs || source.size!==current.size)){
        this.replace({...current,...source});
      }
      delete this.missing[original.id];
      return true;
    },
    async locate(id) {
      const result=await api().locate(id);
      if(result.error)return notify(result);
      if(result.cancelled)return;
      const {relocatedIds,...row}=result;
      this.replace(row);
      delete this.missing[row.id];
      if(relocatedIds?.length){
        const affected=new Set(relocatedIds);
        const {path,displayName,folder,mtimeMs,size}=row;
        for(const item of useAppStore().songs){
          if(!item.audio||!affected.has(item.id))continue;
          Object.assign(item,toItem({...item.audio,path,displayName,folder,mtimeMs,size}));
          delete this.missing[item.id];
        }
      }
    },
    async saveList(format,rows=this.visible){
      const r=await api().export(rows.filter(row=>!row.legacy).map(row=>row.id),format);
      if(r.error)notify(r);
      else if(r.count)useAppStore().toast(t('已导出')+' '+r.count,'ok');
    },
    async ingest(kind='files',files,destination){
      const request=Symbol(), guided=guideActions.begin('library.local',request);
      const app=useAppStore();
      if(this.loading||this.locked||!this.ready){
        if(kind==='drop')app.toast(this.locked?t('音频曲库暂时只读'):t('当前任务进行中，请稍后重试'),'warn');
        return;
      }
      const target=destination ?? (this.active?.smart?'all':this.active?.id) ?? 'all';
      if(target!=='all'&&(target==='lists'||!this.orderOf(target)))return app.toast(t('目标列表不可用'),'warn');
      if(kind==='drop'&&(!files?.length||files.some(f=>/\.(?:mid|midi|kar|rmi|smf)$/i.test(f.name))))
        return app.toast(t('请将单个 MIDI 拖至音频曲目进行配对'),'warn');
      if(!api()){app.toast(t('请使用桌面版'),'warn');return;}
      this.loading=true;this.progress={visited:0};this.importErrors=[];this.lastReport=null;
      const ids=new Set();
      const targetName=target==='queue'?t('播放队列'):target==='favorites'?t('我的收藏'):this.playlists.find(p=>p.id===target)?.name;
      const items=new Map(app.songs.map(s=>[s.id,s]));
      const off=api().onBatch(batch=>{
        this.progress={visited:batch.visited,count:batch.count,duplicates:batch.duplicates,failures:batch.failures};
        const added=[];
        for(const row of batch.rows){
          const item=toItem(row);
          if(items.has(row.id))Object.assign(items.get(row.id),item);
          else {items.set(row.id,item);added.push(item);}
          ids.add(row.id);delete this.missing[row.id];
        }
        if(added.length){app.songs.push(...added);guided(request);}
      });
      try{
        const res=kind==='drop'?await api().drop(files,this.prefs.copy):await api().import(kind,this.prefs.copy);
        if(res.error){notify(res);return;}
        let action='';
        const source=this.playlists.find(p=>p.id===target)?.manifestKey;
        const rescanning=!destination&&source&&res.lists?.some(p=>p.manifestKey===source);
        if(target!=='all'&&ids.size&&!rescanning){
          const prev=this.orderOf(target);
          if(!prev)action=t('目标列表不可用');
          else {
            const count=prev.length;
            this.insert([...ids],target);
            action=targetName+' · '+t('已加入')+' '+(this.orderOf(target).length-count);
          }
        }
        const previous=this.playlists;
        const merged=mergeManifests(previous,res.lists,()=> 'audio:list:'+crypto.randomUUID());
        if(merged!==previous){
          this.playlists=merged;
          if(!this.persist())this.playlists=previous;
        }
        if(!res.count&&!res.duplicates&&!res.failures&&res.cancelled)return;
        this.lastReport=res;
        this.importErrors=(res.errors||[]).map(e=>({...e,error:audioErrorText(e.error)+' ('+e.error+')'}));
        if(ids.size && !destination){
          if(target==='all')this.selectList('all');
          this.prefs.query='';this.prefs.group='';this.prefs.view='songs';this.prefs.tab='library';this.savePrefs();
        }
        app.toast([res.cancelled?t('已取消'):'',action,t('已导入')+' '+res.count,t('重复')+' '+res.duplicates,t('失败')+' '+res.failures].filter(Boolean).join(' · '),
          res.failures?'warn':'ok',{detail:this.importErrors.map(x=>x.name+' · '+x.error).join('\n')});
      }catch(e){notify(e);}
      finally{off();this.loading=false;this.progress=null;}
    },
    cancel(){return api()?.cancel('import');},
    transport(songs){
      const entries=songs.filter(s=>s.kind==='audio');
      if(!this.queueIds.length)return this.queueCursor?.slot===''?[]:entries;
      const byId=new Map(entries.map(s=>[s.id,s]));
      return strings(this.queueIds,byId);
    },
    neighbor(id,mode,dir,ended=false){
      return queueStep(this.queueSlots,id,this.queueCursor,mode,dir,ended);
    },
    sameSlot(slot){return this.activeSlot===slot;},
    selectQueueItem(id,plan){
      if(plan?.ids)this.queueIds=plan.ids;
      const old=this.queueCursor;
      if(!plan&&old?.id===id)return;
      const slot=currentSlot(this.queueSlots,id,plan);
      this.queueCursor=slot?{id,slot}:null;
    },
    async play(id,rows=this.visible,slot=''){
      if(!this.byId.has(id))return;
      const app=useAppStore();
      // A search in the active queue must never trim hidden entries.
      const keep=this.prefs.list==='queue'&&this.queueIds.includes(id);
      let ids=keep?undefined:rows.map(x=>x.id);
      if(ids&&!ids.includes(id))ids=this.queueIds.includes(id)?undefined:[id];
      const plan={id,slot:slot||'1:'+id,ids};
      this.target=id;
      try{
        if(app.currentId===id && !this.missing[id]&&(!slot||slot===this.activeSlot)){
          app.cancelAudioSwitch();
          this.selectQueueItem(id,plan);
          if(!app.playing)await app.togglePlay();
        }else await app.playSongById(id,'manual',plan);
        if(app.currentId!==id||this.target!==id)return;
        this.prefs.selected=id;
        this.savePrefs();this.persist();
      }finally{if(this.target===id)this.target='';}
    },
    switched(app,kind,decoded=false){
      if(kind==='audio'&&!app.isAudio){this.midiMode=app.playMode;app.playMode=this.prefs.playMode;}
      if(kind==='midi'&&app.isAudio)app.playMode=this.midiMode;
      this.decoded=decoded;
    },
    async prepare(id){
      this.decoding=true;
      const req=++prepareSerial;
      const original=this.byId.get(id);
      pendingProbe?.abort();
      const controller=pendingProbe=new AbortController();
      try{
        for(const fallback of [false,true]){
          const r=await api().open(id,fallback);
          if("error" in r)throw Error(r.error);
          if(req!==prepareSerial){this.release(r.url);return;}
          try{
            await testMedia(r.url,controller.signal);
            if(req!==prepareSerial){this.release(r.url);return;}
            if(this.verifiedSource(original,r.source)===false){this.release(r.url);return;}
            return r;
          }catch(e){
            this.release(r.url);
            if(r.decoded || req!==prepareSerial)throw e;
          }
        }
      }catch(e){
        if(req===prepareSerial && e.message!=='AUDIO_CANCELLED'){
          // A capacity or decoding error does not invalidate a source path.
          if(['AUDIO_RELOCATE','AUDIO_CHANGED','ENOENT','ENOTDIR','EACCES','EPERM'].includes(e.message))
            this.missing[id]=e.message;
          notify(decodeErrorCode(e)||e);
        }
      }finally{if(req===prepareSerial){pendingProbe=null;this.decoding=false;}}
    },
    release(url){if(url?.startsWith('fufu-media:'))void api()?.close(url).catch(()=>{});},
    cancelPrepare(){
      if(!this.decoding)return;
      prepareSerial++;this.decoding=false;
      pendingProbe?.abort();pendingProbe=null;
      void api()?.cancel('play');
    },
  },
});
let prepareSerial=0,pendingProbe=null;
function testMedia(url,signal){
  return new Promise((resolve,reject)=>{
    const audio=new Audio();audio.crossOrigin='anonymous';audio.preload='auto';
    const done=ok=>{
      signal.removeEventListener('abort',abort);
      clearTimeout(timeout);audio.oncanplay=audio.onerror=null;
      audio.removeAttribute('src');audio.load();
      if(ok)resolve();else reject(Error(signal.aborted?'AUDIO_CANCELLED':'AUDIO_DECODE'));
    };
    const abort=()=>done(false);
    const timeout=setTimeout(()=>done(false),12000);
    if(signal.aborted){abort();return;}
    signal.addEventListener('abort',abort,{once:true});
    audio.oncanplay=()=>done(true);audio.onerror=()=>done(false);audio.src=url;
  });
}
