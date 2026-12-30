import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../src/index.js';
import {sha256Hex} from '../src/util.js';

// Run the real worker routes and statements against an empty isolated database.
// No credentials, Cloudflare connections or files from a user's music library.
async function localWorker(t, provider) {
  const db = new DatabaseSync(':memory:'), bucket = new Map();
  t.after(()=>db.close());
  for (const name of ['0001_init','0002_blob_size'])
    db.exec(readFileSync(new URL('../migrations/'+name+'.sql',import.meta.url),'utf8'));
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)').run(await sha256Hex('fixture'),'local','test',1,Date.now()+60000);
  const env = {
    STORAGE_PROVIDER:provider,
    DB:{
      prepare(sql) {
        const statement=db.prepare(sql.replace(/\?\d+/g,'?'));
        return {bind:(...values)=>({
          run:()=>statement.run(...values),first:()=>statement.get(...values),all:async()=>({results:statement.all(...values)}),
        })};
      },
      batch:async statements=>statements.map(s=>s.run()),
    },
    BUCKET:{
      put:async(k,v)=>bucket.set(k,v.slice()),delete:async k=>bucket.delete(k),
      get:async k=>bucket.has(k)?{arrayBuffer:async()=>bucket.get(k).buffer}:null,
    },
  };
  async function post(path,body) {
    const request=new Request('https://local.invalid'+path,{
      method:'POST',headers:{Authorization:'Bearer fixture'},body:JSON.stringify(body),
    });
    const response=await worker.fetch(request,env,{});
    return {status:response.status,...await response.json()};
  }
  return {post,db,bucket};
}
const base64=bytes=>Buffer.from(bytes).toString('base64');
const midi=base64([77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,0,0,0,4,0,255,47,0]);
const row={id:'示例.mid',name:'示例.mid',meta:{localId:'m1'},updatedAt:3};

for(const type of ['d1','r2']){
  test(type+' keeps valid MIDI through uploads, metadata-only updates and downloads',async t=>{
    const {post}=await localWorker(t,type);
    assert.ok((await post('/sync',{songs:[row]})).ok);
    assert.equal((await post('/songs/put',{songs:[{...row,data:midi}]})).saved,1);
    assert.ok((await post('/sync',{songs:[{...row,updatedAt:5}]})).ok);
    assert.equal((await post('/sync',{mode:'pull'})).songs[0].hasData,true);
    assert.equal((await post('/songs/get',{ids:[row.id]})).songs[0].data,midi);
  });
  test(type+' rejects an invalid batch before writing blobs or metadata',async t=>{
    const {post,db,bucket}=await localWorker(t,type);
    for(const invalid of [
      {id:'f.mid',data:base64('RIFF....WAVE')},{id:'f.mid',data:'invalid!!'},
      {id:'f.mid',data:base64('MThd')},{id:'audio:x.mid',data:midi},{id:'song.wav',data:midi},
      {id:'f.mid',meta:{localId:'audio:local'},data:midi},
    ])assert.equal((await post('/songs/put',{songs:[{...row,data:midi},invalid]})).status,400);
    assert.equal(db.prepare('SELECT count(*) AS n FROM songs').get().n,0);
    assert.equal(bucket.size,0);
  });
  test(type+' refuses an audio-bearing replacement snapshot without tombstoning prior MIDI',async t=>{
    const {post}=await localWorker(t,type);
    assert.equal((await post('/songs/put',{songs:[{...row,data:midi}]})).saved,1);
    for(const bad of [
      {songs:[{id:'private.mp3'}]}, {songs:[{id:'q.mid',meta:{kind:'audio'}}]},
      {playlists:[{id:'audio:default',songIds:[]}]}, {playlists:[{id:'default',songIds:['secret.flac']}]},
    ]) assert.equal((await post('/sync',{...bad,mode:'push'})).status,400);
    assert.equal((await post('/songs/get',{ids:[row.id]})).songs[0]?.data,midi);
  });
}
