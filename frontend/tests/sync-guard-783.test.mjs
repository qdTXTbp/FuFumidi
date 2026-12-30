import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import * as split from '../src/core/media-library/split.js';

const {midiSyncKey, midiSyncBytes, AUDIO_STATE, SPLIT_SNAPSHOT} = split;
const ascii = s => Array.from(Buffer.from(s));
const eot = [0,255,47,0];
const channel = [0,192,0, 0,176,7,111, 0,11,64, 128,0,240,2,126,247, ...eot];
const be32 = n => [n>>>24,n>>>16&255,n>>>8&255,n&255];
const le32 = n => be32(n).reverse();
const smf = (tracks=[eot],format=0,division=[1,224]) => [
  ...ascii('MThd'), ...be32(6), 0,format, 0,tracks.length, ...division,
  ...tracks.flatMap(bytes => [...ascii('MTrk'),...be32(bytes.length),...bytes]),
];
const riff = (name,data) => [...ascii('RIFF'),...le32(data.length+4),...ascii(name),...data];
const chunk = data => [...ascii('data'),...le32(data.length),...data,...(data.length%2?[0]:[])];
const rmid = riff('RMID',chunk(smf([channel])));
const wav = riff('WAVE',chunk([255,0,0,0]));
const b64 = data => Buffer.from(data).toString('base64');
const valid = {id:'good',name:'测试.mid',kind:'midi',time:2,bytes:smf()};
const playlist = {id:'default',name:'My list',songIds:['good']};
const cloud = {songs:[],playlists:[],cloudMeta:[]};

test('valid SMF 0/1/2, older multi-track format 0, SMPTE, running status, SysEx, RMID and typed offsets',()=>{
  for (const bytes of [smf(),smf([channel,eot]),smf([eot,channel],1),
      smf([channel,channel],2,[0xe7,40]),rmid]) {
    assert.ok(midiSyncBytes(Uint8Array.from([15,...bytes,9]).subarray(1,-1)));
    for (let i=0;i<bytes.length;i++) assert.equal(midiSyncBytes(Uint8Array.from(bytes.slice(0,i))),false);
  }
  for (const name of ['a.MID','音符.kar','song.midi','a.rmi','a.smf']) assert.ok(midiSyncKey(name));
  for (const name of ['../a.mid','C:\\a.mid','audio:s.mid','file.wav','x.mid\0']) assert.ok(!midiSyncKey(name));
});
test('fake headers, malformed events, non-MIDI RIFF, unaccounted suffixes and audio signatures are rejected',()=>{
  for (const bytes of [[77,84,104,100,1],wav,ascii('fLaC'),ascii('OggS'),ascii('ID3'),
      [...smf(),...wav],smf([wav]),smf([[0,0,0,...eot]]),smf([[0,255,1,127,...eot]]),
      smf([[0,176,7,0]]),smf([[...eot,...wav]]),riff('RMID',chunk(wav)),
      riff('RMID',[...chunk(smf()),...chunk(wav)])]) assert.ok(!midiSyncBytes(Uint8Array.from(bytes)));
});

// Run the real orchestrator without a network, desktop profile or filesystem.
// The IDB adapter models a cursor plus atomic commit/abort of a write set.
const source = stripTypeScriptTypes(readFileSync(new URL('../src/core/cloudSync.ts',import.meta.url),'utf8')
  .replace(/^import .*;$/gm,'').replace(/^export /gm,''));
