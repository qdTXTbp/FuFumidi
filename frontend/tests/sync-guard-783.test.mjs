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
function fixture({rows=[valid], idb=rows, lists=[playlist], remote=cloud, get, fail='', audio, known=[], snapshot}={}) {
  const sql=asMap(rows), indexed=asMap(idb), playlists=asMap(lists);
  const kv={cloud_known_songs:known,cloud_account:{token:'fixture'}};
  const values={fufumidi_playlists_v1:JSON.stringify(lists), [AUDIO_STATE]:JSON.stringify(audio),
    [SPLIT_SNAPSHOT]:JSON.stringify(snapshot)};
  const requests=[], writes=[], mirrors=[];
  const copy=v=>structuredClone(v);
  const bridge={
    dbSongsList:async()=>copy([...sql.values()]),dbSongGet:async id=>copy(sql.get(id)),
    dbPlaylistsList:async()=>copy([...playlists.values()]),
    dbKvGet:async k=>copy(kv[k]), dbKvSet:async(k,v)=>{kv[k]=copy(v);return true;},
    dbSongsDelete:async id=>{writes.push(id);sql.delete(id);return true;},
    dbSongsPut:async r=>{writes.push(r.id);sql.set(r.id,copy(r));return true;},
    dbPlaylistsDelete:async id=>{writes.push(id);playlists.delete(id);return true;},
    dbPlaylistsPut:async p=>{if(fail==='playlist')return false;writes.push(p.id);playlists.set(p.id,copy(p));return true;},
    dbCloudSongPut:async(name,b)=>mirrors.push([name,copy(b)]),
  };
  function transaction(_,mode) {
    let aborted=false;
    const tx={abort(){aborted=true;}}, ops=[];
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
    let out;
    if(path==='/sync')out=remote;
    else if(path==='/songs/put')out={saved:body.songs.length};
    else if(path==='/songs/get')out={songs:get(body.ids,{indexed,sql})};
    else throw Error('unexpected endpoint');
    return new Response(JSON.stringify({ok:true,...out}));
  }
  const sync=vm.runInNewContext(source+'\ncloudSync',{...split,window:{fuBridge:bridge},indexedDB,ArrayBuffer,
    localStorage:{getItem:k=>values[k]??null},fetch,Response,AbortController,btoa,atob,setTimeout,clearTimeout,t:k=>k});
  return {sync,requests,writes,mirrors,sql,indexed,playlists,kv,values};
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
