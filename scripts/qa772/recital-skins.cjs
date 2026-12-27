// node scripts/qa772/recital-skins.cjs
// Render the production score canvas in a hidden, sandboxed Electron window.
// No song, external images, installation files or production profile involved.
require('../../main/stdio').guardOutputPipes();
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),dir=path.resolve(__dirname,'../e2e/artifacts/recital-cards');
async function main(){
  fs.mkdirSync(dir,{recursive:true});
  if(!process.versions.electron){
    const esbuild=require(path.join(root,'frontend/node_modules/esbuild'));
    const dot=require('node:url').pathToFileURL(path.join(root,'frontend/src/core/dot-motion.js')).href;
    esbuild.buildSync({bundle:true,define:{'import.meta.url':JSON.stringify(dot)},format:'esm',logLevel:'error',platform:'browser',outfile:path.join(dir,'drawing.js'),stdin:{
      resolveDir:path.join(root,'frontend/src/core/rhythm'),contents:
        'import * as art from "./stage-art.js"; import * as themes from "./theme.js";'+
        'import {layout} from "./recital-paint.js"; import {renderer} from "./draw.js";'+
        'window.rh={art,themes,layout,renderer};'
    }});
    fs.writeFileSync(path.join(dir,'drawing.html'),'<meta charset="utf-8"><script type="module" src="drawing.js"></script>');
    const env={...process.env,FUFUMIDI_E2E:'1',FUFUMIDI_E2E_HIDDEN:'1',FUFUMIDI_E2E_DATA_ROOT:path.join(dir,'isolated')};
    delete env.ELECTRON_RUN_AS_NODE;
    const result=spawnSync(require('electron'),[__filename,'--force-device-scale-factor=1','--user-data-dir='+path.join(dir,'profile')],{
      cwd:root,env,windowsHide:true,timeout:90000,stdio:'ignore'
    });
    if(result.error)throw result.error;
    const stats=JSON.parse(fs.readFileSync(path.join(dir,'drawing-report.json'),'utf8'));
    console.log(stats);
    process.exitCode=result.status||Number(!stats.ok);
    return;
  }
  const {app,BrowserWindow}=require('electron');
  app.setPath('userData',path.join(dir,'profile'));
  app.disableHardwareAcceleration();
  await app.whenReady();
  const win=new BrowserWindow({width:1440,height:900,show:false,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false}});
  const faults=[];
  win.webContents.on('console-message',(_e,details)=>{if(details.level==='error')faults.push(details.message.slice(0,200));});
  await win.loadFile(path.join(dir,'drawing.html'));
  if(faults.length)throw Error(faults.join(" / "));
  const report=await win.webContents.executeJavaScript('('+stageQA.toString()+')()');
  for(const [key,data] of Object.entries(report.files)){
    if(!/^[a-z0-9-]+$/.test(key))throw Error('Unexpected render name');
    fs.writeFileSync(path.join(dir,key+'.png'),Buffer.from(data,'base64'));
  }
  delete report.files;
  fs.writeFileSync(path.join(dir,'drawing-report.json'),JSON.stringify(report));
  app.exit(0);
}
async function stageQA(){
  const {art,themes,layout,renderer}=window.rh;
  const {THEMES,THEME_CATALOG,preset,importTheme,themePackage}=themes;
  const check=(v,m)=>{if(!v)throw Error(m);};
  const files={},frames=new Set(),cards=new Set();
  function make(w,h){const cv=document.createElement('canvas');cv.width=w;cv.height=h;return cv;}
  const save=(cv,name)=>{files[name]=cv.toDataURL().split(',')[1];};
  const sheet=make(4*384,7*272),ctx=sheet.getContext('2d');
  const grid=make(4*356,7*225),g=grid.getContext('2d');
  for(const c of [ctx,g]){
    c.fillStyle='#182238';c.fillRect(0,0,c.canvas.width,c.canvas.height);
    c.fillStyle='#fbf5e3';c.font='600 17px "Microsoft YaHei"';c.textAlign='center';
  }
  let touched=0,roundtrips=0;
  check(new Set(THEME_CATALOG.map(v=>v.id)).size===THEMES.length,'one tile per theme');
  check(THEME_CATALOG.length===51&&THEME_CATALOG[21].source===50,'extended gallery order');
  for(const theme of THEME_CATALOG){
    const roundtrip=await importTheme(await themePackage(theme));
    check(theme.id===roundtrip.id&&theme.source===roundtrip.source,'roundtrip source');roundtrips++;
    for(const [w,h] of [[3840,2400],[1440,900],[1024,690]])for(const mode of ['line','arc','fan']){
      const temp={...theme,layout:mode,arc:mode==='line'?0:4};
      const geo=layout(w,h,temp,{});
      for(let i=0;i<6;i++){
        check(Math.abs(geo.x(i)-.5*w-geo.slot*(i-2.5))<1e-4,'horizontal centre');
        check(Math.abs(geo.y(i)-geo.floor-themes.arcAt(temp,i,h))<1e-4,'vertical centre');
        touched++;
      }
      if(theme.source>=25&&mode==='line'){
        check(Math.abs(geo.floor/h-.857)<1e-5,'floor fraction');
        check(Math.abs(geo.x(0)/w-.171)<1e-5,'first lane fraction');
      }
    }
    if(theme.source<25)continue;
    const idx=THEME_CATALOG.indexOf(theme),x=idx%4,y=Math.floor(idx/4);
    const view=make(1280,800),paint=view.getContext('2d');
    art.drawDesign(paint,1280,800,theme);frames.add(view.toDataURL('image/jpeg',.71));
    ctx.drawImage(view,384*x,272*y,384,240);
    ctx.fillText(theme.name,384*x+192,272*y+23+240);
    if([25,29,34,42,48,50].includes(theme.source))save(view,'score-'+theme.source);
    const tile=make(412,208),cc=tile.getContext('2d');cc.scale(2,2);art.drawSwatch(cc,206,104,theme);
    cards.add(tile.toDataURL('image/jpeg',.72));g.drawImage(tile,356*x,225*y,352,184);
    g.fillText(theme.name,356*x+178,225*y+210);
  }
  check(frames.size===26&&cards.size===26,'26 distinct stage and gallery frames');
  check(preset().source===34,'new profile defaults to the contract design');
  const personal={...preset(50),background:{type:'image',url:'private:fixture'},sample:'private:sample'};
  const clean=await themePackage(personal);
  check(!JSON.stringify(clean).includes('private:'),'theme export must not contain local media');
  for(const changed of [
    {...clean,theme:{...clean.theme,background:personal.background}},
    {...clean,theme:{...clean.theme,source:34}},
    {...clean,theme:{...clean.theme,keys:clean.theme.keys.slice(1)}},
    {...clean,localPath:'private:filename'}
  ]){
    let invalid=false;
    try{await importTheme(changed);}catch{invalid=true;}
    check(invalid,'unexpected or unverified package data accepted');
  }
  const userTheme={theme:preset(10)},override={theme:preset(9)},temporary={theme:preset(8)};
  const selected={global:userTheme,songs:{chamber:override}};
  check(themes.chooseLook(selected,'unseen')===userTheme&&themes.chooseLook(selected,'chamber')===override&&themes.chooseLook(selected,'chamber',temporary)===temporary,'user scope priority');
  // Use the two spare grid cells for the alternate geometry and a custom tint.
  const custom={...preset(50),layout:'fan',arc:3.45};
  custom.keys=custom.keys.map((k,i)=>({...k,shape:i%2?'diamond':'pearl'}));
  const edited=await importTheme(await themePackage(custom));
  check(edited.source===50&&edited.holdColor===custom.holdColor&&edited.keys[3].shape==='diamond','custom shape');
  const last=make(1280,800),ec=last.getContext('2d');
  art.drawDesign(ec,1280,800,edited);
  ctx.drawImage(last,768,272*6,384,240);ctx.fillText(edited.name+' · 自定义',960,272*6+263);
  art.drawDesign(ec,1280,800,preset(),{noteMode:'easy'});
  ctx.drawImage(last,1152,272*6,384,240);ctx.fillText(preset().name+' · 简易',1344,272*6+263);
  g.drawImage(last,1068,225*6,352,184);g.fillText(preset().name+' · 简易',1246,225*6+210);
  art.drawDesign(ec,1280,800,edited);
  g.drawImage(last,712,225*6,352,184);g.fillText(edited.name+' · 自定义',890,225*6+210);
  save(sheet,'score-collection');save(grid,'gallery-collection');
  for(const mode of ['easy','normal','hard']){
    const view=make(1024,690);
    art.drawDesign(view.getContext('2d'),1024,690,preset(),{noteMode:mode,veil:mode==='hard'});
    save(view,'assist-'+mode);
  }
  // The app renderer runs on the same clock in both four- and six-key
  // modes. Pixel comparisons check that the middle of the veil hides note
  // heads AND sustain beams without masking the judgement track or keys.
  const probes=[];
  const cv=make(800,600);
  cv.style.cssText='width:800px;height:600px';document.body.appendChild(cv);
  const run=renderer(cv),w=800,h=600;
  const data=()=>cv.getContext('2d').getImageData(0,0,w,h).data;
  const diff=(a,b,from=0,to=1)=>{
    let changed=0;
    for(let i=4*w*Math.round(from*h),end=4*w*Math.round(to*h);i<end;i+=4){
      if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2]||a[i+3]!==b[i+3])changed++;
    }
    return changed;
  };
  for(const lanes of [4,6]){
    const sim={
      lanes,mode:'fall',options:{speed:1,device:'keyboard',reduceMotion:true,veil:false},
      now:0,show:{camera:'wide',effect:'none'},music:{bars:[]},
      chart:{targets:[]},stats:{combo:0},hits:[],holds:new Map(),status:new Uint8Array(64),
      begin:0,limit:0,window:140,visualAt:()=>true
    };
    const opts={theme:preset(50),focus:true,media:true,keys:lanes===4?['KeyD','KeyF','KeyJ','KeyK']:['KeyA','KeyS','KeyD','KeyJ','KeyK','KeyL'],beat:500,feel:{delta:true}};
    const capture=(items,veil=false,noteMode='normal')=>{
      sim.options.veil=veil;sim.options.noteMode=noteMode;
      sim.chart.targets=items;sim.limit=items.length;
      run(sim,opts);return data();
    };
    const clean=capture([]);
    const tap=[{at:lanes===4?703:919,end:971,lane:1,kind:'tap',pitch:61}];
    const dim=capture(tap,true);
    check(diff(clean,dim)===0,lanes+'K tap hidden over veil');
    const areas=['hard','normal','easy'].map(m=>diff(clean,capture(tap,false,m)));
    check(areas[0]>0&&areas[0]<areas[1]&&areas[1]<areas[2],lanes+'K accessibility size '+areas);
    const hold=[{at:85,end:1500,lane:1,kind:'hold',pitch:61}];
    const all=capture(hold,false,'hard');
    const cut=capture(hold,true,'hard');
    const middle=diff(clean,all,.42,.57),masked=diff(clean,cut,.42,.57);
    check(middle>30&&masked===0,lanes+'K beam '+middle+'/'+masked);
    check(diff(clean,cut,.15,.31)>0&&diff(clean,cut,.78,.9)>0,lanes+'K both hold ends');
    check(diff(cut,all,.85,1)===0,lanes+'K unchanged line');
    check(diff(clean,capture([],true))===0,lanes+'K veil mutates empty scene');
    capture(hold,true,'hard');
    save(cv,'veil-'+lanes+'k');
    sim.hits=[{lane:1,at:-60,points:1,grade:'perfect',delta:22,release:-26}];
    const early=capture([],false,'hard');sim.hits[0].release=58;
    check(diff(early,capture([],false,'hard'))>0,lanes+'K release timing feedback');
    probes.push({lanes,areas,middle,masked});
  }
  // Recreate a simultaneous missed tap, missed hold and successful tap.
  // The missed chord gets two separate pulses and one worst-grade label.
  const stage=make(1360,850),pen=stage.getContext('2d',{willReadFrequently:true});
  const demo={theme:preset(45),beat:500,feel:{delta:true},grades:{perfect:'完美',good:'良好',ok:'旧档',miss:'错失'}};
  const shape=layout(1360,850,demo.theme,{});
  const misses=[
    {at:-205,lane:1,kind:'tap',end:-205},{at:-205,lane:4,kind:'hold',end:690},
    {at:-205,lane:3,kind:'tap',end:-205},{at:760,lane:2,kind:'hold',end:2110}
  ];
  const state={
    lanes:6,mode:'fall',options:{speed:1,device:'keyboard',noteMode:'normal'},now:0,
    show:{camera:'wide',effect:'none'},music:{bars:[]},chart:{targets:misses},stats:{combo:0},
    hits:misses.slice(0,3).map((t,i)=>({index:i,at:-72,points:i===2?2:0,grade:i===2?'perfect':'miss',kind:t.kind,lane:t.lane})),
    holds:new Map(),status:new Uint8Array([2,2,2,0]),begin:0,limit:4,window:140,visualAt:()=>true
  };
  const words=[],fill=pen.fillText.bind(pen);
  pen.fillText=(...args)=>{words.push(args[0]);fill(...args);};
  function repaint(){
    words.length=0;
    art.stageBackdrop(pen,1360,850,demo.theme,state.now,0);
    art.drawSix(pen,1360,850,state,demo,t=>'ASDJKL'[t.lane]);
  }
  repaint();save(stage,'judgment-miss');
  const sampled=[0,1,4,5].map(k=>Array.from(pen.getImageData(shape.x(k),shape.y(k),1,1).data.slice(0,3)));
  check([1,2].every(i=>sampled[i][0]>sampled[i][1]+60),'red missed keys '+sampled);
  check([0,3].every(i=>Math.min(...sampled[i])>197),'undisturbed pearl keys '+sampled);
  check(words.filter(t=>t==='错失').length===1&&!words.includes('完美'),'shared worst grade '+words);
  const tailRegion=()=>pen.getImageData(shape.x(4)-20,550,40,102).data;
  const stale=tailRegion();
  state.hits=[];state.now=10;repaint();
  const playing=tailRegion();
  state.now=720;repaint();const expired=tailRegion();
  let kept=0,vanished=0;
  for(let i=0;i<stale.length;i+=4){
    if(Math.abs(stale[i]-playing[i])<18)kept++;
    if(Math.abs(playing[i]-expired[i])>24)vanished++;
  }
  check(kept>3000&&vanished>50,'missed hold tail lifetime '+kept+'/'+vanished);
  state.now=0;state.options.noteMode='hard';
  state.hits=[{index:0,at:-60,grade:'ok',kind:'tap',points:1,lane:1}];
  repaint();check(words.includes('良好')&&!words.includes('旧档'),'legacy intermediate grade combined');
  state.hits=[{index:1,at:-60,grade:'perfect',kind:'hold',release:-17,points:2,lane:4}];
  repaint();check(words.includes('完美')&&words.includes('-17 ms'),'hard release indicator');
  save(stage,'judgment-release');
  const chord={sampled,kept,vanished};
  // Exercise the dense path on a software canvas. Include a drawn marker
  // outside the lanes to guard against overwriting a local cover image.
  const dark=make(1280,800),c=dark.getContext('2d');
  const marker='#10254f';
  const templ={...preset(),layout:'line'};
  c.fillStyle=marker;c.fillRect(0,0,1280,800);
  art.drawDesign(c,1280,800,templ,{media:true});
  const pixel=c.getImageData(6,5,1,1).data;
  check(pixel[0]===16&&pixel[1]===37&&pixel[2]===79,'user media overwritten');
  const dense=Array.from({length:50},(_,i)=>({
    at:i*48,end:i*48+99,lane:i%6,kind:i%3===1?'hold':'tap'
  }));
  const sim={
    lanes:6,mode:'fall',options:{speed:1,device:'keyboard',reduceMotion:true},
    now:0,show:{camera:'wide',effect:'none'},music:{bars:[]},
    chart:{targets:dense},stats:{combo:0},hits:[],holds:new Map(),status:new Uint8Array(64),
    begin:0,limit:dense.length,window:140,visualAt:()=>true
  };
  const timings=[];
  const opts={theme:preset(34),beat:500,feel:{},slow:true};
  for(let i=0;i<51;i++){
    sim.now=i*8;const start=performance.now();
    art.stageBackdrop(c,1280,800,opts.theme,sim.now,0);
    art.drawSix(c,1280,800,sim,opts,()=>'-');
    c.getImageData(0,0,1,1);
    if(i>=4)timings.push(performance.now()-start);
  }
  timings.sort((a,b)=>a-b);
  save(dark,'dense');
  const software={width:1280,height:800,p50:timings[23],p95:timings[44]};
  return {ok:true,roundtrips,touched,frames:frames.size,cards:cards.size,probes,chord,software,files};
}
main().catch(error=>{
  console.error(error);
  if(process.versions.electron){
    fs.writeFileSync(path.join(dir,'drawing-report.json'),JSON.stringify({ok:false,error:error.stack}));
    require('electron').app.exit(1);
  }else process.exitCode=1;
});