const asMap = rows => new Map(structuredClone(rows).map(row=>[row.id,row]));
function fixture({rows=[valid], idb=rows, lists=[playlist], remote=cloud, get, fail='', audio, known=[], snapshot, network}={}) {
  const sql=asMap(rows), indexed=asMap(idb), playlists=asMap(lists);
  const kv={cloud_known_songs:known,cloud_account:{token:'fixture'}};
  const values={fufumidi_playlists_v1:JSON.stringify(lists), [AUDIO_STATE]:JSON.stringify(audio),
    [SPLIT_SNAPSHOT]:JSON.stringify(snapshot)};
  const requests=[], writes=[], mirrors=[];
  const copy=v=>structuredClone(v);
  const bridge={
    dbSongsList:async()=>copy([...sql.values()]),dbSongGet:async id=>copy(sql.get(id)),
    dbPlaylistsList:async()=>copy([...playlists.values()]),
    dbKvGet:async k=>{
      if(fail==='audio-backup' && k===AUDIO_STATE)throw Error('unavailable simulated backup');
      return copy(kv[k]);
    }, dbKvSet:async(k,v)=>{kv[k]=copy(v);return true;},
    dbSongsDelete:async id=>{writes.push(id);sql.delete(id);return true;},
    dbSongsPut:async r=>{writes.push(r.id);sql.set(r.id,copy(r));return true;},
    dbPlaylistsDelete:async id=>{writes.push(id);playlists.delete(id);return true;},
    dbPlaylistsPut:async p=>{if(fail==='playlist')return false;writes.push(p.id);playlists.set(p.id,copy(p));return true;},
    dbCloudSongPut:async(name,b)=>mirrors.push([name,copy(b)]),
  };
  function transaction(_,mode) {
    let aborted=false;
    const tx={abort(){aborted=true;}}, ops=[];
    if(mode==='readwrite' && fail==='late-owner')values[AUDIO_STATE]=JSON.stringify({...oldState,queueIds:[valid.id]});
    if (mode==='readwrite' && fail==='late-audio') indexed.get(valid.id).kind='audio';
    tx.objectStore=()=>({
      get(id){const req={result:copy(indexed.get(id))};queueMicrotask(()=>req.onsuccess());return req;},
      put:r=>ops.push(()=>indexed.set(r.id,copy(r))),delete:id=>ops.push(()=>indexed.delete(id)),
      openCursor(){
        const items=[...indexed.values()], request={};
        function next(){
          const value=copy(items.shift());
          request.result=value?{value,continue:()=>queueMicrotask(next)}:null;
          request.onsuccess();
        }
        queueMicrotask(next);return request;
      },
    });
    if(mode==='readwrite')queueMicrotask(()=>queueMicrotask(()=>{
      if(fail==='idb' || aborted)return tx.onabort();
      ops.forEach(f=>f());tx.oncomplete();
    }));
    return tx;
  }
  const indexedDB={open(){const req={result:{transaction,close(){}}};queueMicrotask(()=>req.onsuccess());return req;}};
  async function fetch(url,init){
    const path=new URL(url).pathname, body=JSON.parse(init.body);
    requests.push({path,body});
    const response=network?.({url,path,body,values,kv,sql,indexed,requests});
    if(response)return response;
    let out;
    if(path==='/sync')out=remote;
    else if(path==='/songs/put')out={saved:body.songs.length};
    else if(path==='/songs/get')out={songs:get(body.ids,{indexed,sql})};
    else throw Error('unexpected endpoint');
    return new Response(JSON.stringify({ok:true,...out}));
  }
  const {cloudSync:sync,cloudLogin:login}=vm.runInNewContext(source+'\n({cloudSync,cloudLogin})',{...split,window:{fuBridge:bridge},indexedDB,ArrayBuffer,
    localStorage:{getItem:k=>values[k]??null},fetch,Response,AbortController,btoa,atob,setTimeout,clearTimeout,t:k=>k});
  return {sync,login,requests,writes,mirrors,sql,indexed,playlists,kv,values};
}

