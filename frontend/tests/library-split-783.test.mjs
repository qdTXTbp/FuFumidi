import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import * as split from '../src/core/media-library/split.js';
const {AUDIO_STATE, SPLIT_SNAPSHOT, snapshotOf,installSplit,rollbackSplit} = split;

const original = {
  playlists:[
    {id:'default',name:'曲库',songIds:['a','b','d','a','offline','c']},
    {id:'local',name:'private list',songIds:['b','c']},
    {id:'midi',name:'existing',songIds:['a','d']},
  ],favorites:['b','d','c'],activePlaylistId:'local'
};
// A real, silent type-0 MIDI. A header prefix alone must never pass the sync gate.
const emptyTrack=[77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,0,0,0,4,0,255,47,0];
const rows = [
  {id:'a', name:'same.mid', kind:'midi', bytes:emptyTrack.slice()},
  {id:'b', name:'same.mid', kind:'audio', bytes:[11,22]},
  {id:'c', name:'record.flac'},
  {id:'d', name:'unlabelled',bytes:emptyTrack.slice()},
  {id:'audio:file',name:'private-file',bytes:[11,22]},
];
const snap=()=>snapshotOf(original,{a:{c:41},b:{c:18,last:280}},rows);
function fake(quota=null){
  const saved=new Map(), api={getItem:k=>saved.get(k)??null,setItem(k,v){if(quota===k)throw Error('quota');saved.set(k,v)},removeItem:k=>saved.delete(k)};
  return {saved,api};
}
test('mixed playlists preserve ids, ordering, missing entries, duplicates, originals and metadata',()=>{
  const {api}=fake(), before=snap();
  const {audio,midi}=installSplit(api,before,'default');
  assert.deepEqual(midi.playlists,[{...original.playlists[0],songIds:['a','d','a','offline']},original.playlists[2]]);
  assert.deepEqual(midi.favorites,['d']);
  assert.deepEqual(audio.playlists.map(p=>p.songIds),[['b','c'],['b','c']]);
  assert.deepEqual(audio.favorites,['b','c']);
  assert.deepEqual(audio.stats,{b:{c:18,last:280}});
  assert.equal(audio.activePlaylistId,'audio:legacy:local');
  assert.deepEqual(JSON.parse(api.getItem(SPLIT_SNAPSHOT)),before);
  assert.deepEqual(installSplit(api,before,'default'),{audio});
  assert.deepEqual(rollbackSplit(api,'default'),before);
  assert.equal(api.getItem(AUDIO_STATE),null);
  assert.deepEqual(JSON.parse(api.getItem('fufumidi_playlists_v1')),original.playlists);
});
test('pure MIDI is never rewritten, restart from partial split is idempotent, subsequent edits block destructive rollback',()=>{
  const {api,saved}=fake();
  installSplit(api,snapshotOf(original,{},[rows[0]]),'default');assert.equal(saved.size,0);
  api.setItem(SPLIT_SNAPSHOT,JSON.stringify(snap()));
  api.setItem('fufumidi_playlists_v1','[]');
  const r=installSplit(api,{},'default');
  assert.equal(r.audio.playlists[0].songIds.length,2);
  api.setItem('fufumidi_favs','["d","a"]');
  assert.equal(rollbackSplit(api,'default'),false);
  assert.equal(api.getItem('fufumidi_favs'),'["d","a"]');
});
test('quota failure at every write restores the previous values without an audio completion marker',()=>{
  for(const k of [SPLIT_SNAPSHOT,'fufumidi_playlists_v1','fufumidi_favs','fufumidi_active_playlist',AUDIO_STATE]){
    const {saved,api}=fake(k);saved.set('fufumidi_favs','["saved"]');
    assert.throws(()=>installSplit(api,snap(),'default'),/quota/);
    assert.deepEqual([...saved],[['fufumidi_favs','["saved"]']]);
  }
});
test('10,000 mixed entries are projected once and can be rejoined in original order',()=>{
  const entries=Array.from({length:10000},(_,i)=>({id:'t'+i,kind:i%2?'audio':'midi'}));
  const data=snapshotOf({...original,playlists:[{id:'default',name:'mix',songIds:entries.map(x=>x.id)}]}, {}, entries);
  const {api}=fake(), result=installSplit(api,data,'mix');
  for(const view of [result.audio,result.midi]) assert.equal(view.playlists[0].songIds.length,5000);
  assert.deepEqual(rollbackSplit(api,'mix'),data);
});

