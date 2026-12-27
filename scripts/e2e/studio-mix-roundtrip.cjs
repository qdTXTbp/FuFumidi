'use strict';
require('../../main/stdio').guardOutputPipes();
// Run with the project's Electron executable and a fresh --user-data-dir.
// No live microphones, user projects, model downloads or system voices.
const { app, BrowserWindow, ipcMain } = require('electron');
process.on('uncaughtException',error=>{ console.error(error);app.exit(1); });
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const temp = fs.mkdtempSync(path.join(app.getPath('temp'), 'mix-roundtrip-'));
process.env.FUFUMIDI_E2E_DATA_ROOT = temp;
const file = path.join(temp, 'session.fufumidi');
const front = path.join(root, 'frontend');
app.disableHardwareAcceleration();
require('../../main/project').registerProjectIpc({
  fs, path, ipcMain,
  dialog: {
    showSaveDialog: async () => ({ canceled:false, filePath:file }),
    showOpenDialog: async () => ({ canceled:false, filePaths:[file] }),
  },
});
const bundle = require(path.join(front,'node_modules/esbuild')).buildSync({
  stdin:{ resolveDir:front, contents:"import {createPinia} from 'pinia'; import {useSingerStore} from './src/stores/singer.ts'; export const fresh=()=>useSingerStore(createPinia());" +
    ['studio_project','studio_mix','studio_lanes','sample_pattern','sample_render','sing_transport','synth_voice'].map(n=>"export * from './src/core/"+n+".js';").join('\n') },
  bundle:true, write:false, format:'iife',globalName:'mixTest',logLevel:'silent',
}).outputFiles[0].text;

async function check() {
  const {fresh,createStudio,studioMidiLane,studioLanes,samplePlan,renderSamplePattern,sampleWav,SingTransport,setActiveVoice}=mixTest;
  const assert=(v,msg)=>{if(!v) throw Error(msg);};
  const rate=48000;
  const store=fresh();
  store.sampleRate=rate;
  store.studio=createStudio('Mix','Keys');
  const song=store.studio.song;
  song.tracks[0].notes.push({start:0,end:240,ch:0,midi:60,vel:90});
  const midi=s=>studioMidiLane(s,rate,()=>true);
  setActiveVoice({mode:'fm'});
  const initial=await midi(song);
  assert(initial && initial===await midi(song),'MIDI cache miss');
  let cancelled=false;
  try { await studioMidiLane(song,rate,()=>false); } catch (e) { cancelled=e.message==='MIDI_RENDER_CHANGED'; }
  assert(cancelled,'Cancelled request returned cached audio');
  setActiveVoice({mode:'pluck'});
  assert(initial!==await midi(song),'MIDI cache reused a different instrument');
  const tone=new AudioBuffer({numberOfChannels:1,length:rate,sampleRate:rate});
  const samples=tone.getChannelData(0);
  for(let i=0;i<rate;i++) samples[i]=.1*Math.sin(2*Math.PI*(i<rate/2?330:660)*i/rate);
  const voice=await window.fuBridge.write('voice.wav',sampleWav(tone));
  store.freezeVoice(store.tracks[0].id,voice,1000,false);
  const sliced=await renderSamplePattern(tone,samplePlan({
    fromMs:0,toMs:1000,cuts:[500],stepBeats:1,repeats:1,steps:[{pad:1},{pad:0}]
  },1000,120));
  const beat=await window.fuBridge.write('slice.wav',sampleWav(sliced));
  store.addAudioTrack(beat,'slice.wav',sliced.duration*1000);
  const mix=async s=>{
    const lanes=[...studioLanes(s),await midi(s.studio.song)];
    assert(lanes.length===3 && lanes.some(it=>it.bus==='voice'),'missing lane '+lanes.map(l=>l?.bus));
    const transport=new SingTransport();
    const count=await transport.load(lanes,{sampleRate:rate,mix:s.meta.mix});
    assert(count===3,'decode '+count+' '+transport.failedTracks);
    for(const lane of transport.lanes) assert(lane.buf.getChannelData(0).some(x=>Math.abs(x)>.001),'silent '+lane.bus);
    return sampleWav(await transport.renderOffline({sampleRate:rate}));
  };
  const before=await mix(store);
  const err=await store.saveProject();
  assert(!err,'save '+err);
  await window.fuBridge.removeInputs();
  const restored=fresh();
  const failure=await restored.openProject();
  assert(!failure,'open '+failure);
  const after=await mix(restored);
  await window.fuBridge.write('final.wav',after);
  assert(before.length===after.length && after.every((x,i)=>x===before[i]),'WAV differs after reopen');
  return after.length;
}
const timer=setTimeout(()=>app.exit(2),30000);
app.whenReady().then(async()=>{
  const html=path.join(temp,'test.html');
  fs.writeFileSync(html,'<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">');
  const win=new BrowserWindow({show:false,webPreferences:{preload:path.join(temp,'bridge.js')}});
  fs.writeFileSync(path.join(temp,'bridge.js'),"const {contextBridge,ipcRenderer:r}=require('electron');contextBridge.exposeInMainWorld('fuBridge',{convert(){},project:{save:p=>r.invoke('project:save',p),open:()=>r.invoke('project:open',{})},readBinary:p=>r.invoke('read',p),write:(n,b)=>r.invoke('write',n,b),removeInputs:()=>r.invoke('remove')})");
  ipcMain.handle('write',(_,n,b)=>{
    if(!['voice.wav','slice.wav','final.wav'].includes(n)) throw Error('name');
    const dest=path.join(temp,n);
    fs.writeFileSync(dest,b,{flag:'wx'});
    return dest;
  });
  ipcMain.handle('read',(_,p)=>{
    if(!fs.realpathSync(p).startsWith(temp+path.sep)) throw Error('outside temp');
    return new Uint8Array(fs.readFileSync(p));
  });
  ipcMain.handle('remove',()=>{for(const name of ['voice.wav','slice.wav'])fs.unlinkSync(path.join(temp,name));});
  await win.loadFile(html);
  const size=await win.webContents.executeJavaScript(bundle+'\n;('+check.toString()+')()');
  console.log('PASS 3 lanes, identical WAV bytes:',size);
  win.destroy();
  fs.rmSync(temp,{recursive:true,force:true});
  clearTimeout(timer);
  app.exit(0);
}).catch(err=>{console.error(err);app.exit(1);});
