import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compileFunction} from 'node:vm';
import {createPinia,defineStore} from 'pinia';
import {markRaw,reactive} from 'vue';
import * as split from '../src/core/media-library/split.js';
import * as decodeErrors from '../src/core/media-library/decode-errors.js';
import * as order from '../src/core/media-library/order.js';
import * as queue from '../src/core/media-library/queue.js';
import * as smart from '../src/core/media-library/smart.js';

// Run the actual Pinia store with a deliberately slow, in-memory local index.
const code=readFileSync(new URL('../src/stores/listening.js',import.meta.url),'utf8')
  .replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const first={id:'audio:a',title:'A',tags:'校准、试验；试验',path:'old.flac',fp:'first',added:1};
const second={id:'audio:b',title:'B',tags:'校准',path:'other.flac',fp:'second',added:2};

function fixture(t,extras={}){
  const storage=new Map(),ready=Promise.withResolvers(),requested=Promise.withResolvers();
  const localStorage={
    getItem:key=>storage.get(key)??null,removeItem:key=>storage.delete(key),
    setItem(key,value){if(this.full)throw Error('quota');storage.set(key,value);},
  };
  const app=reactive({songs:[{id:'midi',kind:'midi',name:'M'}],currentId:'midi',playing:true,playMode:'order',
    toast(){},promptDialog:async()=> 'Renamed',confirmDialog:async()=>true});
  const playlists={playlists:[{id:'default',songIds:['midi']}],favorites:[],activePlaylistId:'default'};
  const localAudio={
    page(){requested.resolve();return ready.promise;},
    open:async()=>({error:'AUDIO_RELOCATE'}),
    locate:async()=>({cancelled:true}),
  };
  const env={...split,...order,...queue,...smart,...decodeErrors,markRaw,defineStore,localStorage,t:key=>key,
    useAppStore:()=>app,usePlaylistStore:()=>playlists,crypto:{randomUUID:()=> 'local-only'},
    window:{fuBridge:{localAudio,dbKvSet:async()=>true,dbKvGet:async()=>null}},...extras};
  const useListening=compileFunction(code+'\nreturn useListening;',Object.keys(env))(...Object.values(env));
  const store=useListening(createPinia());
  t.after(()=>store.$dispose());
  const boot=store.boot(app);
  const finish=async()=>{
    ready.resolve({rows:[{...first},{...second}],more:false});
    await boot;
  };
  return {app,store,localStorage,storage,localAudio,requested:requested.promise,finish};
}

test('first open waits for the index, and browsing tag groups, searches and lists never starts playback',async t=>{
  const {app,store,requested,finish}=fixture(t);
  await requested;
  store.browse('audio');
  assert.equal(store.ready,false);
  assert.equal(store.newList('early'),undefined);
  await finish();
  assert.equal(store.ready,true);
  store.setView('tags');
  assert.equal(store.groups.find(g=>g.id==='校准').count,2);
  assert.equal(store.groups.find(g=>g.id==='试验').count,1);
  store.prefs.group='试验';
  store.prefs.query='Ａ';
  assert.deepEqual(store.visible.map(row=>row.id),[first.id]);
  store.prefs.query='B';
  assert.equal(store.visible.length,0);
  store.selectList('all');
  assert.equal(store.prefs.query,'');
  assert.equal(store.prefs.group,'');
  assert.equal(store.visible.length,2);
  store.browse('midi');
  assert.equal(app.currentId,'midi');
  assert.equal(app.playing,true);
  assert.equal(store.queueIds.length,0);
});

test('a failed local write rolls back playlist creation, rename and deletion, preserving the active list',async t=>{
  const {store,finish,storage,localStorage}=fixture(t);
  await finish();
  localStorage.full=true;
  assert.equal(store.newList('rejected'),undefined);
  assert.equal(store.playlists.length,1);
  localStorage.full=false;
  const id=store.newList('Local',[first.id,'midi',first.id]);
  store.selectList(id);
  assert.deepEqual(store.active.songIds,[first.id,first.id]);
  const saved=storage.get(split.AUDIO_STATE);
  localStorage.full=true;
  await store.editList(store.active,false);
  await store.editList(store.active,true);
  assert.equal(store.active.name,'Local');
  assert.equal(storage.get(split.AUDIO_STATE),saved);
  localStorage.full=false;
  await store.editList(store.active,true);
  assert.equal(store.issue,'');
  assert.equal(store.prefs.list,'all');
  assert.equal(JSON.parse(storage.get(split.AUDIO_STATE)).activePlaylistId,'all');
});

