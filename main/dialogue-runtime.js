'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { registry, profiles } = require('./gpt-packs');
const audio = require('./dialogue-audio');

const LANG = new Set(['zh','ja','en','yue','ko','auto']);
const isPath = p => typeof p==='string' && !!p && !/[\0\r\n]/.test(p);
function inside(root, relative) {
  if (!root || !isPath(relative) || path.isAbsolute(relative) || /[:*?"<>|]/.test(relative)) return '';
  const parts=relative.split(/[\\/]/);
  if (parts.some(p=>p==='..' || !p)) return '';
  const file=path.resolve(root,...parts);
  try {
    if (!fs.lstatSync(file).isFile()) return '';
    const resolved=fs.realpathSync(file);
    return resolved.startsWith(fs.realpathSync(root)+path.sep) ? resolved : '';
  } catch { return ''; }
}

function profileFiles(fabric, modelDir, version, role=null) {
  if (!Object.hasOwn(profiles,version)) return null;
  const resolved={}, checks=[];
  const prefix='GPT_SoVITS/pretrained_models/';
  for (const key of profiles[version]) {
    const pack=registry[key];
    for (const part of pack.components) {
      const p=part.path;
      if (role && p.startsWith('s1')) continue;
      if (role && p.includes('/s1bert')) continue;
      if (role && !role.lora && p.includes('/s2G')) continue;
      const local=inside(fabric,prefix+p);
      const downloaded=inside(modelDir,pack.dest+'/'+p);
      if (downloaded && fs.statSync(downloaded).size===part.size) {
        resolved[p]=downloaded;
        checks.push({ file:downloaded, sha256:part.sha256 });
      } else if (local && fs.statSync(local).size===part.size) {
        resolved[p]=local;
      } else return null;
    }
  }
  const one=re=>Object.entries(resolved).find(([p])=>re.test(p))?.[1];
  const base=one(/\/s2G/);
  let gpt=one(/\.ckpt$/i), sovits=base;
  if (role) {
    if (role.version!==version || fs.realpathSync(role.dir)!==role.resolved) return null;
    const sub=role.source==='Fabric'?'models/':'';
    gpt=inside(role.dir,sub+'gpt.ckpt');
    sovits=inside(role.dir,sub+'sovits.pth');
    if (role.checks) checks.push(...role.checks);
  }
  if (!gpt || !sovits || !fs.statSync(gpt).size || !fs.statSync(sovits).size) return null;
  return {
    checks, version, gpt, sovits, base:base || sovits,
    hubert:path.dirname(resolved['chinese-hubert-base/config.json']),
    bert:path.dirname(resolved['chinese-roberta-wwm-ext-large/config.json']),
    speaker:one(/^sv\//), vocoder:one(/\/vocoder\.pth$/),
  };
}

function detectRuntime(base, modelDir) {
  if (!base || !inside(base,'GPT_SoVITS/TTS_infer_pack/TTS.py') ||
      !inside(base,'tools/checkpoint_safety.py')) return null;
  for (const name of ['nvidia','cpu']) {
    const exe=inside(base,'User_Data/runtimes/'+name+'/python.exe');
    if (!exe) continue;
    const versions=Object.keys(profiles).filter(v=>profileFiles(base,modelDir,v));
    return { base, exe, device:name==='nvidia'?'cuda':'cpu', versions };
  }
  return null;
}

function prepare(req) {
  const validText=s=>typeof s==='string' && !!s.trim() && !s.includes('\0') && Array.from(s).length<=300;
  if (req?.consent!==true) throw Error('请确认使用授权');
  if (!Object.hasOwn(profiles,req.version) || typeof req.voice!=='string' ||
      !LANG.has(req.promptLanguage) || !LANG.has(req.language) ||
      !validText(req.prompt) || !Number.isFinite(req.speed) || req.speed<.6 || req.speed>1.6 ||
      !Number.isInteger(req.seed) || req.seed<0 || req.seed>2147483647 ||
      !Number.isInteger(req.steps) || req.steps<4 || req.steps>32) throw Error('请检查合成参数');
  const ids=new Set();
  if (!Array.isArray(req.lines) || !req.lines.length || req.lines.length>100) throw Error('请检查台词');
  const lines=req.lines.map(row=>{
    if (!validText(row?.text) || typeof row.id!=='string' || !/^[\w-]{1,64}$/.test(row.id) || ids.has(row.id))
      throw Error('请检查台词');
    ids.add(row.id);
    return { id:row.id, text:row.text.trim() };
  });
  return { lines, prompt:req.prompt.trim(), promptLanguage:req.promptLanguage,
    language:req.language, speed:req.speed, seed:req.seed, steps:req.steps };
}

// Fabric lists resolve relative to the list, not the application folder.
// Opaque handles are bound to one renderer. Never trust absolute list paths.
function references(role, config, remember) {
  if (!role || role.resolved!==fs.realpathSync(role.dir)) return [];
  const lists=config(role.dir)?.lists;
  const files=Array.isArray(lists) ? lists.map(l=>l?.file) : [];
  const found=[], seen=new Set();
  for (const relative of [...new Set(['dataset/reference.list', ...files.slice(0,8)])]) {
    const list=inside(role.dir,relative);
    if (!list || !list.endsWith('.list') || fs.statSync(list).size>2*1024*1024) continue;
    for (const line of fs.readFileSync(list,'utf8').replace(/^\uFEFF/,'').split(/\r?\n/,1000)) {
      const [name,,language,...words]=line.split('|');
      if (!name || !/\.wav$/i.test(name)) continue;
      const file=inside(path.dirname(list),name);
      if (!file || seen.has(file)) continue;
      seen.add(file);
      try {
        const info=audio.inspect(file,true);
        const text=words.join('|').trim();
        if (Array.from(text).length>300) continue;
        found.push(remember(info, String(language||'').slice(0,10).toLowerCase(), text));
        if (found.length>=128) return found;
      } catch { /* Missing, truncated and out-of-range references are not choices. */ }
    }
  }
  return found;
}

function environment(runtime, temp) {
  const dir=path.dirname(runtime.exe);
  const env={};
  for (const name of ['SystemRoot','WINDIR','SystemDrive','USERPROFILE','LOCALAPPDATA','APPDATA','PROGRAMDATA',
    'COMSPEC','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','COMPUTERNAME','USERNAME','HOMEDRIVE','HOMEPATH']) {
    if (process.env[name]) env[name]=process.env[name];
  }
  const win=process.env.SystemRoot || 'C:\\Windows';
  return Object.assign(env,{
    PATH:[dir, path.join(dir,'Scripts'), path.join(dir,'Library','bin'), path.join(dir,'Lib','site-packages','torch','lib'),
      path.join(win,'System32'), win].join(path.delimiter),
    TEMP:temp, TMP:temp, NLTK_DATA:path.join(dir,'nltk_data'),
    HF_HUB_OFFLINE:'1', TRANSFORMERS_OFFLINE:'1', TORCH_FORCE_WEIGHTS_ONLY_LOAD:'1',
    PYTHONUTF8:'1', PYTHONDONTWRITEBYTECODE:'1', HF_HUB_DISABLE_TELEMETRY:'1',
  });
}

const ERROR = {
  engine:'语音引擎加载失败，请检查 Fabric 版本和组件', synthesis:'本句合成失败，请检查语言和参考音',
  memory:'内存或显存不足，请关闭其他音频任务后重试', weights:'权重无法安全加载，请更换模型',
  missing:'缺少语音合成组件', silence:'未检测到有效语音，请调整参考音或台词',
};

function createWorker(runtime, script, profile, launch=spawn) {
  const child=launch(runtime.exe,['-I','-B','-X','utf8','-u',script],{
    windowsHide:true, cwd:runtime.base, env:environment(runtime,profile.directory),
    stdio:['pipe','pipe','ignore'],
  });
  let pending=null, timeout=null, stopped=false, input='', started=false;
  const offline=()=>new Error(ERROR.engine);
  function finish(error) {
    clearTimeout(timeout);
    const job=pending;
    pending=null;
    if (error && !stopped) { stopped=true; child.kill(); }
    if (!job) return;
    if (error) job.reject(error);
    else job.resolve();
  }
  function arm() {
    clearTimeout(timeout);
    timeout=setTimeout(()=>finish(Error('合成超时，请缩短单句后重试')),15*60*1000);
    timeout.unref();
  }
  const closed=new Promise(resolve=>child.once('close',()=>{
    stopped=true; finish(offline()); resolve();
  }));
  child.on('error',()=>finish(offline()));
  child.stdin.on('error',()=>finish(offline()));
  child.stdout.on('error',()=>finish(offline()));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    input+=chunk;
    if (input.length>1024*1024) return finish(offline());
    let n;
    while ((n=input.indexOf('\n'))>=0) {
      const line=input.slice(0,n);
      input=input.slice(n+1);
      if (!pending || !line.startsWith('@@FUFU ')) continue;
      try {
        const event=JSON.parse(line.slice(7));
        if (event.phase==='error') return finish(Error(ERROR[event.code]||ERROR.synthesis));
        if (event.phase==='done') {
          if (pending.next!==pending.total) return finish(Error(ERROR.synthesis));
          finish();
        } else if (['running','ready'].includes(event.phase)) {
          if (event.index!==pending.next || event.index>=pending.total) throw Error(ERROR.synthesis);
          pending.observe(event.phase,event.index);
          if (event.phase==='ready') pending.next++;
          arm();
        }
      } catch (err) { finish(err); }
    }
  });
  return {
    closed,
    get stopped() { return stopped; },
    cancel() { finish(Object.assign(Error('已取消'),{ canceled:true })); },
    run(request, observe) {
      if (stopped || pending) return Promise.reject(offline());
      return new Promise((resolve,reject)=>{
        pending={ resolve, reject, observe, next:0, total:request.lines.length };
        arm();
        if (!started) { child.stdin.write(JSON.stringify(profile)+'\n'); started=true; }
        child.stdin.write(JSON.stringify(request)+'\n');
      });
    },
  };
}

module.exports={ detectRuntime, profileFiles, createWorker, inside, references, prepare };