for (const mode of ['merge','pull','push']) test(mode+' withholds suspicious names and bytes, aliases, private lists, links and tombstones',async()=>{
  const blocked=[
    {id:'q1',name:'secret-one.mid',kind:'midi',bytes:wav},
    {id:'q2',name:'secret-two',bytes:[77,84,104,100,2]},
    {id:'q3',name:'secret-three.mid',path:'P:/secret.flac',bytes:smf()},
    {id:'q4',name:'secret-four.mid',bytes:smf()},
    {id:'q5',name:'secret-five.mid',bytes:smf()},
    {id:'q6',name:'secret-six.mid',bytes:smf()},
    {id:'q7',name:'secret-seven.mid'},
  ];
  const rows=[valid,...blocked], idb=structuredClone(rows);
  idb[4].kind='audio'; rows[5].bytes=wav;idb[5].name='secret-alias.mid';
  const audio={links:[{audioId:'q6',midiId:'good',anchors:[{label:'secret-anchor'}]}],origins:{good:['Q:/secret.mid']}};
  const privateList={id:'held',name:'secret-list',songIds:['good','q1','q2']};
  const known=blocked.map(r=>r.name.endsWith('.mid')?r.name:r.name+'.mid');
  const f=fixture({rows,idb,audio,known:[...known,'secret-alias.mid'],lists:[playlist,privateList],
    remote:{...cloud,songs:[{id:valid.name,hasData:true,updatedAt:2}]}});
  const before=f.values[AUDIO_STATE];
  const out=await f.sync(mode);
  assert.ok(out.ok,out.error);
  assert.equal(f.values[AUDIO_STATE],before);
  assert.equal(f.sql.size,rows.length);assert.equal(f.indexed.size,idb.length);
  assert.deepEqual(f.playlists.get('held'),privateList);
  assert.doesNotMatch(JSON.stringify(f.requests),/secret|audio:|held|"q[1-7]"|UklG/);
  assert.deepEqual(f.requests.findLast(r=>r.path==='/sync').body.songs.map(s=>s.id),[valid.name]);
  assert.ok(!f.writes.length);
});

test('valid extensionless legacy MIDI can use the other mirror. Audio conflicts and paths never supply fallback bytes',async()=>{
  const rows=[{...valid,name:'测试',bytes:rmid},{id:'old-audio',name:'hidden.mid',bytes:smf()}];
  const f=fixture({rows,idb:[{...valid,name:'测试',bytes:undefined}],snapshot:{ids:['old-audio']}});
  assert.equal((await f.sync()).uploadedSongs,1);
  assert.doesNotMatch(JSON.stringify(f.requests),/hidden|old-audio/);
  assert.equal(f.requests.find(r=>r.path==='/songs/put').body.songs[0].data,b64(rmid));
});
test('an original ArrayBuffer and a bounded view are uploaded without unrelated bytes',async()=>{
  const idb=[{...valid,bytes:Uint8Array.from(smf()).buffer},
    {id:'view',name:'view.mid',bytes:Uint8Array.from([...wav,...smf(),...wav]).subarray(wav.length,-wav.length)}];
  const f=fixture({rows:[],idb});
  assert.equal((await f.sync()).uploadedSongs,2);
  assert.deepEqual(f.requests.find(r=>r.path==='/songs/put').body.songs.map(r=>r.data),[b64(smf()),b64(smf())]);
});
test('push cannot implicitly delete a good cloud version of a quarantined record',async()=>{
  const f=fixture({rows:[{...valid,bytes:wav}],remote:{...cloud,songs:[{id:valid.name,hasData:true}]}});
  assert.equal((await f.sync('push')).ok,false);
  assert.deepEqual(f.requests.map(r=>r.body.mode),['pull']);
  assert.deepEqual(f.requests[0].body.songs,[]);assert.deepEqual(f.requests[0].body.playlists,[]);
  assert.ok(!f.writes.length);
});
test('an audio tombstone never deletes the genuine same-title MIDI on pull',async()=>{
  const f=fixture({remote:{songs:[{id:valid.name,deleted:true,meta:{localId:'audio:legacy'}}],
    playlists:[{...playlist,songIds:[]}]}});
  assert.ok((await f.sync('pull')).ok);
  assert.ok(!f.writes.length);
  assert.deepEqual(f.indexed.get(valid.id),valid);
  assert.deepEqual(f.playlists.get(playlist.id),playlist);
});
test('never include a former audio name or absolute path in an otherwise valid MIDI fingerprint',async()=>{
  for (const fp of ['secret.flac|32|123f','D:/secret/path.mid|33|456e']){
    const f=fixture({rows:[{...valid,fp}]});
    assert.equal((await f.sync()).uploadedSongs,1);
    assert.doesNotMatch(JSON.stringify(f.requests),/secret/);
  }
  assert.equal(split.syncFingerprint('测试.mid|26|12fa'),'测试.mid|26|12fa');
});
test('bad second download batch fails before any write, delete, mirror or checkpoint',async()=>{
  const songs=Array.from({length:7},(_,i)=>({id:i+'.mid',hasData:true,updatedAt:3}));
  for (const bad of [b64(wav),b64([77,84,104,100,1]),'!bad',null]){
    const f=fixture({remote:{songs:[...songs,{id:valid.name,deleted:true}],playlists:[playlist]},
      get:ids=>ids.map(id=>({id,data:id==='6.mid'?bad:b64(smf())}))});
    assert.equal((await f.sync('pull')).ok,false);
    assert.equal(f.requests.filter(r=>r.path==='/songs/get').length,2);
    assert.ok(!f.writes.length&&!f.mirrors.length);
    assert.deepEqual(f.sql.get(valid.id),valid);assert.deepEqual(f.kv.cloud_known_songs,[]);
  }
});
const replacement={songs:[{id:valid.name,hasData:true,updatedAt:3},{id:'new.mid',hasData:true}],
  playlists:[{id:'default',name:'changed',songIds:[valid.name,'new.mid',valid.name]}]};
