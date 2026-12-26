'use strict';
// Run with Electron, passing the isolated exercise directory and bundled python.
const {app,BrowserWindow,ipcMain,shell}=require('electron');
const path=require('node:path'), fs=require('node:fs');
const assert=require('node:assert/strict');
const {createTaskCenter}=require('../../main/taskcenter');
const {registerFormatIpc}=require('../../main/format');
const root=path.resolve(__dirname,'../..');
const base=path.resolve(process.argv[2]),exe=path.resolve(process.argv[3]);
const work=fs.mkdtempSync(path.join(base,'pipeline-'));
const logFile=path.join(work,'result.log');
function log(...args) { fs.appendFileSync(logFile,require('node:util').format(...args)+'\n'); }
function fatal(e) {
  try { log('FAIL',e?.stack||String(e)); } finally { app.exit(1); }
}
// Windows GUI launches may outlive the invoking console. Always keep the
// diagnostic file independent of stdout and never display a native QA dialog.
process.on('uncaughtException',fatal);
process.on('unhandledRejection',fatal);
console.log=console.warn=console.error=log;
for(const stream of [process.stdout,process.stderr]) stream.on('error',e=>{ if(e.code!=='EPIPE')fatal(e); });
const dest=path.join(work,'输出 文件');
fs.mkdirSync(dest);
app.setPath('userData',work);
app.commandLine.appendSwitch('mute-audio');
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  const file=path.join(work,'test.html');
  fs.writeFileSync(file,'<!doctype html><meta charset="utf-8"><title>Local</title>');
  const win=new BrowserWindow({width:900,height:700,show:false,
    webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,preload:path.join(root,'preload.js')}});
  let list=[];
  const dialog={showOpenDialog:async(_win,options)=>({filePaths:options.properties.includes('openDirectory')?[dest]:list})};
  const center=createTaskCenter();
  const ipc=registerFormatIpc({win,ipcMain,shell,taskCenter:center,BrowserWindow,dialog,
    engineDir:()=>path.join(root,'engine'),resolvePython:()=>exe});
  await win.loadFile(file);
  const cmd=(fn,...args)=>win.webContents.executeJavaScript('window.fuBridge.formats.'+fn+'(...'+JSON.stringify(args)+')');
  const folder=(await cmd('folder')).folder.id;
  let idx=0;
  async function run(names,format,params={},policy='number',cancel=false) {
    list=names.map(x=>path.resolve(base,x));
    const picked=await cmd('choose');
    assert.equal(picked.files?.length,names.length,JSON.stringify(picked));
    const ids=picked.files.map(x=>x.id);
    const probe=await cmd('inspect',ids[0]);
    assert(probe.ok,JSON.stringify(probe));
    const id='test'+(++idx);
    const work=cmd('run',{id,ids,format,folder,params,policy});
    if(cancel) {
      await new Promise(resolve=>setTimeout(resolve,50));
      assert((await cmd('cancel',id)).canceled);
    }
    const result=await work;
    log(format,probe.info.kind,JSON.stringify({...result,files:result.files?.map(x=>x.name)}).slice(-340));
    if (cancel) { assert(result.canceled);return result; }
    assert(result.ok,JSON.stringify(result));
    for(const item of result.files)assert(fs.existsSync(item.path));
    return result;
  }
  try {
    for(const [k,p] of [['docx',2],['xlsx',1],['pptx',2]]) {
      const pdf=await run(['乐谱 中文排版.'+k],'pdf');
      assert.equal(pdf.pages,p);
      const txt=await run([pdf.files[0].path],'txt');
      const content=fs.readFileSync(txt.files[0].path,'utf8');
      assert(content.replace(/\s/g,'').includes(k==='docx'?'第二页':k==='xlsx'?'音高':'第一页'),content);
      if (k==='pptx') assert(content.indexOf('第一')<content.indexOf('末页'),content);
    }
    const wav=await run(['示例 视频.mp4'],'wav');
    assert(wav.files[0].size>10000);
    assert((await run(['示例 视频.mp4'],'wav',{},'skip')).skipped);
    await run(['示例 视频.mp4'],'mp4',{width:224});
    await run(['透明页面 4张.pdf'],'png',{pages:'3,1-2',dpi:96});
    for (const fmt of ['zip','7z']) {
      const archive=await run(['透明 印花.png','测试声道.wav'],fmt);
      await run([archive.files[0].path],'test');
      const files=await run([archive.files[0].path],'unpack');
      assert(files.files[0].files===2);
    }
    await run(['示例 视频.mp4'],'webm',{},'number',true);
    assert.equal(fs.readdirSync(dest).filter(x=>x.startsWith('.fufumidi-')).length,0);
    assert.equal((await cmd('run',{id:'bad',ids:['abc'],format:'wav',folder})).error,'expired');
    log('PASS',idx,dest);
  } finally {
    await ipc.close();
    win.destroy();
  }
  app.quit();
}).catch(fatal);