test('offline playback and metadata edits leave the current song intact and retain relocation until success',async t=>{
  const {app,store,finish,localAudio}=fixture(t);
  await finish();
  app.playSongById=async id=>{await store.prepare(id);};
  store.queueIds=[second.id];store.prefs.selected=second.id;
  await store.play(first.id);
  assert.equal(store.missing[first.id],'AUDIO_RELOCATE');
  assert.equal(app.currentId,'midi');
  assert.equal(app.playing,true);
  assert.deepEqual(store.queueIds,[second.id]);
  assert.equal(store.prefs.selected,second.id);
  store.replace({...first,title:'Edited',coverVersion:7});
  assert.equal(store.byId.get(first.id).title,'Edited');
  await store.locate(first.id);
  assert.equal(store.missing[first.id],'AUDIO_RELOCATE');
  localAudio.locate=async()=>({...store.byId.get(first.id),path:'restored.flac'});
  await store.locate(first.id);
  assert.equal(store.missing[first.id],undefined);
  assert.equal(store.byId.get(first.id).path,'restored.flac');
  assert.equal(app.currentId,'midi');
});

test('unsupported lengths and low cache space give recovery steps without marking a source as lost',async t=>{
  const {store,app,finish,localAudio}=fixture(t);
  await finish();
  const warnings=[];
  app.toast=text=>warnings.push(text);
  for(const error of ['AUDIO_LONG','AUDIO_CACHE','AUDIO_SPACE','ENOSPC']){
    localAudio.open=async()=>({error});
    await store.prepare(first.id);
    assert.equal(store.missing[first.id],undefined);
    assert.equal(store.decoding,false);
    assert.equal(app.currentId,'midi');assert.equal(app.playing,true);
    assert.match(warnings.at(-1),error==='AUDIO_LONG'?/FLAC.*分段/:/清理缓存.*磁盘/);
  }
});

test('a verified alternate refreshes path fields without rolling back a label edit or explicit relocation',async t=>{
  const {app,store,finish,localAudio}=fixture(t,{Audio:class {
    set src(value){queueMicrotask(()=>this.oncanplay?.());}
    removeAttribute(){}load(){}
  }});
  await finish();
  const before=store.byId.get(first.id);
  const source={path:'other/new.flac',folder:'other',displayName:'new.flac',size:123,mtimeMs:1234};
  localAudio.open=async()=>{
    store.replace({...before,title:'Newest'});
    return {url:'fufu-media://library/'+ 'd'.repeat(48),source,decoded:false};
  };
  store.missing[first.id]='AUDIO_RELOCATE';
  await store.prepare(first.id);
  const current=store.byId.get(first.id);
  assert.equal(current.title,'Newest');assert.equal(current.folder,'other');
  assert.equal(app.songs.find(item=>item.id===first.id).meta.path,source.path);
  assert.equal(store.missing[first.id],undefined);
  store.replace({...current,path:'manual.flac'});
  store.verifiedSource(current,{...source,path:'late.flac'});
  assert.equal(store.byId.get(first.id).path,'manual.flac');
});

test('hiding the active recording clears only its transient state and restores the MIDI transport mode',async t=>{
  const forgotten=[];
  const {app,store,storage,finish,localAudio}=fixture(t,{useTabsStore:()=>({forget:id=>forgotten.push(id)})});
  await finish();
  const id=first.id;
  app.isAudio=true;app.currentId=id;app.playMode='repeatOne';store.midiMode='shuffle';
  app.stopPlay=()=>{app.playing=false;};app.releaseAudio=()=>{};
  store.prefs.selected=id;store.alignmentId=id;store.pendingMidi={audioId:id,midiId:'midi'};
  store.detailId=second.id;store.missing[id]='AUDIO_RELOCATE';
  store.queueIds=[id,second.id,id];store.queueCursor={id,slot:'2:'+id};
  storage.set('fufumidi_active',id);
  localAudio.hide=async()=>true;
  await store.hide(store.byId.get(id));
  assert.equal(app.currentId,null);assert.equal(app.playing,false);
  assert.equal(app.playMode,'shuffle');assert.deepEqual(forgotten,[id]);
  assert.equal(storage.has('fufumidi_active'),false);
  assert.deepEqual(store.queueIds,[second.id]);assert.equal(store.queueCursor,null);
  assert.equal(store.prefs.selected,'');assert.equal(store.alignmentId,'');
  assert.equal(store.pendingMidi,null);assert.equal(store.missing[id],undefined);
  assert.equal(store.detailId,second.id);
});

test('cancellation after the media ticket opens revokes its active range without waiting for canplay',async t=>{
  const started=Promise.withResolvers(),closed=[];
  const {store,app,finish,localAudio}=fixture(t,{Audio:class {
    set src(value){started.resolve(value);}
    removeAttribute(attr){closed.push(attr);}
    load(){closed.push('load');}
  }});
  await finish();
  const url='fufu-media://library/'+ 'a'.repeat(48);
  localAudio.open=async()=>({url,decoded:true,duration:10800});
  localAudio.cancel=async slot=>closed.push(slot);
  localAudio.close=async ticket=>closed.push(ticket);
  const pending=store.prepare(first.id);
  assert.equal(await started.promise,url);
  store.cancelPrepare();
  assert.equal(await pending,undefined);
  assert.deepEqual(closed,['src','load','play',url]);
  assert.equal(store.decoding,false);assert.equal(store.missing[first.id],undefined);
  assert.equal(app.currentId,'midi');assert.equal(app.playing,true);
});