// Exercise the real sync orchestrator against a private, in-memory transport.
// Include audio with a MIDI filename and stale tombstones in both directions.
const source=stripTypeScriptTypes(readFileSync(new URL('../src/core/cloudSync.ts',import.meta.url),'utf8')
  .replace(/^import .*;$/gm,'').replace(/^export /gm,''));
for(const mode of ['pull','merge','push'])test('cloud '+mode+' shields audio, private lists and tombstones even with name collisions',async()=>{
  const {api}=fake();installSplit(api,snap(),'default');
  const requests=[],deletes=[],lists=[],db=new Map(rows.map(r=>[r.id,r]));
  const kv={cloud_known_songs:['audio:deleted.mid','record.flac'],cloud_known_playlists:['audio:old','local']};
  const bridge={dbSongsList:async()=>[...db.values()],dbKvGet:async k=>kv[k],dbKvSet:async(k,v)=>{kv[k]=v},
    dbSongsDelete:async id=>{deletes.push(id);db.delete(id)},dbPlaylistsPut:async p=>lists.push(p),
    dbPlaylistsDelete:async id=>deletes.push(id)};
  const response={songs:[{id:'same.mid',deleted:true},{id:'audio:private.mid',hasData:true}],
    playlists:[{id:'audio:private',name:'untrusted'},{id:'local',name:'collision'},{id:'default',name:'ok',songIds:['record.flac','audio:private.mid']}]};
  const fetch=async(url,init)=>{requests.push(JSON.parse(init.body));return new Response(JSON.stringify({ok:true,...(url.endsWith('/sync')?response:{saved:1})}))};
  const ctx={...split,localStorage:api,window:{fuBridge:bridge},fetch,Response,btoa,atob,t:k=>k,AbortController,setTimeout,clearTimeout};
  const sync=vm.runInNewContext(source+'\nsyncInner',ctx);
  const before=api.getItem(AUDIO_STATE);
  const out=await sync({token:'fixture'},mode);
  assert.ok(out.ok);
  assert.equal(api.getItem(AUDIO_STATE),before);
  assert.deepEqual([...db.keys()].filter(x=>['b','c','audio:file'].includes(x)),['b','c','audio:file']);
  assert.ok(!deletes.some(x=>['audio:file','b','c','local'].includes(x)));
  assert.equal(lists.length,1);assert.equal(lists[0].songIds.length,0);
  assert.doesNotMatch(JSON.stringify(requests),/record.flac|private|audio:|C x Y|CyI=/);
  assert.deepEqual(requests[0].songs.map(s=>s.meta.localId),['a','d']);
});

test('detached audio references survive a first split even when every source volume is offline',()=>{
  const prior={
    activePlaylistId:'travel',
    playlists:[{id:'default',name:'mixed',songIds:['a','audio:usb','offline','a','audio:usb']},
      {id:'travel',name:'portable',songIds:['audio:usb']}],
    favorites:['audio:missing','a','audio:usb'],
  };
  const stats={'audio:usb':{c:2},'audio:stats-only':{c:8},a:{c:3}};
  const snapshot=snapshotOf(prior,stats,[rows[0]]);
  assert.deepEqual(snapshot.ids,['audio:usb','audio:missing','audio:stats-only']);
  for(const input of [snapshot,{...snapshot,ids:[]}]){
    const {api}=fake(),{audio,midi}=installSplit(api,input,'default');
    assert.deepEqual(midi.playlists[0].songIds,['a','offline','a']);
    assert.deepEqual(midi.favorites,['a']);
    assert.deepEqual(audio.playlists.map(p=>p.songIds),[['audio:usb','audio:usb'],['audio:usb']]);
    assert.deepEqual(audio.favorites,['audio:missing','audio:usb']);
    assert.deepEqual(audio.stats,{'audio:usb':{c:2},'audio:stats-only':{c:8}});
    assert.equal(audio.activePlaylistId,'audio:legacy:travel');
    assert.deepEqual(rollbackSplit(api,'default'),input);
    assert.deepEqual(JSON.parse(api.getItem('fufumidi_playlists_v1')),prior.playlists);
    assert.deepEqual(JSON.parse(api.getItem('fufumidi_favs')),prior.favorites);
    assert.equal(api.getItem('fufumidi_active_playlist'),prior.activePlaylistId);
  }
});