const payload=ids=>ids.map(id=>({id,data:b64(smf([channel]))}));
for (const fail of ['playlist','idb'])test('compensate the SQLite mirror on '+fail+' failure including stale deletes',async()=>{
  const old=[valid,{id:'old',name:'old.mid',bytes:smf(),path:'Q:/old.mid'}];
  const f=fixture({rows:old,fail,remote:replacement,get:payload});
  assert.equal((await f.sync('pull')).ok,false);
  assert.deepEqual(f.sql,asMap(old));assert.deepEqual(f.indexed,asMap(old));
  assert.deepEqual(f.playlists,asMap([playlist]));
  assert.ok(!f.mirrors.length);assert.deepEqual(f.kv.cloud_known_songs,[]);
});
test('a local id becoming audio during download cannot be overwritten',async()=>{
  const f=fixture({remote:replacement,get(ids,{sql}){sql.get(valid.id).kind='audio';return payload(ids);}});
  assert.equal((await f.sync('pull')).ok,false);
  assert.ok(!f.writes.length);assert.equal(f.sql.get(valid.id).kind,'audio');
});
test('a final IndexedDB audio conflict aborts the transaction and restores SQLite',async()=>{
  const f=fixture({fail:'late-audio',remote:replacement,get:payload});
  assert.equal((await f.sync('pull')).ok,false);
  assert.deepEqual(f.sql.get(valid.id),valid);assert.equal(f.indexed.get(valid.id).kind,'audio');
  assert.equal(f.mirrors.length,0);
});
test('valid pull applies both stores and ordered duplicate references, then writes mirrors',async()=>{
  const f=fixture({remote:replacement,get:payload});
  const result=await f.sync('pull');
  assert.ok(result.ok,result.error);assert.equal(result.downloadedSongs,2);
  assert.deepEqual(f.sql.get('good').bytes,smf([channel]));
  assert.deepEqual([...f.indexed.get('good').bytes],smf([channel]));
  const newId=[...f.sql.values()].find(r=>r.name==='new.mid').id;
  assert.deepEqual(f.playlists.get('default').songIds,['good',newId,'good']);
  assert.equal(f.mirrors.length,2);
});

test('10,000 local audio references and their manual ordering are absent from all three sync payloads',async()=>{
  const ids=Array.from({length:10000},(_,i)=>'audio:private-'+i);
  const stale={id:'legacy-without-prefix',name:'private-old.mid',kind:'midi',bytes:smf()};
  const source='D:/private/demo.wavpack';
  const audio={version:1,libraryOrder:[...ids.slice().reverse(),stale.id],queueIds:ids.slice(1,71),
    favorites:[ids[44]],stats:{[ids[43]]:{c:5}},playlists:[{id:'audio:list:1',name:'private',songIds:ids}],
    links:[{audioId:ids[13],midiId:valid.id,purposes:['rhythm'],offsetSec:0.213}],
    transcriptions:[{audioId:ids[18],midiId:valid.id,source,taskId:'private-job'}],
    origins:{[valid.id]:['D:/private/local.mid']}};
  const rows=[valid,stale,{id:'wavpack',path:source,name:'private-fake.mid',bytes:smf()}];
  for(const mode of ['merge','push','pull']){
    const f=fixture({audio,rows,remote:{...cloud,songs:[{id:valid.name,hasData:true,updatedAt:2}]}});
    const result=await f.sync(mode);
    assert.ok(result.ok,result.error);
    assert.equal(f.values[AUDIO_STATE],JSON.stringify(audio));
    assert.equal(f.sql.size,3);
    assert.deepEqual(f.indexed.get(stale.id),stale);
    assert.deepEqual(f.sql.get('wavpack'),rows[2]);
    assert.doesNotMatch(JSON.stringify(f.requests),/audio:|private|source|offsetSec|legacy-without-prefix|wavpack/);
    assert.deepEqual(f.requests.findLast(r=>r.path==='/sync').body.songs.map(s=>s.id),[valid.name]);
  }
});

