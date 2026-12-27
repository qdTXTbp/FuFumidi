// node scripts/qa772/pages.cjs <empty test output directory> [1,24,100,500]
// Run the real Chromium rasterizer, packaged Verovio worker and page IPC in an isolated Electron window.
require('../../main/stdio').guardOutputPipes();
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const dir=path.resolve(process.argv[2]);
const log=x=>fs.appendFileSync(path.join(dir,'report.log'),String(x)+'\n');
async function run(){
  if(!process.versions.electron){
    if(fs.existsSync(dir)) throw new Error('Choose a new test directory');
    fs.mkdirSync(dir,{recursive:true});
    const vite=await import(require('node:url').pathToFileURL(path.join(root,'frontend/node_modules/vite/dist/node/index.js')));
    await vite.build({configFile:false,base:'./',root:__dirname,publicDir:false,logLevel:'error',
      build:{outDir:dir,target:'es2022',rollupOptions:{input:path.join(__dirname,'pages.html')}}});
    fs.mkdirSync(path.join(dir,'vendor'));
    for(const n of ['vendor/verovio-toolkit-wasm.js','score-engraver.js']){
      fs.copyFileSync(path.join(root,'frontend/public',n),path.join(dir,n));
    }
    if(process.env.FUFU_QA_MODE==='sound'){
      fs.cpSync(path.join(root,'frontend/public/vendor/js-synth'),path.join(dir,'vendor/js-synth'),{recursive:true});
    }
    delete process.env.ELECTRON_RUN_AS_NODE;
    const x=spawnSync(require('electron'),[__filename,dir,process.argv[3]||'1,2,24'],{
      stdio:'ignore',windowsHide:true,timeout:1800000,env:{...process.env,FUFUMIDI_DATA_ROOT:path.join(dir,'isolated')}});
    console.log('score verification:',x.status,x.error?.code,dir);
    process.exitCode=x.status??1;return;
  }
  const {app,ipcMain,BrowserWindow}=require('electron');
  app.setPath('userData',path.join(dir,'profile'));
  app.disableHardwareAcceleration();
  await app.whenReady();
  const dialog={showSaveDialog:async options=>({filePath:path.join(dir,path.basename(options.defaultPath))})};
  require('../../main/score-stream').registerPageJobs({ipcMain,dialog,app});
  ipcMain.handle('probe:midi',async()=>{
    const file=process.env.FUFU_QA_MIDI;
    if(!file||!path.isAbsolute(file)||!/[.]midi?$/i.test(file)||fs.statSync(file).size>128*1024*1024)throw Error('MIDI file required');
    return fs.readFileSync(file);
  });
  ipcMain.handle('probe:bank',async(_,name)=>{
    const file=name==='gm'?path.join(root,'renderer/vendor/soundfonts/GeneralUser.sf2'):
      name==='second'?process.env.FUFU_QA_BANK:null;
    if(!file)return null;
    if(!path.isAbsolute(file)||!/[.]sf2$/i.test(file))throw Error('SF2 required');
    const ab=fs.readFileSync(file);
    return ab.buffer.slice(ab.byteOffset,ab.byteOffset+ab.byteLength);
  });
  const win=new BrowserWindow({width:1280,height:800,show:false,webPreferences:{preload:path.join(__dirname,'probes.cjs'),backgroundThrottling:false}});
  const wc=win.webContents;
  wc.setAudioMuted(true);
  ipcMain.on('probe:log',(_evt,s)=>log(s));
  wc.on('render-process-gone',(_,e)=>{log(e.reason);app.exit(2);});
  wc.on('console-message',(_e,d)=>{if(d.level==='error')log(d.message?.slice(0,200));});
  await win.loadFile(path.join(dir,'pages.html'));
  let peak=0,renderer=0;
  setInterval(()=>{peak=Math.max(peak,process.memoryUsage().rss);renderer=Math.max(renderer,...app.getAppMetrics().filter(x=>x.type==='Tab').map(x=>x.memory.workingSetSize*1024));},300).unref();
  for (const count of process.argv[3].split(',').map(Number)){
    const t=Date.now();
    peak=renderer=0;
    if(!Number.isInteger(count)||count<1||count>1000)throw Error('Page count');
    const expr=process.env.FUFU_QA_MODE==='sound'?'window.soundCheck()':process.env.FUFU_QA_MIDI?'window.localFile('+JSON.stringify(process.env.FUFU_QA_MODE||'part')+')':
      'window.run('+count+','+Number(process.env.FUFU_QA_BARS||1)+')';
    const result=await wc.executeJavaScript(expr+'.catch(e=>({error:e.message,stack:e.stack}))');
    log(JSON.stringify({count,ms:Date.now()-t,peak,renderer,result}));
    if(result.error) throw Error(result.error);
  }
  log('COMPLETE');app.exit(0);
}
run().catch(e=>{
  if(process.versions.electron){log(e.stack);require('electron').app.exit(1);}
  else {console.error(e);process.exitCode=1;}
});
