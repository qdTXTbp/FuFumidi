'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {modelFile} = require('./singing-resources');

const folders = ['workspace','repo','source','vocoder','vocoderRepo','bank','companion','environment'];
const files = {
  python: process.platform === 'win32' ? ['exe'] : ['*'],
  config: ['yaml','yml'], pretrained:['ckpt'], peCheckpoint:['pt','pth','ckpt'],
  dictionary:['txt','tsv','dict'],sofaModel:['onnx'],
};
const pathKeys = [...folders.filter(k=>k!=='environment'),...Object.keys(files)];
const flags = ['companionConfirmed','smoke','autoDuration','autoExport','authorized','resume','autoAlign'];
const enums = {
  action:['probe','inspect','estimate','prepare','train','export','validate'],
  mode:['scratch','finetune','vocoder'], target:['acoustic','variance','duration','vocoder'],
  device:['cpu','cuda'], pe:['parselmouth','rmvpe','harvest'],
  material:['singing','speech','mixed','choir','reverb','unknown'],
};
const keys = new Set([...pathKeys,...flags,...Object.keys(enums),'steps','interval','takeCacheGiB','language','origin','groups']);
function check(ok, code, detail) {
  if (!ok) throw Object.assign(new Error(detail || code), {code});
}
function inside(root, child) {
  const rel = path.relative(root,child);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+path.sep);
}
function localPath(value) {
  check(typeof value === 'string' && path.isAbsolute(value) && !/^(?:\\\\|\/\/)/.test(value) &&
    !/[\x00-\x1f]/.test(value) && (process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(value)), 'BAD_PATH');
  return path.resolve(value);
}
async function entry(kind, value) {
  const location = localPath(value);
  const st = await fs.lstat(location);
  check(folders.includes(kind) ? st.isDirectory() : st.isFile() || kind === 'python' && st.isSymbolicLink(), 'BAD_PATH', kind);
  // Keep the selected python symlink on POSIX so a venv still resolves its
  // pyvenv.cfg. Both the link and its executable are checked on every use.
  const real = localPath(await fs.realpath(location));
  if (kind === 'python') {
    const python = /^python(?:\d+(?:\.\d+)?)?(?:\.exe)?$/i;
    check(python.test(path.basename(location)) && python.test(path.basename(real)), 'BAD_PYTHON');
    const target = await fs.stat(real);
    check(target.isFile() && target.size > 0 && (process.platform !== 'win32' || /\.exe$/i.test(real)), 'BAD_PYTHON');
    return {path:location,real,stamp:[target.dev,target.ino,target.size,target.mtimeMs].join(':')};
  }
  if (!folders.includes(kind)) check(files[kind].includes(path.extname(real).slice(1).toLowerCase()),'BAD_FILE',kind);
  check(path.parse(real).root !== real, 'BAD_PATH', kind);
  return {path:real,real,stamp:[st.dev,st.ino,st.isFile() ? st.size : '',st.isFile() ? st.mtimeMs : ''].join(':')};
}