// Old local IDs can pre-date the 'audio:' namespace. A stale valid MIDI
// blob in the old mirror is deliberately present to catch metadata leaks too.
const audioLegacy=[
  {id:'offline-source',name:'private-source.mid',bytes:smf()},
  {id:'held-current',name:'private-now.mid',bytes:smf()},
  {id:'held-next',name:'private-next.mid',bytes:smf()},
];
const oldState={
  version:1,playlists:[],favorites:[],privateLists:['old-private'],
  transcriptions:[{audioId:'offline-source',midiId:valid.id,taskId:'local-label'}],
  queueCursor:{id:'held-current',slot:'',next:'1:held-next'},
  links:[{audioId:'audio:file',midiId:valid.id,anchors:[{sourceSec:6,playSec:7}]}],
};
const okRemote={songs:[{id:valid.name,updatedAt:2,hasData:true}],playlists:[{...playlist,songIds:[valid.name]}]};
test('nested local audio ownership vetoes a stale valid MIDI mirror before catalogue exchange in every mode',async()=>{
  const hidden=['meta-kind','meta-path','embedded-row','state-id'].map(id=>({
    id,name:'private-'+id+'.mid',kind:'midi',bytes:smf(),
  }));
  const rows=[valid,...hidden],idb=structuredClone(rows);
  idb[1].meta={kind:'audio'};
  idb[2].meta={path:'offline/private.flac'};
  idb[3].audio={id:idb[3].id,title:'private-title'};
  const audio={version:1,ids:[hidden[3].id],links:[{audioId:'audio:unrelated',midiId:valid.id}]};
  for(const mode of ['merge','pull','push']){
    const f=fixture({rows,idb,audio,remote:okRemote});
    const out=await f.sync(mode);
    assert.ok(out.ok,out.error);
    assert.doesNotMatch(JSON.stringify(f.requests),/private|meta-kind|meta-path|embedded-row|state-id|audio:/);
    assert.deepEqual(f.requests.findLast(r=>r.path==='/sync').body.songs.map(r=>r.id),[valid.name]);
    for(const row of hidden){
      assert.deepEqual(f.sql.get(row.id),row);
      assert.deepEqual(f.indexed.get(row.id),idb.find(r=>r.id===row.id));
    }
  }
});
const withheld=/offline-source|private-|held-|old-private|audio:|local-label|anchors|queueCursor/;
for(const mode of ['merge','push','pull'])test(mode+' shields old IDs known only by a transcription or a detached queue cursor',async()=>{
  const f=fixture({rows:[valid,...audioLegacy],audio:oldState,remote:okRemote});
  const result=await f.sync(mode);
  assert.ok(result.ok,result.error);
  assert.doesNotMatch(JSON.stringify(f.requests),withheld);
  assert.equal(f.values[AUDIO_STATE],JSON.stringify(oldState));
  for(const item of audioLegacy) {
    assert.deepEqual(f.sql.get(item.id),item);
    assert.deepEqual(f.indexed.get(item.id),item);
  }
  assert.deepEqual(f.requests.findLast(r=>r.path==='/sync').body.songs.map(r=>r.id),[valid.name]);
});

test('SQLite-only startup reads the migration journal before preparing any network body',async()=>{
  const old={id:'old-private',name:'private-list',songIds:['offline-source']};
  const f=fixture({rows:[valid,audioLegacy[0]],remote:okRemote,lists:[playlist,old]});
  f.kv[AUDIO_STATE]={...oldState,transcriptions:[]};
  f.kv[SPLIT_SNAPSHOT]={version:1,ids:['offline-source'],playlists:[playlist,old]};
  f.kv.cloud_known_playlists=[old.id];
  const result=await f.sync('merge');
  assert.ok(result.ok,result.error);
  assert.doesNotMatch(JSON.stringify(f.requests),withheld);
  assert.deepEqual(f.playlists.get(old.id),old);
  assert.equal(f.values[AUDIO_STATE],undefined);
});

