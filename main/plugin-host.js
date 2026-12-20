// ============================================================
// P2-1 VST3 离线渲染（主进程）：桥接 engine/plugin_render.py（pedalboard 宿主）
// ============================================================
// 为什么宿主解释器不在安装包里：pedalboard + numpy 体积大且与引擎 Python 版本/ABI 无关，
// 属于“高级用户可选能力” —— 由 plugin.host_python 或 FUFUMIDI_PLUGIN_PYTHON 指定；
// 找不到时明确返回 backend-missing（不静默退化成内置节点）。
'use strict';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

function candidatesPython(settings) {
  const out = [];
  const s = settings || {};
  if (s['plugin.host_python']) out.push(String(s['plugin.host_python']));
  if (process.env.FUFUMIDI_PLUGIN_PYTHON) out.push(process.env.FUFUMIDI_PLUGIN_PYTHON);
  out.push('python');
  return out;
}

function candidatesDirs(settings) {
  const out = [];
  const s = settings || {};
  for (const d of (Array.isArray(s['plugin.dirs']) ? s['plugin.dirs'] : [])) out.push(String(d));
  if (process.env.FUFUMIDI_PLUGIN_DIRS) out.push(...String(process.env.FUFUMIDI_PLUGIN_DIRS).split(';'));
  return [...new Set(out.filter(Boolean))].slice(0,32);
}

function engineScript(app, rootDir) {
  // 开发态：<repo>/engine；打包态：process.resourcesPath/engine
  const dev = path.join(rootDir || process.cwd(), 'engine', 'plugin_render.py');
  if (!app?.isPackaged && fs.existsSync(dev)) return dev;
  const unpacked = path.join(process.resourcesPath || '', 'app.asar.unpacked', 'engine', 'plugin_render.py');
  if (fs.existsSync(unpacked)) return unpacked;
  try {
    const packed = path.join(process.resourcesPath || '', 'engine', 'plugin_render.py');
    if (fs.existsSync(packed)) return packed;
  } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  return dev;
}

function run(py, args, opts = {}) {
  return new Promise((resolve) => {
    let child;
    let done = false;
    let out = '', err = '';
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      // External hosts do not need service credentials inherited by Electron.
      const env = {};
      for (const [name,value] of Object.entries(process.env)) {
        if (/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|COMMONPROGRAMFILES|PROGRAMFILES|HOME|LANG|SYSTEMDRIVE|ALLUSERSPROFILE|PROCESSOR_ARCHITECTURE)$/i.test(name)) env[name] = value;
      }
      child = spawn(py, args, { windowsHide:true,env });
    } catch (e) { finish({ code: -1, out: '', err: String(e && e.message || e) }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } } finish({ code: -1, out, err: err + '\nTimeout', timeout: true }); }, opts.timeoutMs || 10 * 60 * 1000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { out = (out + d).slice(-200000); });
    child.stderr.on('data', (d) => { err += String(d); if (err.length > 200000) err = err.slice(-200000); });
    child.on('error', (e) => { clearTimeout(timer); finish({ code: -1, out, err: err + '\n' + String(e && e.message || e) }); });
    child.on('close', (code) => { clearTimeout(timer); finish({ code: code == null ? -1 : code, out, err }); });
  });
}

function parseLastJson(text) {
  const lines = String(text || '').trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch { /* native plug-ins can print non-JSON lines */ }
  }
  return null;
}

const MAX_BYTES = 512 * 1024 * 1024;
const BLOCK = 1024 * 1024;
const errorText = e => String(e?.message || e || 'VST3 宿主不可用').slice(0,500);
const validRate = n => Number.isInteger(n) && n >= 8000 && n <= 192000;
function paramsJson(params = {}) {
  if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).length > 64)
    throw new Error('VST3 参数格式无效');
  for (const [name,value] of Object.entries(params)) {
    if (!name || name.length > 96 || /[\u0000-\u001f]/.test(name) || !Number.isFinite(value) || value < 0 || value > 1)
      throw new Error('VST3 参数必须为 0 到 1 之间的数值');
  }
  const text = JSON.stringify(params);
  if (Buffer.byteLength(text) > 8192) throw new Error('VST3 参数过长');
  return text;
}

