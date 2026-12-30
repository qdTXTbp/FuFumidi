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
require(path.join(root,'main.js'));
