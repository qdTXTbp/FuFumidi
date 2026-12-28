'use strict';
// Selection is separate from legacy previewCleanup. The renderer can ask for
// category IDs only. Directory names, exact file snapshots, expiry, and the
// final destructive action are all owned by the main process.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const pfs = fs.promises;
const DIR = Object.freeze({
  models: 'models', soundfonts: 'soundfonts', voicebanks: 'voicebanks',
  diffsinger: 'diffsinger', diffsingerVoicebanks: 'diffsinger-voicebanks',
  gpuEnhancements: 'gpu-enhancements', hfModels: 'cache/huggingface',
  cache: 'cache', temp: 'temp', autosave: 'temp/autosave', logs: 'logs', midi: 'midi',
});
const QUICK = ['cache', 'temp', 'logs'];
const cacheFolders = new Set(['pip','numba','matplotlib','torch_extensions','torchinductor',
  'triton','plugin-catalog','wallpaper-thumbs','msst_autocfg']);
const tempFolders = new Set(['fufumidi-score-png','fufumidi-score-pdf','fufumidi','fufumidi-gpu-extract']);
const temporary = /^(?:score-\d+\.png|page-\d+\.png|ustx_(?:import|export)_\d+_\d+\.json)$/i;
const excluded = /^(?:fufumidi-update|updat(?:er?|es|ing)[-.]|\.fufumidi-|\.fu-stage-|engine-pause)|\.(?:part|inprogress|lock|fufumidi)$/i;
const noTrash = /^(?:token|stored_tokens|password|credentials?|\.env|auth\.json|settings\.json)$/i;
const stale = code => Object.assign(Error(code),{code});
const same = (a,b) => !path.relative(a,b);
const exact = p => path.isAbsolute(p) && same(p,path.resolve(p));
const stamp = st => [st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(':');
const age = 24*60*60*1000;
function dirOK(dir) {
  try {
    const s=fs.lstatSync(dir);
    return s.isDirectory() && !s.isSymbolicLink() && same(dir,fs.realpathSync.native(dir));
  } catch { return false; }
}
function verify(root,area) {
  if(!root || !area || !Object.hasOwn(DIR,area.id) || !area.dir || !exact(root) ||
    same(path.parse(root).root,root) || !exact(area.dir) || !same(path.join(root,DIR[area.id]),area.dir) ||
    !dirOK(root) || !dirOK(area.dir))throw stale('LOCATION');
  // A symlink pointing back into the root is still not an acceptable ancestor.
  let cur=root;
  for(const part of DIR[area.id].split('/')){
    cur=path.join(cur,part);
    if(!dirOK(cur))throw stale('LOCATION');
  }
}
function blocked(id,relative) {
  const [first]=relative.split(path.sep).map(v=>v.toLowerCase());
  if(id==='temp' && (first==='autosave'||first.startsWith('fufumidi-update')||first==='updates'||
    first.startsWith('app-update')||first.endsWith('.flag')))return true;
  if(id==='cache' && ['huggingface','chromium','fufumidi_pause.flag'].includes(first))return true;
  return false;
}
function oneClick(id,relative,st,cutoff){
  const [first]=relative.split(path.sep).map(v=>v.toLowerCase());
  if(id==='cache')return cacheFolders.has(first) && st.mtimeMs<cutoff+age-5*60*1000;
  if(st.mtimeMs>=cutoff)return false;
  if(id==='temp')return tempFolders.has(first)&&temporary.test(path.basename(relative));
  return id==='logs'&&/^main\.log\.\d+$/.test(relative);
}
function listIds(request) {
  if(request?.quick===true && request.ids===undefined)return QUICK.slice();
  if(request?.quick!==false || !Array.isArray(request.ids)||!request.ids.length||request.ids.length>Object.keys(DIR).length||
    request.ids.some(id=>typeof id!=='string'||!Object.hasOwn(DIR,id))||new Set(request.ids).size!==request.ids.length)
    throw stale('INVALID');
  return request.ids.slice();
}
async function scan(area,quick,expired) {
  const {id,dir}=area;
  const items=[];
  const stack=[['',0]];
  let skipped=0,bytes=0,seen=0;
  const cutoff=Date.now()-age;
  const recycle=!quick&&id!=='logs';
  while(stack.length){
    const [rel,depth]=stack.pop();
    const folder=path.join(dir,rel);
    if(!dirOK(folder)||depth>32)throw stale('LOCATION');
    const entries=await pfs.readdir(folder,{withFileTypes:true});
    for(let at=0;at<entries.length;at+=32){
      if(expired())throw stale('BUSY');
      const batch=entries.slice(at,at+32);
      await Promise.all(batch.map(async ent=>{
        const file=path.join(folder,ent.name),relative=path.join(rel,ent.name);
        if(blocked(id,relative))return;
        if(++seen>350000)throw stale('MANY');
        if(ent.isSymbolicLink()||excluded.test(ent.name)||noTrash.test(ent.name)){skipped++;return;}
        if(ent.isDirectory()){
          if(!quick||rel||id==='cache'&&cacheFolders.has(ent.name.toLowerCase())||
            id==='temp'&&tempFolders.has(ent.name.toLowerCase()))stack.push([relative,depth+1]);
          return;
        }
        if(!ent.isFile()){skipped++;return;}
        if(id==='midi'&&!/\.(mid|midi|kar|rmi)$/i.test(ent.name)){skipped++;return;}
        if(id==='logs'&&(!/^main\.log(?:\.\d+)?$/.test(relative)||relative==='main.log'))return;
        const st=await pfs.lstat(file);
        if(!st.isFile()||st.nlink!==1){skipped++;return;}
        if(quick && !oneClick(id,relative,st,cutoff))return;
        items.push({file,relative,stamp:stamp(st),bytes:st.size,mtime:st.mtimeMs});
      }));
    }
  }
  if(id==='logs'&&quick){
    // Always retain the newest rotated logs, even if all of them are old.
    items.sort((a,b)=>b.mtime-a.mtime);
    items.splice(0,5);
  }
  items.sort((a,b)=>a.relative<b.relative?-1:a.relative>b.relative?1:0);
  for(const item of items)bytes+=item.bytes;
  return {id,dir,recycle,items,bytes,files:items.length,skipped};
}
const summarize = row => ({id:row.id,bytes:row.bytes,files:row.files,skipped:row.skipped,recycle:row.recycle,
  sample:row.items.slice(0,4).map(f=>f.relative)});
function unchanged(item) {
  try {
    const s=fs.lstatSync(item.file);
    return s.isFile()&&s.nlink===1&&stamp(s)===item.stamp&&dirOK(path.dirname(item.file));
  }catch{return false;}
}
function moveBack(moved,root){
  let failures=0;
  for(let i=moved.length-1;i>=0;i--){
    const {from,to}=moved[i];
    try {
      if(fs.existsSync(from)||!dirOK(path.dirname(from))||!dirOK(path.dirname(to)))throw stale('CHANGED');
      fs.renameSync(to,from);
    }catch{failures++;}
  }
  removeEmpty(root);
  return failures;
}
function removeEmpty(root) {
  try{
    if(!dirOK(root))return;
    for(const e of fs.readdirSync(root,{withFileTypes:true})){
      if(e.isDirectory()&&!e.isSymbolicLink())removeEmpty(path.join(root,e.name));
    }
    fs.rmdirSync(root);
  }catch{/* Never recursively remove anything, especially after a failed rollback. */}
}
function fail(code){return {ok:false,code,freedBytes:0,trashedBytes:0,removed:[],skipped:0};}
function registerSelection({ipcMain,areas,root,busy=()=>false,retire,confirm,trash,language,labels,clearWeb,forgetSongs}) {
  const pending=new WeakMap(),issued=new WeakMap();
  let running=false;
  const allowed=({sender,senderFrame})=>sender&&!sender.isDestroyed()&&sender.mainFrame===senderFrame;
  function problem(error) {
    return fail(['INVALID','BUSY','LOCATION','MANY','STALE','CHANGED','CANCEL','TRASH','RESTORE'].includes(error?.code)?error.code:'IO');
  }
  ipcMain.handle('storage:review',async(event,request)=>{
    if(!allowed(event))return fail('INVALID');
    const {sender}=event;
    const token=randomUUID();
    issued.set(sender,token);pending.delete(sender);
    const expired=()=>running||busy()||sender.isDestroyed()||issued.get(sender)!==token;
    try{
      const ids=listIds(request);
      if(expired())return fail('BUSY');
      const current=areas(),base=root(),rows=[];
      for(const id of ids){
        const area=current.find(item=>item.id===id);
        verify(base,area);
        const row=await scan(area,!!request.quick,expired);
        if(id==='cache'&&clearWeb)row.web=true;
        rows.push(row);
      }
      if(expired())return fail('BUSY');
      const totalBytes=rows.reduce((n,row)=>n+row.bytes,0);
      const files=rows.reduce((n,row)=>n+row.files,0);
      const web=rows.some(r=>r.web);
      if(files||web)pending.set(sender,{rows,token,base,quick:request.quick,expires:Date.now()+300000});
      return {ok:true,token,files,web,totalBytes,rows:rows.map(summarize),confirm:rows.some(row=>row.recycle&&row.files)};
    }catch(e){return problem(e);}
  });

  ipcMain.handle('storage:applySelection',async(event,request)=>{
    if(!allowed(event))return fail('INVALID');
    const {sender}=event;
    const plan=pending.get(sender);
    if(!plan||!request||request.token!==plan.token||request.quick!==plan.quick||Date.now()>=plan.expires)return fail('STALE');
    pending.delete(sender);
    if(running||busy())return fail('BUSY');
    running=true;
    const {rows,base}=plan;
    const result={ok:true,freedBytes:0,trashedBytes:0,removed:[],skipped:0,midiPaths:[]};
    const important=rows.filter(row=>row.recycle&&row.files);
    const guard=()=>{
      if(busy()||sender.isDestroyed())throw stale('BUSY');
      if(!same(root(),base)||issued.get(sender)!==plan.token||plan.expires<=Date.now())throw stale('STALE');
    };
    const validate=()=>{
      guard();
      const current=areas();
      for(const row of rows){
        const area=current.find(a=>a.id===row.id);
        verify(base,area);
        if(!same(row.dir,area.dir))throw stale('LOCATION');
      }
    };
    try{
      validate();
      if(important.length){
        // The OS dialog belongs to main. Renderer flags alone cannot opt into
        // recycling any asset, project, MIDI, or unclassified temporary file.
        if(request.confirmed!==true||typeof confirm!=='function'||typeof trash!=='function')return fail('INVALID');
        const approved=await confirm(sender,important.map(r=>({...summarize(r),label:labels[r.id]?.label||r.id,dir:r.dir})),language?.());
        if(!approved)return fail('CANCEL');
        validate();
        try{await retire?.();}catch{return fail('BUSY');}
        validate();
        const moved=[];
        const staging=await pfs.mkdtemp(path.join(base,'FuFumidi-Recycle-'));
        const ready=new Set();
        try{
          for(const row of important){
            for(const item of row.items){
              if(moved.length%64===0){await new Promise(res=>setImmediate(res));validate();}
              if(!unchanged(item))throw stale('CHANGED');
              const dest=path.join(staging,DIR[row.id],item.relative),dir=path.dirname(dest);
              if(!ready.has(dir)){fs.mkdirSync(dir,{recursive:true});ready.add(dir);}
              if(!dirOK(dir)||fs.existsSync(dest))throw stale('CHANGED');
              // Same local data root, so this is a rename. On a sharing
              // violation we can return all prior files to their own names.
              fs.renameSync(item.file,dest);
              moved.push({from:item.file,to:dest});
            }
          }
          validate();
          if(!dirOK(staging))throw stale('LOCATION');
          try{await trash(staging);}catch{throw stale('TRASH');}
        }catch(error){
          const failures=moveBack(moved,staging);
          if(failures)return {...fail('RESTORE'),recovery:staging,skipped:failures};
          throw error;
        }
        for(const row of important){
          result.trashedBytes+=row.bytes;
          result.removed.push({id:row.id,bytes:row.bytes,files:row.files,recycle:true});
          if(row.id==='midi')result.midiPaths=row.items.map(v=>v.file);
          // Empty accelerator/voice directories can otherwise still be
          // detected as installed. Only remove empty, ordinary child dirs.
          const dirs=new Set();
          for(const item of row.items){
            let folder=path.dirname(item.file);
            while(!same(folder,row.dir)&&!dirs.has(folder)){
              dirs.add(folder);
              const parent=path.dirname(folder);
              if(parent===folder)break;
              folder=parent;
            }
          }
          for(const folder of [...dirs].sort((a,b)=>b.length-a.length)){
            try{if(dirOK(folder))await pfs.rmdir(folder);}catch{/* Contains a file outside the plan or is in use. */}
          }
        }
      }
      if(result.midiPaths.length&&forgetSongs){
        try{result.songIds=await forgetSongs(result.midiPaths);}
        catch{result.ok=false;result.code='INDEX';}
      }
      for(const row of rows.filter(r=>!r.recycle&&r.files)){
        const done={id:row.id,bytes:0,files:0,recycle:false};
        for(let i=0;i<row.items.length;i++){
          if(i%32===0){await new Promise(res=>setImmediate(res));validate();}
          const item=row.items[i];
          if(!unchanged(item)){result.skipped++;continue;}
          try{
            fs.unlinkSync(item.file);
            done.bytes+=item.bytes;done.files++;
            result.freedBytes+=item.bytes;
          }catch{result.skipped++;}
        }
        if(done.files)result.removed.push(done);
      }
      if(clearWeb&&rows.some(r=>r.web)){
        guard();
        try{result.webBytes=await clearWeb();result.freedBytes+=result.webBytes;}
        catch{result.skipped++;}
      }
      if(result.skipped)result.ok=false;
      return result;
    }catch(e){return {...result,ok:false,code:problem(e).code};}
    finally{running=false;}
  });
  return () => running;
}

function nativeConfirmation(dialog,BrowserWindow){
  return async(sender,rows,lang)=>{
    const window=BrowserWindow.fromWebContents(sender);
    if(!window)return false;
    const destructive=rows.some(row=>['midi','autosave'].includes(row.id));
    const copy={
      zh:['再次确认清理','工程或曲库可能只有这一份。请先备份。','移走模型、声库或运行文件后，相关功能可能需要重新下载或导入。','这些文件将移到系统回收站。回收站清空后无法恢复。','取消','确认移到回收站','个文件'],
      en:['Confirm cleanup','Back up projects and library songs first. These may be the only copies.','Models, voices and runtimes may have to be downloaded or imported again.','Files go to the system Recycle Bin. Emptying it is irreversible.','Cancel','Move to Recycle Bin','files'],
      ja:['削除の再確認','プロジェクトや曲の唯一のコピーかもしれません。先にバックアップしてください。','モデルや音源、実行環境は再ダウンロードまたは再導入が必要になります。','システムのごみ箱に移動します。ごみ箱を空にすると復元できません。','キャンセル','ごみ箱へ移動','ファイル']
    };
    const c=copy[lang==='ja'||lang==='en'?lang:'zh'];
    const detail=rows.map(row=>[c===copy.zh?row.label:row.id,row.files+' '+c[6],(row.bytes/1048576).toFixed(1)+' MiB',row.dir].join('  ·  ')).join('\n');
    const answer=await dialog.showMessageBox(window,{type:'warning',buttons:[c[4],c[5]],title:c[0],
      message:destructive?c[1]:c[2],detail:c[3]+'\n\n'+detail,cancelId:0,defaultId:0,noLink:true});
    return answer.response===1&&!sender.isDestroyed();
  };
}
module.exports={registerSelection,nativeConfirmation,DIR};
