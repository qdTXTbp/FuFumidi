import { defineStore } from 'pinia';
import { markRaw } from 'vue';
import { useAppStore } from './app';
import { usePlaylistStore } from './playlist';
import { useTabsStore } from './tabs';
import { t } from '../core/i18n.js';
import {saveAssociation,candidatesFor} from '../core/media-library/pairing.js';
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
  duration:s.meta?.dur||0,size:s.meta?.size,fp:s.meta?.fp,path:s.meta?.path||'',artist:'',tags:''};

function notify(err) {
  const msg={AUDIO_RELOCATE:t('文件已移动或已更改'),AUDIO_CHANGED:t('文件内容与原记录不同'),
    AUDIO_LIMIT:t('超出本机缓存限制'),AUDIO_SPACE:t('可用磁盘空间不足'),ENOSPC:t('可用磁盘空间不足'),
    EEXIST:t('文件已存在'), AUDIO_INVALID:t('无法读取音频'),AUDIO_DECODE:t('无法读取音频')};
  const code=err?.error||err?.message||err;
  if(code==='AUDIO_CANCELLED')return;
  useAppStore().toast(msg[code]||t('音频操作失败'),'warn',{detail:String(code||'')});
}
export function groupKeys(row,view) {
  if(view==='album')return [row.album||t('未知专辑')];
  if(view==='artist')return [row.artist||t('未知艺术家')];
  if(view==='genre')return [row.genre||t('未分类')];
  if(view==='folder')return [row.folder||t('未分类')];
  if(view==='tags'){
    const values=String(row.tags||'').split(/[,，;；]/).map(x=>x.trim()).filter(Boolean);
    return values.length?[...new Set(values)]:[t('未分类')];
  }
  return [];
}
export const useListening=defineStore('listening',{
  state:()=>({
    prefs:pref(), ready:false,locked:false,loading:false,issue:'',progress:null,importErrors:[],
    playlists:[], favorites:[], privateLists:[], stats:{}, queueIds:[], links:[], origins:{}, transcriptions:[], midiMode:'order',
    missing:{}, decoding:false, target:'', decoded:false, detailId:'', menuId:'', alignmentId:'', lastReport:null,
  }),
  getters:{
    suggestions(){
      const linked=new Set(this.links.map(l=>l.audioId+'|'+l.midiId));
      const songs=useAppStore().midiSongs;
      return transcriptionCandidates(this.transcriptions,this.byId,songs,candidatesFor(this.library,songs,this.origins))
        .filter(r=>!linked.has(r.audioId+'|'+r.midiId));
    },
    audioMode:s=>s.prefs.mode==='audio',
    library(){return useAppStore().songs.filter(s=>s.kind==='audio').map(asRow);},
    byId(){return new Map(this.library.map(row=>[row.id,row]));},
    active(){return this.playlists.find(p=>p.id===this.prefs.list);},
    favs:s=>new Set(s.favorites),
    current(){return this.byId.get(useAppStore().currentId)||null;},
    selected(){return this.byId.get(this.prefs.selected)||this.current||null;},
    queue(){return strings(this.queueIds,this.byId);},
    counts(){
      const values=Object.values(this.stats);
      return {all:this.library.length,favorites:this.favorites.length,queue:this.queue.length,
        recent:values.filter(x=>x.last).length,most:values.filter(x=>x.c>0).length};
    },
    filtered(){
      const {query,list,sort,reverse}=this.prefs;
      let items;
      if(list==='favorites')items=strings(this.favorites,this.byId);
      else if(list==='queue')items=this.queue;
      else if(list==='recent'||list==='most')items=this.library.filter(s=>this.stats[s.id]?.c);
      else if(this.active)items=strings(this.active.songIds,this.byId);
      else items=this.library;
      const q=query.toLocaleLowerCase().trim();
      if(q)items=items.filter(s=>[s.title,s.displayName,s.artist,s.album,s.genre,s.tags,s.folder,s.codec].some(x=>x?.toLocaleLowerCase().includes(q)));
      if(list==='queue')return items;
      const key=sort==='added'?(list==='recent'?'last':list==='most'?'c':this.active?'order':sort):sort;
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
      const {playlists,favorites,stats,privateLists,queueIds,links,origins,transcriptions}=this;
      try{
        const raw=JSON.stringify({version:1,playlists,favorites,stats,privateLists,queueIds,links,origins,transcriptions,activePlaylistId:this.prefs.list});
        localStorage.setItem(AUDIO_STATE,raw);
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
        let next=previous;
        for(const p of pairs) {
          const audio=this.byId.get(p.audioId),midi=midis.get(p.midiId);
          const source=this.transcriptions.find(r=>currentResult(r,audio,midi));
          next=saveAssociation(next,audio,midi,source?{...p,source:'transcription',taskId:source.taskId}:p);
        }
        this.links=next;
        if(this.persist())return true;
        this.links=previous;
      }catch(e){notify(e);}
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
        for(const k of ['playlists','favorites','privateLists','stats','queueIds','links','origins'])if(audio[k])this[k]=audio[k];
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
      if(this.locked||!name?.trim())return;
      const id='audio:list:'+crypto.randomUUID();
      this.playlists.push({id,name:name.trim().slice(0,120),songIds:ids.slice()});
      this.persist();return id;
    },
    async create(ids=[]){
      const name=await useAppStore().promptDialog({title:t('新建歌单')});
      const id=this.newList(name,ids);if(id)this.selectList(id);
    },
    async editList(list,remove){
      if(!list || this.locked)return;
      const app=useAppStore();
      if(remove){
        if(!await app.confirmDialog({title:t('删除歌单'),msg:t('仅移除歌单，保留音频和原文件')}))return;
        this.playlists=this.playlists.filter(p=>p.id!==list.id);
        if(this.prefs.list===list.id)this.selectList('all');
      }else{
        const name=await app.promptDialog({title:t('重命名'),value:list.name});
        if(!name?.trim())return;
        list.name=name.trim().slice(0,120);
      }
      this.persist();
    },
    insert(ids,target){
      if(this.locked || !target)return;
      const list=target==='queue'?this.queueIds:this.playlists.find(p=>p.id===target)?.songIds;
      if(!list)return;
      const existing=new Set(list);
      for(const id of ids)if(!existing.has(id)&&this.byId.has(id)){list.push(id);existing.add(id);}
      this.persist();
    },
    toggle(id){
      if(this.locked)return;
      this.favorites=this.favs.has(id)?this.favorites.filter(x=>x!==id):[...this.favorites,id];
      this.persist();
    },
    track(id){
      this.stats[id]={c:(this.stats[id]?.c||0)+1,last:Date.now()};this.persist();
    },
    removeFrom(id,idx){
      const p=this.prefs.list==='queue'?this.queueIds:this.active?.songIds;
      if(!p || this.locked)return;
      const i=p[idx]===id?idx:p.indexOf(id);if(i>=0)p.splice(i,1);
      this.persist();
    },
    async hide(row){
      const app=useAppStore();
      if(row.legacy||this.locked||!await app.confirmDialog({title:t('从音频曲库移除'),msg:t('仅移除本机索引，保留原文件')}))return;
      const res=await api().hide(row.id);
      if(res?.error)return notify(res);
      if(app.currentId===row.id){app.stopPlay();app.releaseAudio();app.currentId=null;app.totalSec=0;}
      app.songs=app.songs.filter(s=>s.id!==row.id);
      useTabsStore().forget(row.id);
      this.favorites=this.favorites.filter(id=>id!==row.id);
      this.queueIds=this.queueIds.filter(id=>id!==row.id);
      for(const p of this.playlists)p.songIds=p.songIds.filter(id=>id!==row.id);
      delete this.stats[row.id];
      this.detailId='';this.persist();
    },
    replace(row){
      if(!row?.id)return;
      const app=useAppStore(),item=app.songs.find(s=>s.id===row.id);
      if(item)Object.assign(item,toItem(row));
      delete this.missing[row.id];
    },
    async locate(id) {
      const result=await api().locate(id);
      if(result.error)return notify(result);
      if(result.cancelled)return;
      this.replace(result);
    },
    async saveList(format,rows=this.visible){
      const r=await api().export(rows.filter(row=>!row.legacy).map(row=>row.id),format);
      if(r.error)notify(r);
      else if(r.count)useAppStore().toast(t('已导出')+' '+r.count,'ok');
    },
    async ingest(kind='files',files){
      if(this.loading||this.locked||!this.ready)return;
      const app=useAppStore();
      if(!api()){app.toast(t('请使用桌面版'),'warn');return;}
      this.loading=true;this.progress={visited:0};this.importErrors=[];this.lastReport=null;
      const ids=new Set(),target=this.active?.id;
      const items=new Map(app.songs.map(s=>[s.id,s]));
      const off=api().onBatch(batch=>{
        this.progress={visited:batch.visited,count:batch.count,failures:batch.failures};
        const added=[];
        for(const row of batch.rows){
          const item=toItem(row);
          if(items.has(row.id))Object.assign(items.get(row.id),item);
          else {items.set(row.id,item);added.push(item);}
          ids.add(row.id);delete this.missing[row.id];
        }
        if(added.length)app.songs.push(...added);
      });
      try{
        const res=kind==='drop'?await api().drop(files,this.prefs.copy):await api().import(kind,this.prefs.copy);
        if(res.error){notify(res);return;}
        if(target && ids.size)this.insert([...ids],target);
        for(const p of res.lists||[])this.newList(p.name,p.songIds);
        if(!res.count&&!res.duplicates&&!res.failures&&res.cancelled)return;
        this.lastReport=res;
        this.importErrors=res.errors||[];
        if(ids.size){
          if(!target)this.selectList('all');
          this.prefs.query='';this.prefs.group='';this.prefs.view='songs';this.prefs.tab='library';this.savePrefs();
        }
        app.toast([res.cancelled?t('已取消'):'',t('已导入')+' '+res.count,t('重复')+' '+res.duplicates,t('失败')+' '+res.failures].filter(Boolean).join(' · '),
          res.failures?'warn':'ok',{detail:this.importErrors.map(x=>x.name+' · '+x.error).join('\n')});
      }catch(e){notify(e);}
      finally{off();this.loading=false;this.progress=null;}
    },
    cancel(){return api()?.cancel('import');},
    transport(songs){
      const entries=songs.filter(s=>s.kind==='audio');
      if(!this.queueIds.length)return entries;
      const byId=new Map(entries.map(s=>[s.id,s]));
      return strings(this.queueIds,byId);
    },
    async play(id,rows=this.visible){
      if(!this.byId.has(id))return;
      const app=useAppStore();
      const ids=rows.map(x=>x.id);
      this.target=id;
      try{
        if(app.currentId===id && !this.missing[id]){
          if(!app.playing)await app.togglePlay();
        }else await app.playSongById(id);
        if(app.currentId!==id||this.target!==id)return;
        if(ids.includes(id))this.queueIds=ids;
        else if(!this.queueIds.includes(id))this.queueIds=[id];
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
      try{
        for(const fallback of [false,true]){
          const r=await api().open(id,fallback);
          if("error" in r)throw Error(r.error);
          if(req!==prepareSerial){this.release(r.url);return;}
          try{
            await testMedia(r.url);
            if(req!==prepareSerial){this.release(r.url);return;}
            delete this.missing[id];
            return r;
          }catch(e){
            this.release(r.url);
            if(r.decoded || req!==prepareSerial)throw e;
          }
        }
      }catch(e){
        if(req===prepareSerial && e.message!=='AUDIO_CANCELLED'){
          this.missing[id]=e.message;notify(e);
        }
      }finally{if(req===prepareSerial)this.decoding=false;}
    },
    release(url){if(url?.startsWith('fufu-media:'))void api()?.close(url).catch(()=>{});},
    cancelPrepare(){
      if(!this.decoding)return;
      prepareSerial++;this.decoding=false;void api()?.cancel('play');
    },
  },
});
let prepareSerial=0;
function testMedia(url){
  return new Promise((resolve,reject)=>{
    const audio=new Audio();audio.crossOrigin='anonymous';audio.preload='auto';
    const done=ok=>{
      clearTimeout(timeout);audio.oncanplay=audio.onerror=null;
      audio.removeAttribute('src');audio.load();
      if(ok)resolve();else reject(Error('AUDIO_DECODE'));
    };
    const timeout=setTimeout(()=>done(false),12000);
    audio.oncanplay=()=>done(true);audio.onerror=()=>done(false);audio.src=url;
  });
}
