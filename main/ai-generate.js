// ============================================================
// P2-6 AI 生成（可选，默认关）——主进程 IPC
// ============================================================
// 默认关闭。选择本地程序或用户指定的平台接口。
//   ai.provider_cmd（设置）或 FUFUMIDI_AI_CMD（环境变量）
// 契约（与 frontend/src/core/ai_generate.js 一致）：
//   <cmd> --job <job.json> --outdir <dir>
//   <dir>/result.json = { provider, model, files:[{ name, kind, bytes }] }
// 所有产出强制写 aiGenerated=true + 来源/时间/提示词指纹；没有标注的返回直接失败。
'use strict';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const {randomUUID,createHash} = require('node:crypto');
const {pipeline} = require('node:stream/promises');
const {verifyInput,platformConfig,inputPicker,platformMidi,platformHelp,MAX_MIDI,fail} = require('./ai-platform');
const JOB_FORMAT = 'fufumidi-ai-job/v1';
const KINDS = new Set(['midi', 'audio', 'lyrics']);
const TIMEOUT_MS = 10 * 60 * 1000;

function settingsOf(readSettings) {
  let s = {};
  try { s = readSettings() || {}; } catch (e) { s = {}; }
  return s;
}

function statusOf(s) {
  const enabled = s['ai.enabled'] === true;
  const cmd = String(s['ai.provider_cmd'] || process.env.FUFUMIDI_AI_CMD || '').trim();
  if (!enabled) return { enabled: false, ready: false, code: 'disabled', reason: '请在设置 → AI 接入中允许 AI 生成', kinds: [...KINDS] };
  if (!cmd) return { enabled: true, ready: false, code: 'not-configured', reason: '未配置本地生成命令', kinds: [...KINDS] };
  return { enabled: true, ready: true, code: 'ready', reason: '本地生成命令已配置', kinds: [...KINDS] };
}

function fnv1a(s) {
  let h = 0x811c9dc5;
  const str = String(s == null ? '' : s);
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return ('00000000' + h.toString(16)).slice(-8);
}

function safeName(n) {
  const base = String(n == null ? '' : n).replace(/\\/g, '/').split('/').pop().trim();
  if (!base || base === '.' || base === '..' || /[\u0000-\u001f]/.test(base)) return '';
  return base.slice(0, 160);
}

function validateRequest(raw) {
  const kind = String((raw && raw.kind) || 'midi');
  if (!KINDS.has(kind)) return { ok: false, code: 'bad-kind', error: '不支持的生成类型' };
  const prompt = String((raw && raw.prompt) || '').trim();
  if (!prompt) return { ok: false, code: 'empty-prompt', error: '提示词不能为空' };
  if (prompt.length > 2000) return { ok: false, code: 'prompt-too-long', error: '提示词最长 2000 字' };
  const seed = Math.max(0, Math.min(0x7fffffff, Math.round(Number(raw && raw.seed) || 0)));
  return { ok: true, request: { kind, prompt, title: String((raw && raw.title) || '').trim().slice(0, 80), seed } };
}

function commandParts(cmd,syntaxOnly=false) {
  // No shell expansion. Existing command lines such as node "path with spaces.js" still work.
  if (cmd.startsWith('[')) {
    let args;
    try { args = JSON.parse(cmd); } catch { fail('command'); }
    if (!Array.isArray(args) || typeof args[0] !== 'string' || !args[0].trim() || !args.every(x => typeof x === 'string' && !x.includes('\0'))) fail('command');
    return args;
  }
  if (cmd.includes('\0')) fail('command');
  if (syntaxOnly && path.isAbsolute(cmd) && !cmd.includes('"')) return [cmd];
  if (!syntaxOnly && fs.existsSync(cmd)) return [cmd];
  const args = [];
  let quote = '', current = '', hasWord = false;
  for (const c of cmd) {
    if (c === '\0') fail('command');
    if (quote) {
      if (quote === c) quote = '';
      else current += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      hasWord = true;
    } else if (/\s/.test(c)) {
      if (hasWord) args.push(current);
      current = '';
      hasWord = false;
    } else {
      current += c;
      hasWord = true;
    }
  }
  if (hasWord) args.push(current);
  if (quote || !args[0]?.trim()) fail('command');
  return args;
}