function createPaths({dialog,BrowserWindow,resolvePython,Paths,engineDir}) {
  async function grant(session,kind,file) {
    const item=await entry(kind,file);
    if(session.grants.size>=256)session.grants.delete(session.grants.keys().next().value);
    session.grants.set(kind+'\0'+item.path,item);
    return item.path;
  }
  async function pick(session,kind) {
    check(kind==='environment'||pathKeys.includes(kind),'BAD_FIELD');
    const dir=folders.includes(kind);
    const options=dir ? {properties:['workspace','environment'].includes(kind)?['openDirectory','createDirectory']:['openDirectory']} :
      {properties:['openFile'], filters:[{name:kind,extensions:files[kind]}]};
    const selected=await dialog.showOpenDialog(BrowserWindow.fromWebContents(session.owner) || undefined,options);
    if (selected.canceled || !selected.filePaths?.length) return {ok:false,canceled:true};
    return {ok:true,path:await grant(session,kind,selected.filePaths[0])};
  }
  async function defaults(session) {
    const vocoder=path.join(Paths.diffsingerRoot(),'vocoder');
    return {ok:true,python:await grant(session,'python',resolvePython()).catch(()=>''),
      vocoder:modelFile(vocoder,'vocoder.yaml') ? await grant(session,'vocoder',vocoder).catch(()=>'') : ''};
  }
  async function authorize(session,kind,file) {
    const item=session.grants.get(kind+'\0'+localPath(file));
    check(item,'PICK_REQUIRED',kind);
    const actual=await entry(kind,item.path);
    check(item.real===actual.real && item.stamp===actual.stamp,'PATH_CHANGED',kind);
    return item.path;
  }
  async function prepare(session,options) {
    check(options && typeof options==='object' && !Array.isArray(options) &&
      Object.keys(options).every(k=>keys.has(k)), 'BAD_REQUEST');
    const request={};
    for (const [name,values] of Object.entries(enums)) {
      if (options[name] == null && name!=='action') continue;
      check(values.includes(options[name]), 'BAD_VALUE',name);
      request[name]=options[name];
    }
    for(const key of flags) if(options[key]!=null) {
      check(typeof options[key] === 'boolean','BAD_VALUE',key);
      request[key]=options[key];
    }
    for(const key of ['steps','interval']) if(options[key]!=null) {
      check(Number.isInteger(options[key]) && options[key]>=1 && options[key]<=10000000,'BAD_VALUE',key);
      request[key]=options[key];
    }
    if(options.takeCacheGiB!=null) {
      const n=options.takeCacheGiB;
      check(Number.isSafeInteger(n) && n>=0 && n<=64,'BAD_VALUE','takeCacheGiB');
      request.takeCacheGiB=n;
    }
    if(options.origin != null) {
      check(typeof options.origin==='string' && options.origin.length<=4096,'BAD_VALUE','origin');
      request.origin=options.origin.trim();
    }
    if (request.action!=='probe') {
      check(typeof options.language==='string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(options.language),'BAD_LANGUAGE');
      request.language=options.language;
      if(request.action!=='validate') check(request.authorized && request.origin,'UNAUTHORIZED');
    }
    if(options.groups!=null) {
      const groups=options.groups;
      check(typeof groups==='object' && !Array.isArray(groups) && Object.keys(groups).length<=50000 &&
        Object.entries(groups).every(([k,v])=>k.length<=256 && typeof v==='string' && v.length<=256) &&
        Buffer.byteLength(JSON.stringify(groups))<3*1024**2,'BAD_GROUPS');
      request.groups=groups;
    }
    for (const key of pathKeys) {
      if (options[key] == null || options[key]==='') continue;
      request[key]=await authorize(session,key,options[key]);
    }
    if (request.companion) {
      check(request.companionConfirmed===true,'COMPANION_RIGHTS');
      check(request.target==='acoustic' && !request.smoke &&
        ['prepare','train','export','estimate'].includes(request.action),'COMPANION_TARGET');
    }
    const python=request.python || (await defaults(session)).python;
    delete request.python;
    check(python,'BAD_PYTHON');
    if (request.action!=='probe') {
      check(request.workspace,'NO_WORKSPACE');
      check(request.action==='validate' ? request.bank : request.source,request.action==='validate'?'NO_BANK':'NO_SOURCE');
    }
    if(request.workspace)await checkWorkspace(request);
    return {python,request};
  }
  async function checkWorkspace(request) {
    for(const other of [request.source,request.repo,request.vocoderRepo,request.vocoder,
      engineDir(),Paths.diffsingerVoicebanksDir(),Paths.tempDir()].filter(Boolean)) {
      check(!inside(request.workspace,other) && !inside(other,request.workspace),'OVERLAP');
    }
    // Reject redirected task roots, including the lock file. Existing
    // checkpoints and the user's raw recordings stay in independent trees.
    for(const part of ['.studio.lock','reports','tasks','checkpoints','epochs','cache','exports','datasets']) {
      const p=path.join(request.workspace,part);
      const st=await fs.lstat(p).catch(e=>{if(e.code!=='ENOENT')throw e;});
      if (st) check(!st.isSymbolicLink() && (part==='.studio.lock'?st.isFile()&&st.nlink===1:st.isDirectory()),'UNSAFE_PATH',part);
    }
    const space=await fs.statfs(request.workspace);
    check(space.bavail*space.bsize>64*1024**2,'NO_SPACE');
  }
  return {pick,defaults,prepare,authorize,checkWorkspace,grant};
}
module.exports={createPaths,inside,check,localPath,entry};
