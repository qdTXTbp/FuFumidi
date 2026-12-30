// Confined to new, disposable profiles created by scripts/e2e/lib.mjs.
// Only native picker results and hidden-window captures are supplied here.
const path=require('node:path'),fs=require('node:fs'),{app,dialog,Tray}=require('electron');
const dir=process.env.FUFUMIDI_E2E_DATA_ROOT;
const root=path.resolve(__dirname,'../../..');
const artifacts=path.join(root,'scripts','e2e','artifacts');
if(process.env.FUFUMIDI_E2E!=='1'||process.env.FUFUMIDI_E2E_HIDDEN!=='1'||!dir||
    !/^data-\d+$/.test(path.basename(dir))||path.dirname(dir)!==artifacts||
    fs.realpathSync(dir)!==path.join(fs.realpathSync(artifacts),path.basename(dir)))throw Error('Isolated QA only');
const note=msg=>fs.appendFileSync(path.join(dir,'lifecycle.txt'),msg+'\n');
const tip=Tray.prototype.setToolTip;
Tray.prototype.setToolTip=function(...args){note('TRAY');return tip.apply(this,args)};
app.on('browser-window-created',(_,win)=>{
  note('created visible='+win.isVisible());
  win.on('show',()=>note('SHOW'));
});
app.setAppPath(root);app.setVersion(require(path.join(root,'package.json')).version);
app.on('browser-window-created',(_,win)=>{
  win.webContents.setBackgroundThrottling(false);
  // A native fullscreen transition may reveal a hidden BrowserWindow. Exercise
  // only the app's immersive layout, never take over the user's display.
  if(process.env.FU_NO_CAPTURE && !win.isVisible()){
    let fullscreen=false;
    win.setFullScreen=value=>{
      if(fullscreen===!!value)return;
      fullscreen=!!value;
      note('isolated immersive '+(fullscreen?'enter':'leave'));
      win.emit(fullscreen?'enter-full-screen':'leave-full-screen');
    };
    win.isFullScreen=()=>fullscreen;
  }
  if(process.env.FU_CLOSE_TEST){
    // The OS tray is never registered in this fixture. Exercise the real close
    // controller in a hidden BrowserWindow with an isolated preference store.
    const {readSettings,writeSettings}=require(path.join(root,'main/settings'));
    const {attachWindowClose}=require(path.join(root,'main/window-close'));
    const hide=win.hide.bind(win);
    win.hide=(...args)=>{note('hide requested');return hide(...args);};
    const mode=process.env.FU_CLOSE_TEST;
    attachWindowClose({win,app,readSettings,writeSettings,hasTray:()=>mode!=='no-tray',
      hasTasks:()=>mode==='busy',dialog:{
        showMessageBox:async()=>{note('unexpected native fallback');return {response:2,checkboxChecked:false};},
      }});
  }
  if(process.env.FU_NO_CAPTURE) {
    // Keep native layout and paint ticking without taking a frame or exposing
    // the window. A fully occluded desktop may otherwise suppress animation.
    const timer=setInterval(()=>{if(!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.invalidate()},40);
    timer.unref();
    win.once('closed',()=>clearInterval(timer));
    return;
  }
  if(!process.env.FU_SKIP_REPAINT){
    let pending=false;
    // A hidden window can stop requesting frames after a few vsyncs.
    // The usual 125 ms nudge introduces an artificial gap in HUD readings.
    const refresh=setInterval(async()=>{
      if(win.isDestroyed()){clearInterval(refresh);return}
      if(pending||busy||capturing)return;
      pending=true;
      try{await win.webContents.capturePage({x:0,y:0,width:2,height:2},{stayHidden:true,stayAwake:true});}
      catch{}finally{pending=false;}
    },process.env.FU_PROFILE ? 1000/60 : 125)
  }
  win.setBounds({x:0,y:0,width:1440,height:900});
  const marker=path.join(dir,'capture.json');
  const record=path.join(dir,'record.json');
  let capturing=false;
  setInterval(async()=>{
    if(capturing||!fs.existsSync(record)||win.isDestroyed())return;
    capturing=true;
    const start=performance.now();
    const frames=[];
    try{
      const opts=JSON.parse(fs.readFileSync(record,'utf8'));
      if (!Number.isFinite(opts.duration)||opts.duration<1||opts.duration>45000||!(opts.fps>0&&opts.fps<=60)) throw Error('Bad recording bounds');
      while(!win.isDestroyed()&&performance.now()-start<Math.min(45000,opts.duration)&&fs.existsSync(record)){
        const t=performance.now();
        const img=await Promise.race([win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true}),new Promise(r=>setTimeout(r,300,null))]);if(!img)continue;
        if(!img.isEmpty()){
          const ms=performance.now()-start;
          fs.writeFileSync(path.join(dir,'frame'+frames.length+'.jpg'),img.toJPEG(92));
          frames.push(ms);
        }
        await new Promise(res=>setTimeout(res,Math.max(1,1000/Math.min(opts.fps||30,60)-(performance.now()-t))));
      }
      fs.writeFileSync(path.join(dir,'frames.json'),JSON.stringify(frames));

     }catch(e){ fs.writeFileSync(path.join(dir,'record-error.txt'),String(e)); }finally{capturing=false;fs.rmSync(record,{force:true})}
  },25);
  let busy=false;
  setInterval(async()=>{
    if(busy||!fs.existsSync(marker)||win.isDestroyed())return;
    busy=true;
    try{
      const clip=JSON.parse(fs.readFileSync(marker,'utf8'));
      for(const k in clip)clip[k]=Math.round(clip[k]);
      await win.webContents.capturePage({x:0,y:0,width:2,height:2},{stayHidden:true,stayAwake:true});
      const img=await win.webContents.capturePage(clip.width?clip:undefined,{stayHidden:true,stayAwake:true});
      if(img.isEmpty())return;
      fs.writeFileSync(path.join(dir,'capture.png'),img.toPNG());fs.unlinkSync(marker);
    }catch(e){console.error(e)}finally{busy=false}
  },80);
});