function localPath(file) {
  return typeof file === 'string' && path.isAbsolute(file) && !/^(?:\\\\|\/\/)/.test(file)
    && file.length <= 4096 && !file.includes('\0');
}

// Discover names only. Never load third-party code or descend through junctions.
async function listFiles(roots) {
  const plugins = [], seen = new Set();
  let count = 0;
  const pending = roots.filter(localPath).map(dir=>({dir,depth:0}));
  while (pending.length && count < 50000 && plugins.length < 1000) {
    const {dir,depth} = pending.pop();
    try {
      if ((await fs.promises.lstat(dir)).isSymbolicLink()) continue;
      const handle = await fs.promises.opendir(dir);
      for await (const entry of handle) {
        if (++count > 50000 || plugins.length >= 1000) break;
        const file = path.join(dir,entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory() && depth < 10) pending.push({dir:file,depth:depth+1});
        if (!entry.isFile() || !/\.vst3$/i.test(entry.name) || seen.has(file)) continue;
        seen.add(file);
        plugins.push({name:entry.name.slice(0,-5),path:file,format:'vst3'});
      }
    } catch { /* unavailable folders do not hide other results */ }
  }
  return plugins.sort((a,b)=>a.name.localeCompare(b.name));
}

function registerPluginIpc({ ipcMain, app, dialog, BrowserWindow, readSettings, writeSettings, rootDir }) {
  const dirs = () => candidatesDirs(readSettings?.() || {});
  const script = engineScript(app,rootDir);
  const contexts = new WeakMap();
  let rendering = false;
  const handle = (name,fn) => ipcMain.handle('plugin:' + name,async (event,p) => {
    const owner = event.sender;
    if (!contexts.has(owner)) contexts.set(owner,{trusted:new Map(), inputs:new Set(), outputs:new Set()});
    try { return await fn(contexts.get(owner),p,owner); }
    catch (e) { return {ok:false,error:errorText(e)}; }
  });
  async function trusted(state,file,kind,picked = false) {
    const suffix = kind === 'VST3' ? /\.vst3$/i : /^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i;
    if (!localPath(file) || !suffix.test(path.basename(file))) throw new Error('请选用本机受信任的 ' + kind + ' 文件');
    const info = await fs.promises.lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('文件无效，请重新选择');
    const mark = [await fs.promises.realpath(file),info.size,info.mtimeMs,info.ino].join('|');
    if (!picked && state.trusted.get(file) !== mark) {
      const reply = await dialog.showMessageBox(BrowserWindow.getFocusedWindow(), {
        type:'warning', title:'FuFumidi · ' + kind, buttons:['取消','信任并加载'], defaultId:0, cancelId:0,
        message:'此文件会在本机执行代码，请只允许可信来源。', detail:file,
      });
      if (reply.response !== 1) throw new Error('未授权加载 ' + kind);
    }
    state.trusted.set(file,mark);
    return file;
  }
  async function host(state) {
    const py = candidatesPython(readSettings?.() || {})[0];
    if (py !== 'python') await trusted(state,py,'Python');
    if (!fs.existsSync(script)) throw new Error('缺少插件宿主脚本');
    return py;
  }
  async function invoke(py,args,timeoutMs) {
    const r = await run(py,['-I','-B','-X','utf8',script,...args],{timeoutMs});
    const j = parseLastJson(r.out);
    if (r.timeout) throw new Error('VST3 宿主超时');
    if (r.code !== 0 || !j?.ok)
      throw new Error(j?.error || String(r.err || '').slice(-350) || 'VST3 宿主异常退出');
    return j;
  }
  async function exclusive(fn) {
    if (rendering) throw new Error('VST3 宿主正在处理其他任务');
    rendering = true;
    try { return await fn(); } finally { rendering = false; }
  }

  handle('status',async state => {
    const folders = dirs();
    const plugins = await listFiles(folders);
    let hostPython = '';
    try {
      hostPython = await host(state);
      await invoke(hostPython,['status'],30000);
      return {ok:true,hostPython,plugins,dirs:folders,error:''};
    } catch (e) { return {ok:false,hostPython,plugins,dirs:folders,error:errorText(e)}; }
  });
  handle('list',async () => ({ok:true,plugins:await listFiles(dirs())}));
  handle('pickDir',async () => {
    const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), {
      title:'选择插件目录（.vst3）', properties:['openDirectory'],
    });
    const dir = r.filePaths?.[0];
    if (r.canceled || !dir) return {ok:false,canceled:true};
    if (!localPath(dir) || dir === path.parse(dir).root) throw new Error('请选择具体的本机插件目录');
    const s = readSettings?.() || {};
    const prior = Array.isArray(s['plugin.dirs']) ? s['plugin.dirs'] : [];
    writeSettings?.({...s,'plugin.dirs':[...new Set([dir,...prior])].slice(0,20)});
    return {ok:true,dir};
  });
  handle('pickPython',async state => {
    const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), {
      title:'选择可信 Python 宿主（需安装 pedalboard、soundfile 和 numpy）', properties:['openFile'],
    });
    if (r.canceled || !r.filePaths?.[0]) return {ok:false,canceled:true};
    const file = await trusted(state,r.filePaths[0],'Python',true);
    await invoke(file,['status'],30000);
    writeSettings?.({...readSettings?.(),'plugin.host_python':file});
    return {ok:true,file};
  });
  handle('pickFile',async state => {
    const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), {
      title:'选择可信任的 VST3 效果器文件', properties:['openFile'], filters:[{name:'VST3',extensions:['vst3']}],
    });
    if (r.canceled || !r.filePaths?.[0]) return {ok:false,canceled:true};
    return {ok:true,file:await trusted(state,r.filePaths[0],'VST3',true)};
  });
  handle('pickAudio',async state => {
    const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), {
      title:'选择输入音频（WAV）', properties:['openFile'], filters:[{name:'WAV',extensions:['wav']}],
    });
    const file = r.filePaths?.[0];
    if (r.canceled || !file) return {ok:false,canceled:true};
    if (!localPath(file) || !/\.wav$/i.test(file)) throw new Error('请选择本地 WAV 文件');
    state.inputs.add(file);
    return {ok:true,file};
  });
  handle('savePath',async (state,suggested) => {
    const r = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow(), {
      title:'导出插件渲染结果',defaultPath:path.basename(String(suggested || 'plugin-render.wav')),
      filters:[{name:'WAV',extensions:['wav']}],
    });
    const file = r.filePath;
    if (r.canceled || !file) return {ok:false,canceled:true};
    if (!localPath(file) || !/\.wav$/i.test(file)) throw new Error('输出必须为本地 WAV 文件');
    state.outputs.add(file);
    return {ok:true,file};
  });
  handle('renderFile',(state,p) => exclusive(async () => {
    if (!state.inputs.has(p.input) || !state.outputs.delete(p.output) || state.inputs.has(p.output))
      throw new Error('请重新选择输入和输出文件，避免覆盖源音频');
    const args = ['fx','--plugin',await trusted(state,p.plugin,'VST3'),'--in',p.input,'--out',p.output,
      '--params',paramsJson(p.params)];
    if (p.sampleRate != null && p.sampleRate !== 0) {
      if (!validRate(p.sampleRate)) throw new Error('不支持此工程采样率。');
      args.push('--sample-rate',String(p.sampleRate));
    }
    return invoke(await host(state),args);
  }));

  // A single bounded spool per window. Audio is channel-major f32LE. The
  // renderer sees only a session id and 1 MiB blocks, never a temp path.
  async function dispose(state,job) {
    clearTimeout(job.timer);
    job.owner.removeListener('destroyed',job.onDestroy);
    if (state.job === job) state.job = null;
    await fs.promises.rm(job.dir,{recursive:true,force:true,maxRetries:2});
  }
  handle('renderBuffer',async (state,p,owner) => {
    if (state.locked) throw new Error('插件正在处理音频块');
    state.locked = true;
    let job;
    try {
      if (p.op === 'begin') {
        if (state.job) throw new Error('插件链尚未释放');
        const {sampleRate,frames,channels} = p;
        const total = frames * channels * 4;
        if (!validRate(sampleRate) || !Number.isSafeInteger(frames) || frames < 1 ||
            ![1,2].includes(channels) || total > MAX_BYTES) throw new Error('音频格式无效或超出 512 MiB 限制');
        const params = paramsJson(p.params);
        const plugin = await trusted(state,p.plugin,'VST3');
        const py = await host(state);
        const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'),'fufumidi-vst3-'));
        job = state.job = {id:require('crypto').randomUUID(),dir,input:path.join(dir,'in.f32'),output:path.join(dir,'out.f32'),
          sampleRate,frames,channels,total,offset:0,ready:false,owner,py,plugin,params};
        job.onDestroy = () => {
          if (!state.locked) void dispose(state,job).catch(()=>{});
        };
        owner.once('destroyed',job.onDestroy);
        return {ok:true,id:job.id};
      }
      if (!state.job || p.id !== state.job.id) throw new Error('插件会话已失效');
      job = state.job;
      clearTimeout(job.timer);
      if (p.op === 'end') {
        await dispose(state,job);
        return {ok:true};
      }
      const size = Math.min(BLOCK,job.total-job.offset);
      if (p.op === 'write' && !job.ready && size > 0 && p.offset === job.offset &&
          p.data instanceof Uint8Array && p.data.byteLength === size) {
        await fs.promises.writeFile(job.input,p.data,{flag:job.offset ? 'a' : 'wx'});
        job.offset += size;
        return {ok:true};
      }
      if (p.op === 'process' && !job.ready && job.offset === job.total) {
        const result = await exclusive(async () => {
          await trusted(state,job.plugin,'VST3');
          if (job.py !== 'python') await trusted(state,job.py,'Python');
          return invoke(job.py,['pcm','--plugin',job.plugin,'--in',job.input,'--out',job.output,
            '--frames',String(job.frames),'--channels',String(job.channels),'--sample-rate',String(job.sampleRate),
            '--params',job.params]);
        });
        const output = await fs.promises.lstat(job.output);
        if (result.frames !== job.frames || result.channels !== job.channels || result.sampleRate !== job.sampleRate ||
            !output.isFile() || output.size !== job.total) throw new Error('VST3 输出格式不匹配');
        job.ready = true;
        job.offset = 0;
        return {ok:true};
      }
      if (p.op === 'read' && job.ready && p.offset === job.offset && size > 0) {
        const data = new Uint8Array(size);
        const fd = await fs.promises.open(job.output,'r');
        try {
          const read = await fd.read(data,0,size,job.offset);
          if (read.bytesRead !== size) throw new Error('VST3 输出被截断');
        } finally { await fd.close(); }
        job.offset += size;
        return {ok:true,data};
      }
      throw new Error('无效的插件音频块或操作顺序');
    } finally {
      state.locked = false;
      if (job && state.job === job) {
        if (owner.isDestroyed()) await dispose(state,job);
        else {
          job.timer = setTimeout(job.onDestroy,90000);
          job.timer.unref?.();
        }
      }
    }
  });
}

module.exports = { registerPluginIpc, candidatesPython, candidatesDirs, engineScript, parseLastJson };
