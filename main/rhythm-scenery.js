'use strict';

// An offline catalogue of licensed photography, independent from note skins.
// Only this registry can choose origins or names. The renderer sends IDs.
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const photos=require('./rhythm-scenery-catalog');
const LICENSE='https://www.goodfreephotos.com/pages/creative-commons-license-terms/';
const origin='www.goodfreephotos.com';

function verify(bytes,row){
  if(!bytes || bytes.length!==row.size || bytes[0]!==255 || bytes[1]!==216 ||
    createHash('sha256').update(bytes).digest('hex')!==row.hash)throw Error('badHash');
}
async function info(file) {
  try {return await fs.lstat(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function plain(stat) {return !!stat?.isFile() && !stat.isSymbolicLink() && stat.nlink===1;}

function createScenery({fast,cache,task,external,entries=photos}){
  const map=new Map(),busy=new Map();
  for(const row of entries){
    if(!/^[a-z0-9-]{1,40}$/.test(row.id) || map.has(row.id) || !/^[0-9a-f]{64}$/.test(row.hash) ||
        !Number.isSafeInteger(row.size) || row.size<1 || row.size>8*1024*1024 ||
        !row.url.startsWith('https://'+origin+'/albums/') || !row.page.startsWith('https://'+origin+'/'))throw Error('badCatalog');
    map.set(row.id,row);
  }
  async function root(create=false){
    const parent=path.resolve(cache()),dir=path.join(parent,'rhythm-scenes');
    const st=await info(parent);
    if(!st?.isDirectory()||st.isSymbolicLink())throw Error('unsafe');
    if(create)await fs.mkdir(dir,{recursive:true});
    const current=await info(dir);
    if(current && (!current.isDirectory()||current.isSymbolicLink()))throw Error('unsafe');
    return dir;
  }
  const file=(dir,row)=>path.join(dir,row.id+'.jpg');
  async function list() {
    try{
      const dir=await root();
      const items=await Promise.all(entries.map(async row=>{
        const {id,title,region,by,size,width,height}=row;
        const st=await info(file(dir,row));
        return {id,title,region,by,size,width,height,installed:plain(st)&&st.size===size,exists:!!st};
      }));
      return {ok:true,items};
    }catch{return {ok:false,error:'unsafe'};}
  }
  async function act(op,id,progress){
    if(typeof id!=='string'||!map.has(id))return {ok:false,error:'missing'};
    const row=map.get(id);
    if(op==='cancel') {
      const ticket=busy.get(id);
      if(!ticket?.ctrl)return {ok:false,error:'missing'};
      ticket.isUserAbort.aborted=true;ticket.ctrl.abort();return {ok:true};
    }
    if(busy.has(id))return {ok:false,error:'busy'};
    if(!['open','remove','install','source','license'].includes(op))return {ok:false,error:'missing'};
    busy.set(id,true);
    let temp,ticket;
    try{
      if(op==='source'||op==='license'){
        await external(op==='license'?LICENSE:row.page);
        return {ok:true};
      }
      const dir=await root(op==='install'),dest=file(dir,row);
      const st=await info(dest);
      if(st&&!plain(st))throw Error('unsafe');
      if(op==='remove'){
        if(st)await fs.unlink(dest);
        return {ok:true};
      }
      if(op==='open'){
        if(!st)throw Error('missing');
        if(st.size!==row.size)throw Error('badHash');
        const bytes=await fs.readFile(dest);
        verify(bytes,row);
        return {ok:true,data:Uint8Array.from(bytes)};
      }
      if(st && st.size===row.size) {
        try{verify(await fs.readFile(dest),row);return {ok:true,cached:true};}
        catch(e){if(e.message!=='badHash')throw e;}
      }
      ticket=task(row);
      busy.set(id,ticket);
      const res=await fast.downloadBuffer({
        url:row.url,ctrl:ticket.ctrl,maxBytes:row.size,connectMs:11000,stallMs:15000,
        headers:{Accept:'image/jpeg','User-Agent':`FuFumidi/${require('../package.json').version}`},
        onProgress:received=>{
          ticket.progress({received,total:row.size,host:origin});
          progress?.({hash:'scene:'+id,received,total:row.size,host:origin});
        }
      });
      if(!res.ok)throw Error('downloadError');
      verify(res.bytes,row);
      ticket.ctrl.signal.throwIfAborted();
      if(await root()!==dir)throw Error('unsafe');
      temp=path.join(dir,row.id+'-'+randomUUID()+'.part');
      await fs.writeFile(temp,res.bytes,{flag:'wx'});
      const latest=await info(dest);
      if(latest&&(!plain(latest)||!st||st.ino!==latest.ino||st.mtimeMs!==latest.mtimeMs))throw Error('unsafe');
      ticket.ctrl.signal.throwIfAborted();
      await fs.rename(temp,dest);temp=null;
      ticket.done();
      return {ok:true};
    }catch(e){
      if(ticket?.ctrl.signal.aborted){
        ticket.canceled();return {ok:false,error:'canceled'};
      }
      const error=['badHash','unsafe','missing'].includes(e.message)?e.message:(op==='install'?'downloadError':'io');
      ticket?.fail(error);
      return {ok:false,error};
    }finally{
      if(temp)await fs.unlink(temp).catch(()=>undefined);
      busy.delete(id);
    }
  }
  return {list,act};
}

function register({ipcMain,net,paths,registry,shell}){
  const api=createScenery({
    fast:require('./fast-download')({net,fs:require('node:fs'),path}),
    cache:()=>paths.cacheDir(),external:url=>shell.openExternal(url),
    task:r=>registry.start({domain:'rhythm',key:'scene:'+r.id,title:'Dot · '+r.title}),
  });
  ipcMain.handle('rhythm:scenes',()=>api.list());
  ipcMain.handle('rhythm:scene',(ev,op,id)=>{
    if(!ev.sender || ev.senderFrame!==ev.sender.mainFrame)return {ok:false,error:'unsafe'};
    return api.act(op,id,p=>{if(!ev.sender.isDestroyed())ev.sender.send('rhythm:progress',p);});
  });
}
module.exports={createScenery,register};