dialog.showSaveDialog=async(...args)=>{
  if(!args.at(-1).filters?.some(f=>f.extensions?.includes('mp4')))return {canceled:true};
  const filePath=path.join(dir,'video-'+Date.now()+'.mp4');
  fs.appendFileSync(path.join(dir,'saved.txt'),filePath+'\n');
  return {canceled:false,filePath};
};
dialog.showOpenDialog=async()=>{
  const request=path.join(dir,'files.json');
  if(!fs.existsSync(request))return {canceled:true,filePaths:[]};
  const files=JSON.parse(fs.readFileSync(request,'utf8'));fs.unlinkSync(request);
  const base=fs.realpathSync(path.join(dir,'fixtures'))+path.sep;
  if(!Array.isArray(files)||files.some(p=>!fs.realpathSync(p).startsWith(base)))throw Error('Only local QA fixtures may be selected');
  return {canceled:false,filePaths:files};
};
// Only this fresh, verified E2E data directory can request a graceful shutdown.
const stop=path.join(dir,'finish-qa');
const shutdown=fs.watch(dir,(_type,file)=>{
  if(file!=='finish-qa'||!fs.existsSync(stop)||fs.readFileSync(stop,'utf8')!=='quit')return;
  shutdown.close();
  app.quit();
});
app.once('will-quit',()=>{shutdown.close();note('will quit')});
// A hidden Chromium window may throttle rAF to 1 Hz even when timers are
// unthrottled. Ask Electron to drive a real offscreen surface for timing
// checks. No pixel reads, picture captures, synthetic clocks or render hooks.
if(process.env.FU_OFFSCREEN_HZ){
  const hz=Number(process.env.FU_OFFSCREEN_HZ);
  if(![60,120].includes(hz)||!process.env.FU_NO_CAPTURE||!process.env.FU_SKIP_REPAINT)
    throw Error('Offscreen timing requires no-capture QA, 60 or 120 Hz');
  const windows=require(path.join(root,'main/window.js')),create=windows.createWindow;
  windows.createWindow=options=>create({...options,BrowserWindow:new Proxy(options.BrowserWindow,{
    construct(Window,[config]){
      if(config.show!==false)throw Error('Offscreen QA must be hidden');
      const win=new Window({...config,webPreferences:{...config.webPreferences,offscreen:true}});
      const web=win.webContents;
      if(!web.isOffscreen())throw Error('Offscreen rendering unavailable');
      web.setFrameRate(hz);
      note('offscreen Hz='+web.getFrameRate());
      const target=path.join(dir,'resources.jsonl');
      const poll=setInterval(()=>{
        if(win.isDestroyed())return;
        const processes=app.getAppMetrics().map(p=>({
          pid:p.pid,created:p.creationTime,type:p.type,cpuSeconds:p.cpu.cumulativeCPUUsage,
          workingSetKiB:p.memory.workingSetSize,privateKiB:p.memory.privateBytes
        }));
        fs.appendFileSync(target,JSON.stringify({at:Date.now(),processes})+'\n');
      },1000);
      poll.unref();
      win.once('closed',()=>clearInterval(poll));
      return win;
    }
  })});
}
require(path.join(root,'main.js'));