async function runCommand(cmd, args, signal) {
  const [program,...prefix] = commandParts(cmd);
  await new Promise((resolve,reject) => {
    let child;
    const error = code => reject(Object.assign(new Error(code),{publicCode:code}));
    try {
      const env = {...process.env};
      delete env.FUFUMIDI_AI_API_KEY;
      child = spawn(program,[...prefix,...args],{shell:false,windowsHide:true,stdio:'ignore',env,signal,killSignal:'SIGKILL'});
    } catch { error('spawn-error'); return; }
    // On abort the error precedes close. Do not remove the input directory
    // or release the single-flight slot while the provider still owns files.
    child.once('error',()=>{ if (!signal.aborted) error('spawn-error'); });
    child.once('close',code=>code===0 ? resolve() : error('provider-failed'));
  });
}
async function regularFile(dir,name,limit) {
  const fp = path.join(dir,name);
  const stat = await fs.promises.lstat(fp);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > limit ||
      path.dirname(await fs.promises.realpath(fp)) !== dir) fail('bad-result');
  return {fp,size:stat.size};
}

async function localJob(app,cmd,job,input,workflow,signal) {
  const io = fs.promises;
  const root = await io.realpath(app.getPath('temp'));
  const base = await io.mkdtemp(path.join(root,'fufumidi-ai-'));
  const outdir = path.join(base,'out');
  const jobPath = path.join(base,'job.json');
  let keep = false;
  try {
    await io.mkdir(outdir);
    if (input) {
      const file = path.join(base,'input.'+input.ext);
      signal.throwIfAborted();
      await pipeline(fs.createReadStream(input.file,{end:input.size-1}),
        fs.createWriteStream(file,{flags:'wx',mode:0o600}),{signal});
      await verifyInput(input);
      if ((await io.stat(file)).size !== input.size) fail('reselect');
      job.input = {type:'audio',path:file,bytes:input.size};
    }
    await io.writeFile(jobPath,JSON.stringify(job),{mode:0o600,flag:'wx'});
    signal.throwIfAborted();
    await runCommand(cmd,['--job',jobPath,'--outdir',outdir],signal);
    signal.throwIfAborted();
    let result;
    try {
      const manifest = await regularFile(outdir,'result.json',128*1024);
      result = JSON.parse(await io.readFile(manifest.fp,'utf8'));
    } catch { fail('bad-result'); }
    if (!Array.isArray(result?.files) || !result.files.length) fail('no-files');
    if (result.files.length > 20) fail('too-many-files');
    const files = [], seen = new Set();
    for (const f of result.files) {
      const name = safeName(f?.name);
      if (!name || name !== f.name || /[:*?"<>|]/.test(name) || seen.has(name.toLowerCase())) fail('bad-result');
      seen.add(name.toLowerCase());
      const kind = KINDS.has(f.kind) ? f.kind : job.kind;
      const {fp,size} = await regularFile(outdir,name,workflow ? MAX_MIDI : 512*1024*1024);
      files.push({name,path:fp,kind,bytes:size});
    }
    const meta = {provider:String(result.provider || 'local').slice(0,60),model:String(result.model || '').slice(0,80)};
    if (workflow) {
      const midis = files.filter(f=>f.kind === 'midi' && /\.midi?$/i.test(f.name));
      if (midis.length !== 1) fail('one-midi');
      return {midi:await io.readFile(midis[0].path,{signal}),meta};
    }
    keep = true;
    return {outdir,files,meta};
  } finally {
    if (keep) await io.unlink(jobPath).catch(()=>undefined);
    else await io.rm(base,{recursive:true,force:true,maxRetries:2}).catch(()=>undefined);
  }
}

function registerAiIpc({ipcMain,app,readSettings,dialog,credentials}) {
  const picker = inputPicker(dialog);
  let active;
  const command = s => String(s['ai.provider_cmd'] || process.env.FUFUMIDI_AI_CMD || '').trim();
  function status(s = settingsOf(readSettings)) {
    const st = statusOf(s);
    if (!st.ready) return st;
    try {
      const platform = platformConfig(command(s),s);
      if (!platform) commandParts(command(s),true);
      const revision = createHash('sha256').update(JSON.stringify([command(s),platform?.endpoint.href,platform?.model,
        platform?.manual,platform?.manual?s['ai.key_ticket']:''])).digest('hex');
      return {...st,revision,route:platform?.kind || 'command',destination:platform?.endpoint.origin || '',
        reason:platform ? '平台配置格式有效' : '程序命令格式有效', kinds:platform ? ['midi'] : st.kinds,
        model:platform?.model || '',remote:platform ? !platform.local : false};
    } catch (e) {
      if (e.publicCode === 'command') return {...st,ready:false,code:'command',reason:'请检查自备程序路径和参数'};
      return {...st,ready:false,code:'endpoint',reason:'未配置有效的 AI 平台地址或模型'};
    }
  }
  ipcMain.handle('ai:status',()=>status());
  // A help request has a separate lifetime from paid composition jobs.
  // Closing Dot must never cancel a running MIDI generation, or vice versa.
  const helpJobs=new Map();
  ipcMain.handle('ai:help-cancel',evt=>{
    if(evt.senderFrame && evt.senderFrame!==evt.sender?.mainFrame) return false;
    const job=helpJobs.get(evt.sender);
    if(!job)return false;
    job.abort();return true;
  });
  ipcMain.handle('ai:help',async(evt,request)=>{
    if(!evt.sender || (evt.senderFrame && evt.senderFrame!==evt.sender.mainFrame))return {ok:false,code:'confirm'};
    const settings=settingsOf(readSettings);
    const st=status(settings);
    if(!st.ready)return {ok:false,code:st.code};
    if(st.route!=='platform')return {ok:false,code:'bad-kind'};
    if(request?.confirmed!==true || request.revision!==st.revision)return {ok:false,code:'confirm'};
    const text=typeof request.text==='string'?request.text.trim():'';
    if(!text || text.length>1600 || text.includes('\0'))return {ok:false,code:'bad-request'};
    if(helpJobs.has(evt.sender))return {ok:false,code:'busy'};
    const job=new AbortController();
    const cancel=()=>job.abort();
    helpJobs.set(evt.sender,job);
    evt.sender.once?.('destroyed',cancel);
    const timer=setTimeout(()=>job.abort('timeout'),60000);
    try{
      const config=platformConfig(command(settings),settings);
      const key=credentials?credentials.read(settings,config):config.manual?'':process.env.FUFUMIDI_AI_API_KEY;
      const answer=await platformHelp(config,text,job.signal,key);
      return {ok:true,...answer};
    }catch(error){
      return {ok:false,code:job.signal.aborted?(job.signal.reason==='timeout'?'timeout':'cancelled'):(error.publicCode||'io-error'),
        ...(!job.signal.aborted && error.retryAt?{retryAt:error.retryAt}:{})};
    }finally{
      clearTimeout(timer);
      evt.sender.removeListener?.('destroyed',cancel);
      helpJobs.delete(evt.sender);
    }
  });
  ipcMain.handle('ai:credential-info',()=>{
    const s=settingsOf(readSettings);
    let config;
    try{config=platformConfig(command(s),s);}catch{ /* incomplete configuration */ }
    return credentials?.info(s,config)||{stored:false,available:false,bound:false};
  });
  // Validate the unsaved settings form locally. No process launch, network
  // request, credentials, arguments or endpoint path are part of this preview.
  ipcMain.handle('ai:check-config',(_evt,cmd,draft)=>{
    if (typeof cmd !== 'string') return {ready:false,code:'command'};
    const s={'ai.enabled':true,'ai.provider_cmd':cmd.trim(),'ai.source':draft?.source,
      'ai.endpoint':draft?.endpoint,'ai.model':draft?.model};
    const {ready,code,route,destination,model} = status(s);
    if(ready&&draft?.source==='manual'&&route!=='command'&&credentials){
      const info=credentials.info(settingsOf(readSettings),platformConfig(cmd.trim(),s));
      if(info.stored&&!info.bound&&!['replace','forget'].includes(draft.action))return {ready:false,code:'key-address'};
      if((draft.action==='replace'||info.bound&&draft.action!=='forget')&&!info.available)return {ready:false,code:'key-storage'};
    }
    return {ready,code,route,destination,model};
  });
  ipcMain.handle('ai:pick-audio',async (evt,replaceToken)=>{
    const st = status();
    if (!st.ready || active) return {ok:false,code:active ? 'busy' : st.code};
    try { return {ok:true,items:await picker.pick(evt.sender,st.route,replaceToken)}; }
    catch(e) { return {ok:false,code:e.publicCode || 'bad-audio'}; }
  });
  ipcMain.handle('ai:forget-audio',evt=>picker.clear(evt.sender));
  ipcMain.handle('ai:cancel',evt=>{
    if (active?.sender !== evt.sender) return false;
    active.control.abort();
    return true;
  });
  ipcMain.handle('ai:generate',async (evt,raw)=>{
    const settings = settingsOf(readSettings);
    const st = status(settings);
    if (!st.ready) return {ok:false,code:st.code,error:st.reason};
    if (active) return {ok:false,code:'busy'};
    const checked = validateRequest(raw);
    if (!checked.ok) return checked;
    const req = checked.request;
    const workflow = raw?.workflow === 'midi';
    if ((raw.audioToken || st.route !== 'command') && !workflow || workflow && req.kind !== 'midi')
      return {ok:false,code:'bad-kind'};
    const cmd = command(settings);
    const jobId = randomUUID();
    const control = new AbortController(), {signal} = control;
    active = {sender:evt.sender,control};
    const cancel = ()=>control.abort();
    evt.sender?.once?.('destroyed',cancel);
    const timeout = setTimeout(()=>control.abort('timeout'),TIMEOUT_MS);
    try {
      const config = platformConfig(cmd,settings);
      if (workflow && (raw.confirmed !== true || raw.revision !== st.revision)) fail('confirm');
      const input = raw.audioToken ? await picker.resolve(evt.sender,raw.audioToken) : null;
      const createdAt = new Date().toISOString(), promptHash = fnv1a(req.kind+'\n'+req.prompt);
      const job = {format:JOB_FORMAT,...req,createdAt,promptHash,operation:input ? 'transcribe' : 'generate'};
      const key=config?(credentials?credentials.read(settings,config):config.manual?'':process.env.FUFUMIDI_AI_API_KEY):'';
      const result = config ? {...await platformMidi(config,req,input,signal,key),meta:{provider:config.endpoint.hostname,model:config.model}}
        : await localJob(app,cmd,job,input,workflow,signal);
      // A complete workflow response can already be billable. Cancellation
      // still aborts in-flight I/O; let the renderer validate a finished MIDI
      // and suppress automatic import if cancellation arrived at completion.
      if (!workflow) signal.throwIfAborted();
      const meta = {...result.meta,aiGenerated:true,kind:req.kind,createdAt,promptHash};
      return {ok:true,jobId,...result,meta};
    } catch(e) {
      const code = signal.aborted ? (signal.reason === 'timeout' ? 'timeout' : 'cancelled') : (e.publicCode || 'io-error');
      return {ok:false,jobId,code,error:code,
        ...(!signal.aborted && e.retryAt ? {retryAt:e.retryAt} : {})};
    } finally {
      clearTimeout(timeout);
      evt.sender?.removeListener?.('destroyed',cancel);
      active = null;
    }
  });
}
module.exports = {registerAiIpc};
