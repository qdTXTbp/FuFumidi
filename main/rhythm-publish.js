'use strict';
// Optional integration with an already signed-in GitHub CLI. No credential is
// passed through IPC, printed to a log, written to a draft or requested by us.
const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {checkEntry,hash,releaseTag,isChart}=require('./rhythm-directory');
const {GH_REPO}=require('./download-source');
const {validateIndex}=require('./rhythm');

function findCli(){
  const paths=process.platform==='win32'?[path.join(process.env.ProgramFiles||'C:\\Program Files','GitHub CLI','gh.exe')]:
    ['/opt/homebrew/bin/gh','/usr/bin/gh','/usr/local/bin/gh'];
  const bin=paths.find(file=>path.isAbsolute(file)&&fs.existsSync(file));
  if(!bin)throw Error('noCli');
  return bin;
}
function gitHub(args,options={}){
  const exe=findCli();
  const env={};
  for(const k of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR','SystemRoot','LANG','XDG_CONFIG_HOME','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS']){
    if(process.env[k])env[k]=process.env[k];
  }
  Object.assign(env,{GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',GH_NO_EXTENSION_UPDATE_NOTIFIER:'1',GH_PAGER:'',NO_COLOR:'1'});
  return new Promise((resolve,reject)=>{
    const child=execFile(exe,args,{env,cwd:options.cwd||path.dirname(exe),windowsHide:true,shell:false,
      encoding:'utf8',maxBuffer:2*1024*1024,timeout:options.upload?20*60*1000:30000,signal:options.signal},(err,out,errors)=>{
      if(err){
        if(options.optional&&/\bHTTP 404\b/.test(errors))return resolve(null);
        return reject(Error(err.name==='AbortError'?'canceled':/login|authentication|HTTP 40[13]/i.test(errors)?'signIn':'hostingFailed'));
      }
      if(options.json)try{return resolve(JSON.parse(out));}catch{return reject(Error('hostingFailed'));}
      resolve(out.trim());
    });
    child.stdin?.on('error',()=>{});child.stdin?.end();
  });
}
function receiptState(info){
  if(info?.labels?.some(tag=>tag.name==='rhythm:changes-requested'))return 'changes';
  if(info?.labels?.some(tag=>tag.name==='rhythm:listed'))return 'listed';
  if(info?.state==='closed')return 'changes';
  return 'review';
}
function publicFiles(entry,raw){
  const needs=new Map([entry,...entry.parts||[]].map(x=>[x.hash,x.size]));
  if(!Array.isArray(raw)||needs.size!==raw.length||raw.length>129)throw Error('badCatalog');
  const files=[];
  for(const buf of raw){
    if(!(buf instanceof Uint8Array)||buf.length===0||buf.length>256*1024**2)throw Error('badCatalog');
    const key=hash(buf);
    if(needs.get(key)!==buf.length)throw Error('badHash');
    needs.delete(key);files.push({name:key,bytes:buf});
  }
  if(needs.size)throw Error('badCatalog');
  const main=files.find(f=>f.name===entry.hash).bytes;
  const header=Buffer.from(main.subarray(0,12)).toString('latin1');
  if(entry.kind==='midi'&&!/^(MThd|RIFF....RMID)/s.test(header))throw Error('badCatalog');
  const types={
    'image/jpeg':/^\xff\xd8\xff/,'image/png':/^\x89PNG\r\n\x1a\n/,'image/webp':/^RIFF....WEBP/s,
    'video/mp4':/^....ftyp/s,'video/webm':/^\x1aE\xdf\xa3/,
    'audio/wav':/^RIFF....WAVE/s,'audio/x-wav':/^RIFF....WAVE/s,'audio/mpeg':/^(ID3|\xff[\xe0-\xff])/
  };
  if(['background','sfx'].includes(entry.kind)&&!types[entry.mime]?.test(header))throw Error('badCatalog');
  if(entry.kind==='theme'||isChart(entry.kind)){
    let body;
    try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(main));}catch{throw Error('badCatalog');}
    if(entry.kind==='theme'){
      if(body.format!=='fu-theme'||body.theme?.author!==entry.author||body.theme?.name!==entry.title||
        body.theme?.license!==entry.license||body.theme?.id!==entry.id||body.theme?.version!==entry.version)throw Error('badCatalog');
    }else if(body.format!=='fu-level'||body.kind!==entry.kind||body.id!==entry.id||body.version!==entry.version||
      entry.lanes!==6||body.chart?.lanes!==6||body.chart.musicKey!==entry.musicKey||body.chart.title!==entry.title||body.chart.author!==entry.author||
      !Array.isArray(body.chart.variants)||body.chart.variants.some(v=>!v||Object.hasOwn(v,'lanes')&&v.lanes!==6)||
      entry.kind==='light'&&(body.midi!=null||body.assets?.length))throw Error('badCatalog');
  }
  return files;
}
function issueBody(entry){
  // JSON inside a fenced block, no mentions or user-controlled Markdown.
  return 'FuFumidi Community · v2\n\n~~~json\n'+JSON.stringify(entry).replaceAll('~','\\u007e').replaceAll('@','\\u0040')+'\n~~~';
}
async function publish(request,{gh=gitHub,approve,cache,signal}){
  let published=false;
  try{
    if(request?.confirmed!==true)throw Error('canceled');
    const entry=checkEntry(request.entry,validateIndex,{submission:true});
    const files=publicFiles(entry,request.files);
    const repo=entry.hosts[0].repo,tag=releaseTag(entry);
    if(entry.hosts.length!==1||entry.hosts[0].platform!=='github')throw Error('badCatalog');
    const total=files.reduce((n,f)=>n+f.bytes.length,0);
    if(signal?.aborted||!await approve({repo,tag,entry,total,count:files.length,language:request.language})||signal?.aborted)
      throw Error('canceled');
    const api=(resource,optional=false)=>gh(['api','--hostname','github.com',resource],{json:true,optional,signal});
    const user=await api('user');
    if(!user?.login||user.login.toLowerCase()!==repo.split('/')[0].toLowerCase())throw Error('ownerOnly');
    const project=await api('repos/'+repo);
    if(!project?.permissions?.push||project.private!==false||project.archived||
      project.full_name?.toLowerCase()!==repo.toLowerCase())throw Error('ownerOnly');
    const release=()=>api('repos/'+repo+'/releases/tags/'+tag,true);
    let remote=await release();
    if(!remote&&!request.reviewOnly){
      const root=cache();
      await fs.promises.mkdir(root,{recursive:true});
      const dir=await fs.promises.mkdtemp(path.join(root,'submission-'));
      const own=[];
      try{
        for(const file of files){
          if(signal?.aborted)throw Error('canceled');
          const dest=path.join(dir,file.name);
          const f=await fs.promises.open(dest,'wx',0o600);
          own.push(dest);
          try{await f.writeFile(file.bytes);}finally{await f.close();}
        }
        await gh(['release','create',tag,'--repo',repo,'--latest=false','--title','FuFumidi · '+entry.title,
          '--notes','FuFumidi · '+entry.kind+' · '+entry.license+' · SHA-256 '+entry.hash,'--',...files.map(n=>n.name)],
          {cwd:dir,upload:true,signal});
        remote=await release();
      }finally{
        for(const dest of own)await fs.promises.unlink(dest).catch(()=>undefined);
        await fs.promises.rmdir(dir).catch(()=>undefined);
      }
    }
    if(!remote||remote.draft||remote.tag_name!==tag||!Array.isArray(remote.assets)||remote.assets.length!==files.length||
      !files.every(file=>remote.assets.some(a=>a.name===file.name&&a.size===file.bytes.length&&a.digest==='sha256:'+file.name)))
      throw Error('versionConflict');
    published=true;
    const ticket='[Rhythm] '+tag+' '+entry.hash.slice(0,12);
    // A retry after losing the response must not create a second review.
    const search=await api('search/issues?q='+encodeURIComponent('repo:'+GH_REPO+' author:'+user.login+' is:issue in:title "'+entry.hash.slice(0,12)+'"'));
    const prior=search.items?.find(x=>x.title===ticket&&x.user?.login===user.login);
    if(prior)return {ok:true,published,issue:prior.number,state:receiptState(prior)};
    const link=await gh(['issue','create','--repo',GH_REPO,'--title',ticket,'--body',issueBody(entry)],{signal});
    const m=/^https:\/\/github\.com\/qdTXTbp\/FuFumidi\/issues\/(\d+)$/i.exec(link);
    if(!m)throw Error('hostingFailed');
    return {ok:true,published,issue:Number(m[1]),state:'review'};
  }catch(e){
    const reason=signal?.aborted?'canceled':e?.message;
    return {ok:false,published,error:['canceled','noCli','signIn','ownerOnly','badHash','badCatalog','versionConflict'].includes(reason)?reason:'hostingFailed'};
  }
}
const confirmStrings={
  zh:['公开上传作品','将在你的公开仓库创建发布和标签，并向社区提交审核清单。','文件','确认公开','取消'],
  en:['Publish publicly','Create a release and tag in your public repository and submit the manifest for review.','Files','Publish','Cancel'],
  ja:['作品を公開','公開リポジトリにリリースとタグを作成し、審査用の情報を送信します。','ファイル','公開','キャンセル']
};
function register({ipcMain,dialog,BrowserWindow,cache}){
  let active=null;
  ipcMain.handle('rhythm:bundle',async(event,payload)=>{
    try{
      const entry=checkEntry(payload?.entry,validateIndex,{submission:true});
      const files=publicFiles(entry,payload.files);
      const {canceled,filePath}=await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender),{
        defaultPath:releaseTag(entry)+'.zip',filters:[{name:'ZIP',extensions:['zip']}]
      });
      if(canceled||!filePath)return {ok:false,canceled:true};
      const items=files.map(f=>({name:f.name,bytes:Buffer.from(f.bytes.buffer,f.bytes.byteOffset,f.bytes.byteLength)}));
      items.push({name:'manifest.json',bytes:Buffer.from(JSON.stringify(entry))});
      const size=await require('./export-archive').writeVerifiedZip(filePath,items);
      return {ok:true,size};
    }catch{return {ok:false,error:'saveFailed'};}
  });
  ipcMain.handle('rhythm:publish',async(event,payload)=>{
    if(active)return {ok:false,error:'busy'};
    const sender=event.sender;
    const window=BrowserWindow.fromWebContents(sender);
    if(!window||sender.mainFrame!==event.senderFrame)return {ok:false,error:'canceled'};
    const controller=new AbortController(),abort=()=>controller.abort();
    active={sender,abort};
    sender.once('destroyed',abort);
    try{
      return await publish(payload,{cache,signal:controller.signal,approve:async({repo,tag,entry,count,total,language})=>{
        const [title,message,files,yes,no]=confirmStrings[language==='ja'?'ja':language==='en'?'en':'zh'];
        const detail=[entry.title,entry.author+' · '+entry.license,'GitHub · '+repo+' / '+tag,files+' · '+count+' · '+total+' B','→ '+GH_REPO+' / Issues'].join('\n');
        const result=await dialog.showMessageBox(window,{title,message,detail,type:'question',buttons:[no,yes],defaultId:0,cancelId:0});
        return !sender.isDestroyed()&&result.response===1;
      }});
    }finally{sender.removeListener('destroyed',abort);active=null;}
  });
  ipcMain.handle('rhythm:receipt',async(_,issue)=>{
    if(!Number.isSafeInteger(issue)||issue<1)return {ok:false,error:'badCatalog'};
    try{
      const result=await gitHub(['api','--hostname','github.com','repos/'+GH_REPO+'/issues/'+issue],{json:true});
      if(!result?.title?.startsWith('[Rhythm] '))throw Error('badCatalog');
      return {ok:true,state:receiptState(result)};
    }catch{return {ok:false,error:'hostingFailed'};}
  });
  return sender=>{if(!active||active.sender!==sender)return false;active.abort();return true;};
}
module.exports={register,publish,receiptState,publicFiles};
