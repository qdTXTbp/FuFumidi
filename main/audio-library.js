'use strict';
const {directMediaPath}=require('./direct-media-path');
// Local recordings have their own database. Nothing here is a MIDI mirror,
// a cloud song/playlist or a download. All paths originate in OS file dialogs,
// drag events in the preload, or checked, local playlist references.
const path=require('node:path');
const fs=require('node:fs');
const fsp=fs.promises;
const {createHash,randomUUID}=require('node:crypto');
const {setImmediate:yieldTask}=require('node:timers/promises');
const flac=require('./audio-flac-tags');
const {createMediaService}=require('./audio-media');
const {EXT,validPath,audioFile,inspect,keyOf,unchanged,fingerprint,createAudioProbe,localLyrics}=require('./audio-probe');
const {readAudioPlaylist,formatAudioPlaylist,isAudioPlaylist}=require('./audio-playlist-formats');
const selectAudio={properties:['openFile','multiSelections'],filters:[{name:'Audio',extensions:[...EXT,'m3u','m3u8','pls','cue']}]};
const selectFolder={properties:['openDirectory','createDirectory']};
const columnNames=['title','album','artist','genre','year','tags','trackNumber'];
function trimRow(row) {
  const {lyrics,ino,dev,override,recordingVersion,embeddedCoverVersion,...info}=row;
  const result={...info,...override,fp:recordingVersion||row.fp,hasLyrics:!!lyrics,folder:path.dirname(row.path),displayName:path.basename(row.path)};
  if(flac.writable(row)&&(row.tagUndo||flac.pending(row).length)){
    result.tagChanges=flac.pending(row);
    result.tagRevision=flac.revision(row);
  }
  return result;
}
function identity(st) {return [keyOf(st.path),st.size,st.mtimeMs,st.ino,st.dev].join('\0');}
function region(options={}) {
  const {startSec:begin,endSec:end}=options;
  if(begin==null && end==null)return '';
  if(!Number.isFinite(begin)||begin<0||(end!=null&&(!Number.isFinite(end)||end<=begin)))throw Error('AUDIO_CUE');
  return '@'+begin+'-'+(end??'');
}
function cleanError(err) {
  if(err?.name==='AbortError')return 'AUDIO_CANCELLED';
  if(/^AUDIO_[A-Z]+$|^PLAYLIST_[A-Z]+$/.test(err?.message))return err.message;
  return ['ENOENT','ENOTDIR','EACCES','EPERM','ENOSPC','EEXIST'].includes(err?.code)?err.code:'AUDIO_ERROR';
}
function createIndex({directory,probe}) {
  const {DatabaseSync}=require('node:sqlite');
  fs.mkdirSync(directory,{recursive:true});
  const db=new DatabaseSync(path.join(directory,'tracks-v1.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;'+
    'CREATE TABLE IF NOT EXISTS audio (id TEXT PRIMARY KEY,fp TEXT UNIQUE NOT NULL,record TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);'+
    'CREATE TABLE IF NOT EXISTS source (location TEXT NOT NULL, region TEXT NOT NULL, stamp TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (location,region));'+
    'CREATE INDEX IF NOT EXISTS alias_lookup ON source(id);'+
    'CREATE TABLE IF NOT EXISTS flac_undo (id TEXT PRIMARY KEY,before_fp TEXT NOT NULL,after_fp TEXT NOT NULL,header BLOB NOT NULL,cover_version INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS cover (id TEXT PRIMARY KEY, data TEXT NOT NULL);');
  const byId=db.prepare('SELECT record FROM audio WHERE id=? AND hidden=0');
  const byContent=db.prepare('SELECT record,hidden FROM audio WHERE fp=?');
  const bySource=db.prepare('SELECT a.record,a.hidden FROM source s JOIN audio a ON a.id=s.id WHERE s.location=? AND s.region=? AND s.stamp=?');
  const update=db.prepare('INSERT INTO audio(id,fp,record,hidden) VALUES(?,?,?,0) ON CONFLICT(id) DO UPDATE SET fp=excluded.fp,record=excluded.record,hidden=0');
  const writePath=db.prepare('INSERT OR REPLACE INTO source(location,region,stamp,id) VALUES (?,?,?,?)');
  const aliases=db.prepare('SELECT rowid,location FROM source WHERE id=? AND location<>? AND rowid<? ORDER BY rowid DESC LIMIT 32');
  const paged=db.prepare('SELECT rowid,record FROM audio WHERE hidden=0 AND rowid>? ORDER BY rowid LIMIT 128');
  function get(id) {
    const found=typeof id==='string' && byId.get(id);
    if(!found)throw Error('AUDIO_MISSING');
    return JSON.parse(found.record);
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {const result=fn();db.exec('COMMIT');return result;}
    catch(e){db.exec('ROLLBACK');throw e;}
  }
  function put(row) {
    update.run(row.id,row.fp,JSON.stringify(row));
    writePath.run(row.path,region(row),identity(row),row.id);
  }
  function page(after=0) {
    if(!Number.isSafeInteger(after)||after<0)throw Error('AUDIO_PAGE');
    const rows=paged.all(after);
    return {rows:rows.map(r=>trimRow(JSON.parse(r.record))),more:rows.length===128,next:rows.at(-1)?.rowid||after};
  }
  function* locations(row) {
    yield row.path;
    // Prefer recent alternatives, but don't strand a valid older copy. Never
    // keep a SQLite cursor or read transaction open across asynchronous I/O.
    let before=Number.MAX_SAFE_INTEGER;
    for(;;){
      const batch=aliases.all(row.id,row.path,before);
      for(const entry of batch)yield entry.location;
      if(batch.length<32)return;
      before=batch.at(-1).rowid;
    }
  }
  async function usable(id,signal) {
    signal?.throwIfAborted();
    const row=get(id);
    for(const location of locations(row)){
      signal?.throwIfAborted();
      let st;
      try{
        st=await inspect(location);
        signal?.throwIfAborted();
        if(st.size!==row.size)continue;
        if(!unchanged(row,st)){
          if((await fingerprint(st.path,signal))+region(row)!==row.fp)continue;
          if(!unchanged(st,await inspect(st.path)))continue;
        }
      }catch{signal?.throwIfAborted();continue;}
      signal?.throwIfAborted();
      const latest=get(id);
      // Hard links may have identical stamps while only one path survives.
      // Preserve concurrent labels and never overwrite a newer relocation.
      if(latest.path===st.path && unchanged(latest,st))return latest;
      if(latest.fp!==row.fp || identity(latest)!==identity(row))throw Error('AUDIO_BUSY');
      const newRow={...latest,...st};
      transaction(()=>put(newRow));
      return newRow;
    }
    signal?.throwIfAborted();
    throw Error('AUDIO_RELOCATE');
  }
  async function copyTo(st,folder,fp,signal){
    const file=path.join(folder,fp.slice(0,20)+path.extname(st.path).toLowerCase());
    if(fs.existsSync(file)){
      const found=await inspect(file);
      if(await fingerprint(file,signal)!==fp)throw Error('AUDIO_CHANGED');
      return found;
    }
    const free=await fsp.statfs(folder);
    if(free.bavail*free.bsize < st.size+256*1024**2)throw Error('AUDIO_SPACE');
    const tmp=path.join(folder,'.'+randomUUID()+'.part');
    try{
      const {pipeline}=require('node:stream/promises');
      await pipeline(fs.createReadStream(st.path),fs.createWriteStream(tmp,{flags:'wx'}),{signal});
      if(await fingerprint(tmp,signal)!==fp)throw Error('AUDIO_CHANGED');
      signal?.throwIfAborted();
      await fsp.link(tmp,file);
      return await inspect(file);
    }finally{await fsp.unlink(tmp).catch(()=>{});}
  }
  async function add(p,opts={},signal,image=null) {
    const source=await inspect(p);
    const cue=region(opts);
    // A CUE references one long recording from many adjacent entries. Reuse
    // only that one source within this import, never the edited slice metadata.
    const current=cue&&image?.source?.path===source.path?image:null;
    if(current&&!unchanged(source,current.source))throw Error('AUDIO_CHANGED');
    const cached=bySource.get(source.path,cue,identity(source));
    if(cached && !cached.hidden && !opts.folder && !opts.replaceId){
      const row=JSON.parse(cached.record);
      if(row.path===source.path)return {row:trimRow(row),duplicate:true};
    }
    const hash=current?.hash || await fingerprint(source.path,signal),fp=hash+cue;
    const duplicate=byContent.get(fp),known=duplicate?JSON.parse(duplicate.record):null;
    if(opts.replaceId && get(opts.replaceId).fp!==fp)throw Error('AUDIO_CHANGED');
    // A different file at the same path is a new version, never an implicit
    // replacement of someone's saved recording or alignment.
    const raw=current?.raw || (!known && await probe.probe(source.path,signal));
    const meta=known || raw;
    if(!unchanged(source,await inspect(source.path)))throw Error('AUDIO_CHANGED');
    if(cue && (opts.startSec>=meta.dur || opts.endSec>meta.dur+0.03))throw Error('AUDIO_CUE');
    let stored=source;
    if(opts.folder){
      if(current?.stored){
        stored=await inspect(current.stored.path);
        if(!unchanged(stored,current.stored))throw Error('AUDIO_CHANGED');
      }else stored=await copyTo(source,opts.folder,hash,signal);
    }
    signal?.throwIfAborted();
    if(cue&&image)Object.assign(image,{source,hash,raw,stored});
    const earlier=byContent.get(fp),base=earlier?JSON.parse(earlier.record):null;
    const previousPath=cue&&opts.replaceId&&base&&!base.copied?base.path:'';
    const row=base||{...meta,id:'audio:'+randomUUID(),fp,added:Date.now(),override:{},
      title:opts.title||meta.title||path.parse(p).name,artist:opts.artist||meta.artist,
      album:opts.album||meta.album,trackNumber:opts.trackNumber||meta.trackNumber,
      startSec:opts.startSec,endSec:opts.endSec,duration:cue?(opts.endSec??meta.dur)-opts.startSec:meta.dur};
    if(!base || opts.folder || opts.replaceId || earlier?.hidden || !fs.existsSync(row.path)){
      Object.assign(row,stored,{copied:!!opts.folder});
    }
    const relocatedIds=[];
    transaction(()=>{
      // Reconnect slices only if their primary file and its complete hash match.
      // Aliases of other recordings, user-managed copies and hidden rows stay put.
      if(previousPath && previousPath!==stored.path){
        const siblings=db.prepare("SELECT id FROM source WHERE location=? AND region<>'' AND id<>?").all(previousPath,row.id);
        for(const {id} of siblings){
          const old=byId.get(id);
          if(!old)continue;
          const slice=JSON.parse(old.record);
          if(slice.copied || slice.path!==previousPath || slice.startSec==null || slice.fp!==hash+region(slice))continue;
          put({...slice,...stored});
          relocatedIds.push(id);
        }
      }
      put(row);
      writePath.run(source.path,cue,identity(source),row.id);
    });
    return {row:trimRow(row),duplicate:!!earlier && !earlier.hidden,...(relocatedIds.length?{relocatedIds}:{})};
  }
  function updateLabels(id,values){
    const row=get(id),next={};
    for(const k of columnNames){
      if(!Object.hasOwn(values,k))continue;
      const value=String(values[k]??'').replace(/[\0-\x1F]/g,' ').trim().slice(0,300);
      next[k]=k==='trackNumber'?Math.min(99999,Math.max(0,Math.trunc(Number(value)||0))):value;
    }
    row.override={...row.override,...next};
    transaction(()=>put(row));return trimRow(row);
  }
  function hide(id) {
    get(id);db.prepare('UPDATE audio SET hidden=1 WHERE id=?').run(id);
    return true; // index tombstone only. Never delete media or source paths.
  }
  function setCover(id,data){
    const row=get(id);
    transaction(()=>{
      if(data)db.prepare('INSERT OR REPLACE INTO cover(id,data) VALUES (?,?)').run(id,data);
      else db.prepare('DELETE FROM cover WHERE id=?').run(id);
      row.coverVersion=data?Date.now():0;put(row);
    });
    return trimRow(row);
  }
  function cover(id){return db.prepare('SELECT data FROM cover WHERE id=?').get(id)?.data || '';}
  // The renderer submits an ID, reviewed revision and field names only, never a
  // path, new bytes or additional values. Only a single, full-file source qualifies.
  const writing=new Set();
  async function writeTags(id,revision,targets,{signal,holds=()=>false,imageSize}={}){
    const row=get(id);
    if(writing.has(id))throw Error('AUDIO_BUSY');
    if(!flac.writable(row)||!Array.isArray(targets)||!targets.length||targets.length>7||
        new Set(targets).size!==targets.length)throw Error('AUDIO_TAGS');
    function check(){
      if(flac.revision(get(id))!==revision)throw Error('AUDIO_CHANGED');
      if(holds(row.path))throw Error('AUDIO_BUSY');
      const sources=db.prepare('SELECT location,region,id FROM source WHERE id=? OR location=? COLLATE NOCASE LIMIT 2').all(id,row.path);
      if(sources.length!==1||sources[0].id!==id||sources[0].location!==row.path||sources[0].region!=='')
        throw Error('AUDIO_TAGS');
    }
    check();
    // WAL + rollback metadata live on the profile's volume, which may be
    // separate from the source disk. Refuse before staging on a full profile.
    const disk=fs.statfsSync(directory,{bigint:true});
    if(disk.bavail*disk.bsize<64n*1024n*1024n)throw Error('AUDIO_SPACE');
    const restoring=targets.length===1&&targets[0]==='undo';
    const undo=restoring?db.prepare('SELECT * FROM flac_undo WHERE id=?').get(id):null;
    const pending=flac.pending(row),changes={};
    let art=null;
    if(restoring){
      if(!row.tagUndo||undo?.after_fp!==row.fp)throw Error('AUDIO_CHANGED');
    }else for(const k of targets){
      if(!pending.includes(k))throw Error('AUDIO_TAGS');
      if(k==='cover'){
        const url=cover(id),prefix='data:image/jpeg;base64,';
        if(!url.startsWith(prefix)||!imageSize)throw Error('AUDIO_TAGS');
        const data=Buffer.from(url.slice(prefix.length),'base64');
        art={data,...imageSize(data)};
      }else changes[k]=row.override[k];
    }
    writing.add(id);
    try {
      return await flac.writeFlac({row,changes,cover:art,undo,signal,probe,commit:({info,fp,header,stamp})=>{
        check();
        if(byContent.get(fp))throw Error('AUDIO_DUPLICATE');
        const next={...row,...info,...stamp,fp,recordingVersion:row.recordingVersion||row.fp,
          title:info.title||path.parse(row.path).name,tagUndo:!restoring,
          embeddedCoverVersion:restoring?undo.cover_version:art?row.coverVersion:row.embeddedCoverVersion};
        const result=trimRow(next);
        transaction(()=>{
          if(restoring)db.prepare('DELETE FROM flac_undo WHERE id=?').run(id);
          else db.prepare('INSERT OR REPLACE INTO flac_undo(id,before_fp,after_fp,header,cover_version) VALUES(?,?,?,?,?)')
            .run(id,row.fp,fp,header,row.embeddedCoverVersion||0);
          put(next);
        });
        return result;
      }});
    }finally{writing.delete(id);}
  }
  return {get,usable,page,add,hide,updateLabels,setCover,cover,writeTags,close:()=>db.close()};
}

async function* walk(folder,signal) {
  if(!validPath(folder))throw Error('AUDIO_PATH');
  const dirs=[folder];
  for(let i=0;i<dirs.length;i++){
    signal.throwIfAborted();
    const dir=dirs[i];
    if(!directMediaPath(dir,await fsp.realpath(dir)))continue;
    let stream;
    try{stream=await fsp.opendir(dir);}catch{continue;}
    for await (const entry of stream) {
      signal.throwIfAborted();
      const p=path.join(dir,entry.name);
      if(entry.isSymbolicLink())continue;
      if(entry.isDirectory()){
        if(dirs.length>50000)throw Error('AUDIO_LIMIT');
        dirs.push(p);
      }else if(entry.isFile() && audioFile(p))yield p;
    }
  }
}

// Keep the manifest path in the main process. A list has a stable source and
// a distinct revision for each ordered sequence (including repeated tracks).
function manifestDigest(text){return createHash('sha256').update(text).digest('hex');}
async function importAudio(index,inputs,{signal,folder,emit}) {
  let count=0,duplicates=0,failures=0,visited=0;
  const errors=[],lists=[],ids=new Set();
  let batch=[];
  function report(){
    emit({rows:batch,count,duplicates,failures,visited});
    batch=[];
  }
  function failed(p,e){
    failures++;
    if(errors.length<32)errors.push({name:path.basename(p),error:cleanError(e)});
  }
  async function accept(p,opts={},list=null,image=null){
    signal.throwIfAborted();
    try {
      const {row,duplicate}=await index.add(p,{...opts,folder},signal,image);
      if(duplicate)duplicates++;else count++;
      if(!ids.has(row.id)){ids.add(row.id);batch.push(row);}
      if(list)list.songIds.push(row.id);
    }catch(e){signal.throwIfAborted();failed(p,e);}
    if(++visited%24===0){report();await yieldTask();}
  }
  try {
    for(const p of inputs){
      signal.throwIfAborted();
      try{
        if(!validPath(p))throw Error('AUDIO_PATH');
        const st=await fsp.lstat(p);
        if(st.isSymbolicLink())throw Error('AUDIO_PATH');
        if(st.isDirectory()){
          for await (const source of walk(p,signal))await accept(source);
        }else if(isAudioPlaylist(p)){
          const parsed=await readAudioPlaylist(p,{signal});
          const list={name:parsed.name,songIds:[]},image={};
          for(const error of parsed.skipped)failed(p,Error(error.code));
          for(const item of parsed.entries)await accept(item.path,item,list,item.startSec!=null?image:null);
          if(list.songIds.length)lists.push({...list,
            manifestKey:manifestDigest('audio-playlist-v1\0'+keyOf(path.resolve(p))),
            sequenceKey:manifestDigest(JSON.stringify(list.songIds)),
            incomplete:!!parsed.skipped.length || list.songIds.length!==parsed.entries.length});
        }else await accept(p);
      }catch(e){signal.throwIfAborted();failed(p,e);}
    }
  }catch(e){if(!signal.aborted)throw e;}
  finally{report();}
  return {count,duplicates,failures,errors,lists,cancelled:signal.aborted};
}

function registerAudioLibrary({ipcMain,dialog,BrowserWindow,protocol,app,shell,nativeImage,Paths,resolvePython}) {
  const media=createMediaService();
  const probe=createAudioProbe({resolvePython,cacheDir:()=>Paths.cacheDir('audio-decode-v1')});
  let database;
  const index=()=>database||(database=createIndex({directory:path.join(Paths.dataRoot(),'audio-library'),probe}));
  protocol.handle(media.scheme,req=>media.handle(req));
  const owners=new Map();
  function clear(owner) {
    const session=owners.get(owner);
    if(!session)return;
    for(const job of session.jobs.values())job.abort();
    media.close(owner);
    owners.delete(owner);
  }
  function getSession(e) {
    if(e.senderFrame!==e.sender.mainFrame)throw Error('AUDIO_SOURCE');
    const owner=e.sender.id;
    if(!owners.has(owner)){
      owners.set(owner,{owner,jobs:new Map()});
      e.sender.once('destroyed',()=>clear(owner));
      e.sender.on('did-start-navigation',(_e,_u,same,main)=>{if(!same&&main)clear(owner);});
    }
    return owners.get(owner);
  }
  function bind(key,fn){
    ipcMain.handle('local-audio:'+key,async(e,...args)=>{
      try{
        const session=getSession(e);
        return await fn({session,win:BrowserWindow.fromWebContents(e.sender),sender:e.sender},...args);
      }catch(e){return {error:cleanError(e)};}
    });
  }
  async function job(session,key,work,replace=false){
    if(session.jobs.has(key)){
      if(!replace)throw Error('AUDIO_BUSY');
      session.jobs.get(key).abort();
    }
    const control=new AbortController();
    session.jobs.set(key,control);
    try{return await work(control.signal);}
    finally{if(session.jobs.get(key)===control)session.jobs.delete(key);}
  }
  const choose=async(win,options)=>{
    const result=await dialog.showOpenDialog(win,options);
    return result.canceled?[]:result.filePaths;
  };
  bind('page',(_c,after)=>index().page(after));
  bind('import',({session,win,sender},kind,copy,dropped)=>job(session,'import',async signal=>{
    const inputs=kind==='drop'?(Array.isArray(dropped)?dropped:[]):await choose(win,kind==='folder'?selectFolder:selectAudio);
    if(!inputs.length)return {cancelled:true};
    if(inputs.length>50000)throw Error('AUDIO_LIMIT');
    const folder=copy?(await choose(win,selectFolder))[0]:null;
    if(copy && !folder)return {cancelled:true};
    if(folder && (!validPath(folder)||!directMediaPath(folder,await fsp.realpath(folder))))throw Error('AUDIO_PATH');
    signal.throwIfAborted();
    return importAudio(index(),inputs,{folder,signal,emit:p=>{
      if(owners.get(session.owner)===session && !sender.isDestroyed())sender.send('local-audio:batch',p);
    }});
  }));
  bind('cancel',({session},key)=>{session.jobs.get(key)?.abort();return true;});
  bind('open',({session},id,force=false,which='play')=>{
    const slot=['next','rhythm','video'].includes(which)?which:'play';
    return job(session,slot,async signal=>{
      const row=await index().usable(id,signal);
      signal.throwIfAborted();
      const needDecode=force || !row.mime || !!region(row);
      const item=needDecode?await probe.fallback(row,signal):row;
      try{
        signal.throwIfAborted();
        // A verified alternate may have become the primary path while the
        // renderer was open. Report the source, never a decoder cache path.
        const source={path:row.path,folder:path.dirname(row.path),displayName:path.basename(row.path),mtimeMs:row.mtimeMs,size:row.size};
        return {url:media.issue(session.owner,item,item.done),decoded:needDecode,duration:item.wave?.duration??row.duration,source};
      }catch(e){item.done?.();throw e;}
    },true);
  });
  bind('analyze',({session,sender},id)=>job(session,'analysis',async signal=>{
    const row = await index().usable(id,signal);
    let last=-1;
    return require('./audio-analysis').analyzeAudio(row,{ffmpeg:probe,signal,onProgress:value=>{
      const percent=Math.round(value*100);
      if(percent===last||signal.aborted||sender.isDestroyed())return;
      sender.send('local-audio:analysis',{id,percent});
      last=percent;
    }});
  },true));
  bind('frames',({session},id,startSec,duration,fps)=>job(session,'frames',async signal=>{
    const row=await index().usable(id,signal);
    return require('./audio-analysis').analyzeFrames(row,{ffmpeg:probe,signal,startSec,duration,fps});
  },true));
  bind('close',({session},url)=>{media.release(session.owner,url);return true;});
  bind('detail',async(_c,id,part)=>{
    const db=index();
    if(part==='cover'){
      const custom=db.cover(id);
      if(custom)return {data:custom};
      if(!db.get(id).embedded)return {data:''};
      const row=await db.usable(id);
      return {data:await probe.art(row.path)};
    }
    if(part==='lyrics'){
      const row=await db.usable(id);
      return {data:(await localLyrics(row.path))||row.lyrics||''};
    }
    if(part==='location'){
      const row=await db.usable(id);
      shell.showItemInFolder(row.path);return true;
    }
    throw Error('AUDIO_OPERATION');
  });
  bind('labels',(_c,id,values)=>index().updateLabels(id,values));
  bind('cover',async({win},id,reset)=>{
    if(reset)return index().setCover(id,'');
    const [file]=await choose(win,{properties:['openFile'],filters:[{name:'Image',extensions:['jpg','jpeg','png','webp']}]});
    if(!file)return {cancelled:true};
    if(!validPath(file)||!/\.(?:jpe?g|png|webp)$/i.test(file))throw Error('AUDIO_PATH');
    const st=await fsp.lstat(file);
    if(!st.isFile() || st.size>10*1024**2)throw Error('AUDIO_LIMIT');
    const img=nativeImage.createFromPath(file), dim=img.getSize();
    if(img.isEmpty()||dim.width*dim.height>36000000)throw Error('AUDIO_INVALID');
    const s=Math.min(1,600/Math.max(dim.width,dim.height));
    const cover=img.resize({width:Math.max(1,Math.round(dim.width*s)),height:Math.max(1,Math.round(dim.height*s))}).toJPEG(90);
    return index().setCover(id,'data:image/jpeg;base64,'+cover.toString('base64'));
  });
  bind('write-tags',({session},id,revision,targets)=>job(session,'write-tags',signal=>
    index().writeTags(id,revision,targets,{signal,holds:media.holds,
      imageSize:data=>nativeImage.createFromBuffer(data).getSize()})));
  bind('hide',(_c,id)=>index().hide(id));
  bind('locate',async({win},id)=>{
    const db=index(),old=db.get(id);
    const [file]=await choose(win,{...selectAudio,properties:['openFile']});
    if(!file)return {cancelled:true};
    const {row,relocatedIds}=await db.add(file,{startSec:old.startSec,endSec:old.endSec,replaceId:id});
    return relocatedIds?{...row,relocatedIds}:row;
  });
  bind('export',async({win},ids,format)=>{
    if(!['m3u','m3u8','pls'].includes(format)||!Array.isArray(ids)||!ids.length||ids.length>50000)throw Error('AUDIO_FORMAT');
    const {canceled,filePath}=await dialog.showSaveDialog(win,{defaultPath:'FuFumidi.'+format,
      filters:[{name:format.toUpperCase(),extensions:[format]}]});
    if(canceled||!filePath)return {cancelled:true};
    if(!validPath(filePath)||!filePath.toLowerCase().endsWith('.'+format))throw Error('AUDIO_PATH');
    const output=ids.map(id=>{const row=trimRow(index().get(id));return {...row,durationSec:row.duration};});
    const text=formatAudioPlaylist(filePath,output);
    await fsp.writeFile(filePath,text,{flag:'wx'});
    return {count:ids.length};
  });
  app.once('will-quit',()=>{
    for(const id of owners.keys())clear(id);
    database?.close();
  });
  return {async source(id){
    const row=await index().usable(id);
    // The audio packet stream and hence the MIDI alignment remain the same.
    return row.recordingVersion?{...row,fp:row.recordingVersion}:row;
  },probe,
  // 主进程内部导入（如 ACE Music 成曲落盘后入库）：只接受可信主进程提供的路径。
  addPaths(paths){
    const inputs=(Array.isArray(paths)?paths:[]).filter(p=>typeof p==='string'&&p);
    if(!inputs.length||inputs.length>64)throw Error('AUDIO_LIMIT');
    return importAudio(index(),inputs,{folder:null,signal:new AbortController().signal,emit:()=>{}});
  }};
}
module.exports={createIndex,importAudio,registerAudioLibrary};