test('interrupted migration never sends a private-list tombstone when the commit marker is absent',async()=>{
  const old={id:'old-private',name:'private-list',songIds:['offline-source']};
  const f=fixture({rows:[valid,audioLegacy[0]],remote:okRemote,
    snapshot:{version:1,ids:['offline-source'],playlists:[playlist,old]}});
  f.kv.cloud_known_playlists=[old.id];
  assert.ok((await f.sync()).ok);
  assert.doesNotMatch(JSON.stringify(f.requests),withheld);
});

test('a serialized legacy audio tombstone cannot remove a same-title MIDI or its playlist',async()=>{
  const f=fixture({audio:{favorites:['old-private']},remote:{songs:[
    {id:valid.name,deleted:true,meta:JSON.stringify({localId:'old-private'})},
  ],playlists:[{id:'default',songIds:[],deleted:true}]}});
  const result=await f.sync('pull');
  assert.ok(result.ok,result.error);
  assert.deepEqual(f.sql.get(valid.id),valid);assert.deepEqual(f.indexed.get(valid.id),valid);
  assert.deepEqual(f.playlists.get(playlist.id),playlist);
  assert.equal(result.removedSongIds.length,0);
});

test('when local ownership changes after the catalogue exchange, no pending bytes can be sent',async()=>{
  const f=fixture({network({path,values}){
    if(path==='/sync')values[AUDIO_STATE]=JSON.stringify({...oldState,queueIds:[valid.id]});
  }});
  const result=await f.sync();
  assert.equal(f.requests.filter(r=>r.path==='/songs/put').length,0);
  assert.equal(result.ok,false);assert.equal(f.writes.length,0);
});

test('an offline endpoint and a failed secondary leave all stores intact; reconnect retries only valid MIDI',async()=>{
  let online=false;
  const hosts=[];
  const f=fixture({rows:[valid,...audioLegacy],audio:oldState,remote:okRemote,
    network({url}){hosts.push(new URL(url).host);if(!online)throw TypeError('offline simulation');}});
  const start=structuredClone(f.values);
  const offline=await f.sync('pull');
  assert.equal(offline.ok,false);
  assert.equal(new Set(hosts).size,2);assert.equal(f.writes.length,0);
  assert.deepEqual(f.values,start);assert.equal(f.kv.cloud_playlist_state,undefined);
  online=true;
  assert.ok((await f.sync()).ok);
  assert.deepEqual(f.values,start);assert.doesNotMatch(JSON.stringify(f.requests),withheld);
});

test('a full empty pull can clear only the MIDI projection and never a private list or detached source',async()=>{
  const old={id:'old-private',name:'private-list',songIds:['offline-source','held-current']};
  const f=fixture({rows:[valid,...audioLegacy],audio:oldState,lists:[playlist,old]});
  const result=await f.sync('pull');
  assert.ok(result.ok,result.error);
  assert.deepEqual(Array.from(result.removedSongIds),[valid.id]);
  assert.deepEqual(f.playlists.get(old.id),old);
  assert.deepEqual([...f.sql.values()],audioLegacy);assert.deepEqual([...f.indexed.values()],audioLegacy);
  assert.equal(f.values[AUDIO_STATE],JSON.stringify(oldState));
  assert.doesNotMatch(JSON.stringify(f.requests),withheld);
});

test('legacy first login with only local audio and no cloud counts does not push a catalogue',async()=>{
  for(const counts of [{},{cloudPlaylists:1}]){
    const audio={...oldState};delete audio.version;delete audio.privateLists;
    const f=fixture({rows:audioLegacy,lists:[],audio,network({path}){
      if(path==='/auth/login')return Response.json({ok:true,token:'simulated',userId:'fixture',...counts});
    }});
    const out=await f.login('qa@example.invalid','simulation');
    assert.ok(out.ok,out.error);assert.ok(!out.conflict);
    const catalogue=f.requests.filter(r=>r.path==='/sync');
    assert.deepEqual(catalogue.map(r=>r.body.mode),counts.cloudPlaylists?['pull']:[]);
    assert.doesNotMatch(JSON.stringify(f.requests),withheld);
    assert.deepEqual([...f.sql.values()],audioLegacy);assert.deepEqual([...f.indexed.values()],audioLegacy);
  }
});

