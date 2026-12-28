'use strict';

const fs=require('node:fs');
const path=require('node:path');
const { randomUUID }=require('node:crypto');
const runtime=require('./dialogue-runtime');
const audio=require('./dialogue-audio');
const { saveDefaultPath }=require('./export-dir');

function register({ ipcMain, app, dialog, BrowserWindow, modelsDir, engineDir, paths, sha256File,
  detect, getVoice, config, start=runtime.createWorker }) {
  // Files and in-flight operations belong to the window that requested them.
  const sessions=new Map();
  // Keep native prompts attached to the requesting editor, including when
  // another window is in front or the workbench is in focus mode.
  function prompt(s,method,options) {
    const parent=BrowserWindow?.fromWebContents(s.owner);
    return parent ? dialog[method](parent,options) : dialog[method](options);
  }
  let active=null;
  function stop(s) {
    clearTimeout(s.timer);
    if (s.job) s.job.canceled=true;
    if (s.worker) {
      s.worker.cancel();
      s.worker=null;
    }
    s.signature='';
  }
  function dispose(s) {
    if (s.closed) return;
    s.closed=true;
    sessions.delete(s.owner);
    stop(s);
    s.refs.clear();
    s.takes.clear();
    if (s.directory) {
      const dir=s.directory;
      // This exact private directory was allocated by mkdtemp, never by IPC.
      fs.promises.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150}).catch(()=>{});
    }
  }
  app.on('before-quit',()=>{for (const s of sessions.values()) dispose(s);});
  function session(owner) {
    if (sessions.has(owner)) return sessions.get(owner);
    const s={owner,refs:new Map(),takes:new Map(),verified:new Map(),closed:false};
    sessions.set(owner,s);
    owner.once('destroyed',()=>dispose(s));
    owner.on('did-start-navigation',(_e,_url,same,main)=>{ if (!same && main) dispose(s); });
    return s;
  }
  function handle(name,fn) {
    ipcMain.handle('dialogue:'+name,async({sender},arg)=>{
      try { return await fn(session(sender),arg); }
      catch(error){ return error?.canceled ? {canceled:true} : {error:error?.code?'读取文件失败':String(error.message||'操作失败')}; }
    });
  }
  function remember(s,clip,lang='',text='',voice='') {
    for (const [,item] of s.refs) {
      if (item.clip.file===clip.file && item.clip.stamp===clip.stamp && item.voice===voice && item.info.text===text)
        return item.info;
    }
    const key=randomUUID();
    const info={key,language:lang,text,name:path.basename(clip.file),durationMs:clip.durationMs};
    s.refs.set(key,{info,clip,voice});
    if (s.refs.size>2048) s.refs.delete(s.refs.keys().next().value);
    return info;
  }
  handle('refs',(s,key)=>({
    items:runtime.references(getVoice(key),config,(clip,lang,text)=>remember(s,clip,lang,text,key)),
  }));
  handle('pick',async s=>{
    const result=await prompt(s,'showOpenDialog',{title:'选择参考音',properties:['openFile'],
      filters:[{name:'WAV',extensions:['wav']}]});
    if (s.closed || result.canceled || !result.filePaths[0]) return {canceled:true};
    const file=result.filePaths[0];
    if (path.extname(file).toLowerCase()!=='.wav') throw Error('参考音需为 3 至 10 秒 WAV');
    return {item:remember(s,audio.inspect(file,true))};
  });
  handle('listen',async(s,key)=>({bytes:await audio.readClip(s.refs.get(key)?.clip || s.takes.get(key))}));
  handle('cancel',s=>{stop(s);return {ok:true};});
  handle('drop',async(s,keys)=>{
    if (!Array.isArray(keys)) return {ok:false};
    for (const key of keys.slice(0,500)) {
      const clip=s.takes.get(key);
      if (!clip || s.saving?.has(key)) continue;
      s.takes.delete(key);
      await fs.promises.unlink(clip.file).catch(()=>{});
    }
    return {ok:true};
  });
  handle('save',async(s,req)=>{
    if (s.saving) throw Error('正在导出');
    if (!Array.isArray(req?.keys) || !req.keys.length || req.keys.length>100) throw Error('请选择已合成的台词');
    const clips=req.keys.map(key=>s.takes.get(key));
    if (clips.some(c=>!c)) throw Error('请选择已合成的台词');
    s.saving=new Set(req.keys);
    try {
      let dest;
      if (req.insert===true) {
        const dir=paths.at('studio','dialogue');
        await fs.promises.mkdir(dir,{recursive:true});
        dest=path.join(dir,'Dialogue-'+Date.now()+'-'+randomUUID().slice(0,8)+'.wav');
      } else {
        const result=await prompt(s,'showSaveDialog',{title:'保存 WAV',defaultPath:saveDefaultPath(app,path,'Dialogue.wav'),
          filters:[{name:'WAV',extensions:['wav']}]});
        if (result.canceled || !result.filePath) return {canceled:true};
        dest=result.filePath;
        if (fs.existsSync(dest)) {
          const file=fs.realpathSync(dest);
          if ([...s.refs.values()].some(r=>fs.realpathSync(r.clip.file)===file) ||
              [...s.takes.values()].some(c=>fs.realpathSync(c.file)===file)) throw Error('请另选保存位置');
        }
      }
      return await audio.save(clips,req.gapMs,dest,req.insert!==true,()=>{
        if (s.closed) throw Object.assign(Error('已取消'),{canceled:true});
      });
    } finally { s.saving=null; }
  });
  handle('run',async(s,req)=>{
    if (active) throw Error('正在合成台词');
    const payload=runtime.prepare(req);
    const reference=s.refs.get(req.reference);
    if (!reference || (reference.voice && reference.voice!==req.voice) ||
      audio.fileKey(reference.clip.file)!==reference.clip.stamp) throw Error('请重新选择参考音');
    const rt=runtime.detectRuntime(detect(),modelsDir());
    if (!rt) throw Error('未连接语音引擎');
    const role=req.voice ? getVoice(req.voice) : null;
    if (req.voice && !role) throw Error('请刷新角色列表');
    const files=runtime.profileFiles(rt.base,modelsDir(),req.version,role);
    if (!files) throw Error('请先补齐模型文件');
    const {checks,...profile}=files;
    const items=[], job={canceled:false};
    const signal=()=>{
      if (s.closed || job.canceled || s.owner.isDestroyed()) throw Object.assign(Error('已取消'),{canceled:true});
    };
    const send=(phase,index,item)=>{
      signal();
      s.owner.send('dialogue:progress',{phase,index,total:payload.lines.length,item});
    };
    const identity=[rt.exe, runtime.inside(rt.base,'GPT_SoVITS/TTS_infer_pack/TTS.py'),
      runtime.inside(rt.base,'tools/checkpoint_safety.py')].map(p=>p+':'+audio.fileKey(p)).join('|');
    const signature=JSON.stringify([identity,profile,[profile.gpt,profile.sovits,profile.base,profile.vocoder,
      profile.speaker,path.join(profile.bert,'pytorch_model.bin'),path.join(profile.hubert,'pytorch_model.bin')]
      .filter(Boolean).map(audio.fileKey)]);
    // At most one warm GPU process per app. Do not reuse a session after a
    // role switch or replacing a checkpoint at the same location.
    for (const other of sessions.values()) if (other.worker && (other!==s || signature!==s.signature || other.worker.stopped)) stop(other);
    active=s;
    s.job=job;
    clearTimeout(s.timer);
    try {
      if (s.trusted!==identity) {
        send('confirming',0);
        const answer=await prompt(s,'showMessageBox',{type:'question',title:'GPT-SoVITS Fabric',
          message:'是否信任并启动此本机语音引擎？',detail:rt.base+'\n\n只在本次会话中授权。请仅使用可信来源的引擎与权重。',
          buttons:['信任并启动','取消'],defaultId:1,cancelId:1,noLink:true});
        signal();
        if (answer.response!==0) return {canceled:true};
        s.trusted=identity;
      }
      send('loading',0);
      for (const check of checks) {
        const stamp=audio.fileKey(check.file)+':'+check.sha256;
        if (s.verified.get(check.file)===stamp) continue;
        if (String(await sha256File(check.file)).toLowerCase()!==check.sha256 ||
            audio.fileKey(check.file)+':'+check.sha256!==stamp) throw Error('文件校验失败，请修复模型');
        s.verified.set(check.file,stamp);
        signal();
      }
      s.directory ||= fs.mkdtempSync(path.join(paths.tempDir(),'dialogue-'));
      if (!s.worker) {
        s.worker=start(rt,path.join(engineDir(),'engine_dialogue.py'),{...profile,directory:s.directory,device:rt.device});
        s.signature=signature;
      }
      const names=payload.lines.map(()=>randomUUID().replace(/-/g,'')+'.wav');
      const request={ ...payload,reference:reference.clip.file,
        lines:payload.lines.map((l,i)=>({text:l.text,name:names[i]})) };
      await s.worker.run(request,(phase,index)=>{
        signal();
        if (phase!=='ready') return send(phase,index);
        const clip=audio.inspect(path.join(s.directory,names[index]));
        const item={id:payload.lines[index].id,key:randomUUID(),durationMs:clip.durationMs};
        s.takes.set(item.key,clip);
        items.push(item);
        send(phase,index,item);
      });
      signal();
      return {items};
    } catch(e) {
      const canceled=job.canceled || e?.canceled;
      stop(s);
      return canceled?{items,canceled:true}:{items,error:e?.code?'合成失败':String(e.message||'合成失败')};
    } finally {
      active=null;
      s.job=null;
      if (s.worker) { s.timer=setTimeout(()=>stop(s),120000); s.timer.unref(); }
    }
  });
}

module.exports={ register };
