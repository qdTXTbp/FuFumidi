'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DEFAULT_MAX_ENTRIES, DEFAULT_MAX_TOTAL_BYTES } = require('./zip-safe');
const { compatible, modelFile, readConfig } = require('./singing-resources');

const invalid = '配置或模型权重缺失，请修复后再使用。';
const changed = '目录已变化，请重新选择';
const allowed = /\.(?:onnx(?:\.data)?|data|emb|yaml|yml|txt|json|ini|dic|dict|tsv|csv|pdf|md|png|jpe?g|webp|bin)$/i;
const terms = /^(?:license|licence|copying|notice|terms(?:_of_use)?)(?:[.-].*)?$/i;
const rootTitle = '选择已解包的 OpenUtau 目录';

function directory(dir) {
  try {
    const st=fs.lstatSync(dir);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch { return false; }
}
function children(dir) {
  if (!directory(dir)) return [];
  const rows=fs.readdirSync(dir,{withFileTypes:true});
  if(rows.length>DEFAULT_MAX_ENTRIES) throw Error('文件数量超出限制');
  return rows.filter(d=>d.isDirectory()&&!d.isSymbolicLink()&&!d.name.startsWith('.'))
    .map(d=>path.join(dir,d.name));
}

// Enumerate only the explicitly selected bank or dependency. Links and
// external paths are never followed. The same limits apply to the combined
// singer + vocoder as in the archive importer.
function filesOf(base,limits={entries:0,bytes:0}) {
  if (!directory(base)) throw Error(changed);
  const files=[];
  function scan(dir,level) {
    if(level>12) throw Error('目录层级过深');
    for(const item of fs.readdirSync(dir,{withFileTypes:true})) {
      if(++limits.entries>DEFAULT_MAX_ENTRIES) throw Error('文件数量超出限制');
      const file=path.join(dir,item.name);
      const stat=fs.lstatSync(file);
      if(stat.isSymbolicLink()) throw Error('声库目录不能包含链接');
      if(item.name.startsWith('.')) continue;
      if(stat.isDirectory()) scan(file,level+1);
      else if(stat.isFile() && (allowed.test(item.name)||/^(?:license|licence|copying|notice)$/i.test(item.name))){
        limits.bytes+=stat.size;
        if(limits.bytes>DEFAULT_MAX_TOTAL_BYTES) throw Error('文件大小超出限制');
        files.push({ source:file,rel:path.relative(base,file),size:stat.size });
      }
    }
  }
  scan(base,0);
  return files;
}

function metadata(dir,config) {
  const file=path.join(dir,config);
  if(!fs.existsSync(file)||fs.lstatSync(file).isSymbolicLink()) return null;
  const parsed=readConfig(file);
  if(!parsed)return null;
  for (const key of ['acoustic','linguistic','dur','pitch','variance','model','phonemes','languages']) {
    const value=parsed[key];
    if(typeof value==='string' && (/[:\0]/.test(value)||/^(?:\/|\\)/.test(value)||value.split(/[\\/]/).includes('..'))) return null;
  }
  return parsed;
}
function weight(dir,config,key) {
  const file=config?.[key];
  return typeof file==='string' && !!modelFile(dir,'dsconfig.yaml',1,{model:file});
}
function inspectVoice(dir) {
  const cfg=metadata(dir,'dsconfig.yaml');
  const durDir=path.join(dir,'dsdur');
  const dur=directory(durDir)&&metadata(durDir,'dsconfig.yaml');
  return { cfg, acoustic:weight(dir,cfg,'acoustic'), duration:weight(durDir,dur,'dur')&&weight(durDir,dur,'linguistic') };
}
function inspectVocoder(dir) {
  const cfg=directory(dir)&&metadata(dir,'vocoder.yaml');
  return cfg && modelFile(dir,'vocoder.yaml',1,cfg) ? cfg : null;
}
function approvedPicker(root) {
  if(!directory(root)) throw Error(changed);
  const deps=[];
  for(const folder of ['Dependencies','Dependency']) {
    const dir=path.join(root,folder);
    // Only individual dependency folders can be selected. Never copy a shared
    // Dependencies root with unrelated models into a singer.
    for(const sub of children(dir)) {
      const cfg=inspectVocoder(sub);
      if(cfg) deps.push({dir:sub,name:path.basename(sub),cfg});
    }
  }
  const singers=children(path.join(root,'Singers')).filter(dir=>fs.existsSync(path.join(dir,'dsconfig.yaml')));
  return singers.map(dir=>{
    const {cfg,acoustic,duration}=inspectVoice(dir);
    const builtIn=path.join(dir,'dsvocoder');
    const internal=inspectVocoder(builtIn);
    const attached=directory(builtIn)&&fs.existsSync(path.join(builtIn,'vocoder.yaml'));
    const candidates=attached?(internal?[{dir:builtIn,name:internal.name||'dsvocoder',cfg:internal,internal:true}]:[]):deps;
    const choices=candidates.filter(v=>cfg && compatible(cfg,v.cfg)).map(v=>({
      ...v,matched:!!(v.internal||cfg.vocoder && [v.name,v.cfg.name].includes(cfg.vocoder)),
      rate:v.cfg.sample_rate||44100,
    })).sort((a,b)=>Number(b.matched)-Number(a.matched));
    return {dir,name:path.basename(dir),acoustic,duration,choices,
      required:typeof cfg?.vocoder==='string'?cfg.vocoder:'',
      license:fs.readdirSync(dir).find(n=>terms.test(n)) || ''};
  });
}

async function install(selected,choice,destination,summary) {
  if(!selected.acoustic||!selected.duration||!choice)throw Error(invalid);
  const limits={entries:0,bytes:0};
  const bank=filesOf(selected.dir,limits);
  const dependency=choice.internal?[]:filesOf(choice.dir,limits);
  fs.mkdirSync(destination,{recursive:true});
  const stage=fs.mkdtempSync(path.join(destination,'.openutau-'));
  try {
    for(const {source,rel,size} of bank.concat(dependency.map(file=>({...file,rel:path.join('dsvocoder',file.rel)})))) {
      const out=path.join(stage,rel);
      if(fs.lstatSync(source).isSymbolicLink()||fs.statSync(source).size!==size)throw Error(changed);
      await fs.promises.mkdir(path.dirname(out),{recursive:true});
      await fs.promises.copyFile(source,out,fs.constants.COPYFILE_EXCL);
    }
    const info=inspectVoice(stage);
    const vocoder=inspectVocoder(path.join(stage,'dsvocoder'));
    if(!info.acoustic||!info.duration||!vocoder||!compatible(info.cfg,vocoder))throw Error(invalid);
    const models=summary(stage);
    require('./diffsinger-library').writeReceipt(stage,'import');
    let name=selected.name;
    for(let i=2;fs.existsSync(path.join(destination,name));i++)name=selected.name+'_'+i;
    const dir=path.join(destination,name);
    fs.renameSync(stage,dir);
    return {ok:true,kind:'voicebank',name,dir,models,size:limits.bytes,fromDir:true};
  } finally {
    if(fs.existsSync(stage))fs.rmSync(stage,{recursive:true,force:true});
  }
}

function registerOpenUtauPackage({ipcMain,dialog,vbRoot,summary}) {
  const sessions=new WeakMap();
  ipcMain.handle('diffsinger:chooseOpenUtau', async event=>{
    try {
      sessions.delete(event.sender);
      const pick=await dialog.showOpenDialog({title:rootTitle,properties:['openDirectory']});
      if(pick.canceled||!pick.filePaths?.[0])return {ok:false,canceled:true};
      const root=pick.filePaths[0];
      const rows=approvedPicker(root);
      const token=randomUUID();
      sessions.set(event.sender,{root,token,rows});
      return {ok:true,token,items:rows.map(({name,acoustic,duration,required,license,choices})=>({
        name,acoustic,duration,required,license,
        vocoders:choices.map(({name,matched,rate,internal})=>({name,matched,rate,internal:!!internal})),
      }))};
    } catch(e){return {ok:false,error:e.message};}
  });
  ipcMain.handle('diffsinger:importOpenUtau',async(event,opts={})=>{
    try {
      const request=sessions.get(event.sender);
      if(!request||request.token!==opts.token||!Number.isInteger(opts.singer)||!Number.isInteger(opts.vocoder))throw Error(changed);
      const original=request.rows[opts.singer], dependency=original?.choices[opts.vocoder];
      if(!dependency)throw Error(changed);
      const fresh=approvedPicker(request.root).find(x=>x.dir===original.dir);
      const chosen=fresh?.choices.find(x=>x.dir===dependency.dir);
      if(!chosen || original.license!==fresh.license || chosen.name!==dependency.name || chosen.rate!==dependency.rate)throw Error(changed);
      sessions.delete(event.sender);
      return await install(fresh,chosen,vbRoot(),summary);
    } catch(e){return {ok:false,error:e.message};}
  });
}

module.exports={registerOpenUtauPackage};