test('invalid local ownership fields or unavailable startup backup block sync without requests or mutation',async()=>{
  for(const options of [
    {audio:{version:2}},{audio:{queueIds:'offline-source'}},{audio:{playlists:[{id:'x',songIds:'offline-source'}]}},
    {audio:{stats:'offline-source'}},{audio:{queueCursor:'held-current'}},{snapshot:{ids:'offline-source'}},
    {audio:{links:{audioId:'offline-source'}}},{fail:'audio-backup'},
  ]){
    const f=fixture({rows:[valid,...audioLegacy],...options});
    const before=structuredClone(f.values);
    const result=await f.sync();
    assert.equal(result.ok,false,JSON.stringify(options));
    assert.equal(f.requests.length,0);assert.equal(f.writes.length,0);
    assert.deepEqual(f.values,before);assert.equal(f.kv.cloud_playlist_state,undefined);
  }
});

test('a failed upload must re-check ownership before retrying another endpoint',async()=>{
  const f=fixture({network({path,values}){
    if(path==='/songs/put'){
      values[AUDIO_STATE]=JSON.stringify({...oldState,queueIds:[valid.id]});
      return new Response('<html>Simulated offline gateway</html>',{status:502});
    }
  }});
  const result=await f.sync();
  assert.equal(result.ok,false);assert.equal(f.writes.length,0);
  assert.equal(f.requests.filter(r=>r.path==='/songs/put').length,1);
});

test('play count changes during sync must not block a genuine MIDI upload',async()=>{
  const f=fixture({rows:[valid,...audioLegacy],audio:oldState,network({path,values}){
    if(path==='/sync')values[AUDIO_STATE]=JSON.stringify({...oldState,stats:{'held-current':{c:111}}});
  }});
  const result=await f.sync();
  assert.ok(result.ok,result.error);assert.equal(result.uploadedSongs,1);
  assert.doesNotMatch(JSON.stringify(f.requests),withheld);
  assert.equal(JSON.parse(f.values[AUDIO_STATE]).stats['held-current'].c,111);
});

test('an ownership change during the final mirror transaction cancels both replacement and full deletion',async()=>{
  for(const remote of [replacement,cloud]){
    const f=fixture({remote,get:payload,fail:'late-owner'});
    const result=await f.sync('pull');
    assert.equal(result.ok,false);assert.equal(f.kv.cloud_playlist_state,undefined);
    assert.deepEqual([...f.indexed.values()],[valid]);assert.deepEqual([...f.sql.values()],[valid]);
    assert.deepEqual([...f.playlists.values()],[playlist]);assert.equal(f.mirrors.length,0);
    assert.deepEqual(JSON.parse(f.values[AUDIO_STATE]).queueIds,[valid.id]);
  }
});

test('an empty legacy marker after restart never tombstones a private list or suppresses the mixed MIDI projection',async()=>{
  const old={id:'old-private',name:'private-list',songIds:['offline-source']};
  const mixed={...playlist,id:'mixed'};
  const snapshot={version:1,ids:['offline-source'],playlists:[old,{...mixed,songIds:[valid.id,'offline-source']}]};
  const audio={...oldState,privateLists:[],playlists:[old,mixed].map(p=>({
    id:'audio:legacy:'+p.id,sourceId:p.id,songIds:['offline-source'],
  }))};
  const f=fixture({rows:[valid,audioLegacy[0]],lists:[playlist,mixed],remote:okRemote,audio,snapshot});
  f.kv.cloud_known_playlists=[old.id,mixed.id];
  const out=await f.sync();
  assert.ok(out.ok,out.error);
  assert.doesNotMatch(JSON.stringify(f.requests),withheld);
  assert.deepEqual(f.requests[0].body.playlists.find(p=>p.id===mixed.id).songIds,[valid.name]);
});
