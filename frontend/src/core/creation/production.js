import {ensure,toMidi} from './document.js';
import {sha256} from './repository.js';
import {renderSource,soloSong} from './render.js';
import {songToMusicXML} from '../musicxml_out.js';
import {makeDawprojectFiles,songToDawprojectModel,verifyDawproject} from '../dawproject.js';
import {getAppVersion} from '../version.js';
import {activeVoice,SYNTH_MODELS} from '../synth_voice.js';
import {activeSf2Source} from '../sf2render.js';
import {renderAudioBuffer} from '../midi_offline.js';
import {normalizeLoudness,applyLimiter,encodeWav} from '../export_audio.js';
import {t} from '../i18n.js';

export const types=Object.freeze({
  midi:'MIDI 1',midi0:'MIDI 0',musicxml:'MusicXML',mxl:'MXL',daw:'DAWproject',pdf:'PDF',png:'PNG · ZIP',
  wav:'WAV',flac:'FLAC',mp3:'MP3',aac:'AAC',m4a:'M4A',ogg:'OGG',opus:'Opus',stems:'WAV × ZIP',
  mp4:'MP4',webm:'WebM',level:'.fulevel',
});
export const presetFormats=Object.freeze({
  edit:['midi','musicxml','daw'],listen:['wav','flac','mp3'],parts:['wav','stems','midi'],
  score:['mxl','pdf','png'],stage:['mp4','level'],complete:['midi','musicxml','pdf','wav','stems','mp4','level'],
});
export const defaultOptions=()=>({formats:[...presetFormats.edit],rate:44100,bits:24,kbps:192,channels:2,gain:1,
  lufs:0,tail:1.5,mode:'auto',fps:30,crf:20,height:720,scene:'performance',level:6,lanes:6,credit:'',allow:false});
const audio=['wav','flac','mp3','m4a','aac','ogg','opus'];
const movie=['mp4','webm'];
const scores=['musicxml','mxl','pdf','png'];
const mb=1024**2;
const u8=s=>new TextEncoder().encode(s);
export function requirements(list) {
  const video=list.some(k=>movie.includes(k)),mix=video||list.some(k=>audio.includes(k));
  return {mix,video,sound:mix||list.includes('stems'),score:list.some(k=>scores.includes(k)),
    pages:list.includes('pdf')||list.includes('png'),level:list.includes('level'),stems:list.includes('stems')};
}

export function estimateWork(rendered,options) {
  const formats=options.formats,needs=requirements(formats);
  const notes=rendered?.stems?.length||0;
  const sec=(rendered?.seconds||0)+options.tail;
  const samples=Math.ceil(sec*options.rate),frames=Math.ceil(samples/options.rate*options.fps);
  const wav=samples*options.channels*options.bits/8+44;
  let bytes=0;
  for(const k of formats){
    if(k==='wav')bytes+=wav;
    else if(k==='stems')bytes+=wav*notes;
    else if(k==='flac')bytes+=wav*.7;
    else if(audio.includes(k))bytes+=sec*options.kbps*125;
    else if(movie.includes(k))bytes+=frames*options.height**2*.05;
  }
  let error='';
  if(!rendered||!notes)error='noNotes';
  else if(!formats.length||formats.some(k=>!Object.hasOwn(types,k)))error='selectFormat';
  else if(formats.includes('flac')&&options.bits===32)error='flacDepth';
  else if(needs.stems&&notes>128)error='stemsLimit';
  else if(needs.video&&frames>180000)error='frames';
  else if(needs.sound&&samples*options.channels>256*mb)error='tooLarge';
  else if(needs.score&&!rendered.stems.some(stem=>!stem.drum))error='noPitched';
  return {bytes,frames,wav,samples,sec,needs,error};
}

export function captureBank(mode){
  const voice={...activeVoice()};
  const bank=SYNTH_MODELS.includes(mode)?null:activeSf2Source();
  const name=bank?String(bank).split(/[\\/]/).at(-1).slice(0,90):mode==='auto'?voice.mode:mode;
  return {voice,soundfont:bank,name};
}
export async function masterWav(song,options,bank,signal,progress,stem=false) {
  signal.throwIfAborted();
  const buffer=await renderAudioBuffer(song,{rate:options.rate,scale:1,mode:options.mode,
    tail:options.tail,soundfont:bank.soundfont,strictSoundfont:true,voice:bank.voice,
    startSec:0,endSec:song.totalSec,checkCancelled:()=>signal.throwIfAborted(),onProgress:progress});
  signal.throwIfAborted();
  let channels=[buffer.getChannelData(0),buffer.getChannelData(1)];
  if(options.channels===1){
    const [left,right]=channels;
    for(let i=0;i<left.length;i++)left[i]=(left[i]+right[i])*.5;
    channels=[left];
  }
  if(options.gain!==1)for(const ch of channels)for(let i=0;i<ch.length;i++)ch[i]*=options.gain;
  if(!stem&&options.lufs)channels=normalizeLoudness(channels,options.rate,{targetLufs:options.lufs}).channels;
  else if(!stem)channels=applyLimiter(channels,options.rate,{ceilingDb:-1}).channels;
  signal.throwIfAborted();
  return encodeWav(channels,options.rate,{bitDepth:options.bits,dither:options.bits===16});
}

async function scorePages(xml,parts,spec,send,signal,progress){
  const [{createEngraver},{loadVerovio},{publishPages}]=await Promise.all([
    import('../score-engraver.js'),import('../verovio-load.js'),import('../score-publish.js')]);
  const engraver=createEngraver(loadVerovio),pages=[];
  const abort=()=>engraver.stop();
  signal.addEventListener('abort',abort,{once:true});
  try {
    const ok=await engraver.render(xml,{
      pageWidth:2100,pageHeight:Math.max(2970,parts*230),scale:48,adjustPageHeight:true,
      pageMarginLeft:36,pageMarginRight:36,pageMarginTop:48,pageMarginBottom:40,
      footer:'none',header:'none',spacingLinear:.29,spacingNonLinear:.6,spacingStaff:8,spacingSystem:6,condense:'none',
    },(svg,n,count)=>{
      ensure(n===pages.length+1&&count<=10000,'pages');
      pages.push(svg);progress(t('正在排版'),n/count*.28);
    },()=>!signal.aborted);
    signal.throwIfAborted();
    ensure(ok&&pages.length,'pages');
  }finally{signal.removeEventListener('abort',abort);engraver.stop();}
  const bridge={scorePages:page=>send('page',{page})};
  const modes=spec.formats.filter(k=>['pdf','png'].includes(k));
  for(let i=0;i<modes.length;i++){
    const mode=modes[i]==='png'?'zip':'pdf';
    await publishPages(bridge,pages,spec.name,mode,signal,(label,page,total)=>{
      const portion=mode==='pdf'?(label===t('正在校验')?.7+.3*page/total:.7*page/total):page/total;
      progress(label+' '+page+'/'+total,.28+.72*(i+portion)/modes.length);
    },spec.sourceHash);
  }
}
export async function chartBytes(bytes,options,signal,progress=()=>{}) {
  const [{decodeScore},{makePack,openPack},{autoChart}]=await Promise.all([
    import('../rhythm/score.js'),import('../rhythm/package.js'),import('../rhythm/chart.js')]);
  const music=await decodeScore(bytes,{title:options.name});
  const chart=await autoChart(music,{mode:'fall',lanes:options.lanes,level:String(options.level)},async n=>{
    signal.throwIfAborted();progress(n/100);
  });
  Object.assign(chart,{source:'custom',level:String(options.level),title:options.name.slice(0,70),author:options.credit.slice(0,48),scene:'night'});
  ensure(chart.targets.length>0,'noNotes');
  const {body}=await makePack({chart,bytes,music,kind:'standard',rights:options.allow,
    credit:options.credit,id:'work-'+(await sha256(bytes)).slice(0,24)+'-'+options.lanes+'-'+options.level});
  await openPack(body,async()=>null);
  return body;
}

// Integer frame indices drive the score clock. There is no captureStream clock
// or wall-time playback, so switching pages cannot introduce drift.
export function moviePainter(canvas,song,options,draw) {
  const h=options.height,w=h/9*16;
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d',{alpha:false}),k=h/540;
  const cfg={state:{},theme:({performance:'studio',midnight:'aurora',paper:'minimal'})[options.scene],
    layout:{pedal:true,keyboard:17},fx:{scrollSpeed:1.4,latencyMs:0},ssaa:1};
  return sec=>{
    const tick=song.secToTick(sec);
    ctx.save();ctx.scale(k,k);
    draw(ctx,960,540,song,tick,cfg);
    ctx.restore();
  };
}
async function moviePages(song,spec,send,signal,progress){
  const {drawWaterfall2}=await import('../viz/waterfall2.js');
  const canvas=document.createElement('canvas');
  const paint=moviePainter(canvas,song,spec,drawWaterfall2);
  const {frames}=await send('movie');
  try{
    for(let index=0;index<frames;index++){
      signal.throwIfAborted();
      paint(index/spec.fps);
      // Background Chromium tabs may delay asynchronous canvas encodes until
      // the next idle period. Encode one frame synchronously and yield to IPC.
      const png=canvas.toDataURL('image/png').split(',')[1];
      ensure(png,'frames');
      const data=Uint8Array.fromBase64?Uint8Array.fromBase64(png):Uint8Array.from(atob(png),s=>s.charCodeAt(0));
      await send('frame',{index,data});
      if(index%4===0||index+1===frames)progress(index+1,frames);
    }
    await send('endMovie');
  }finally{canvas.width=canvas.height=1;}
}

export async function publishWork(source,options,{
  signal,report=()=>{},bridge=window.fuBridge,rendered=null,prepared={},bank=captureBank(options.mode)
}={}) {
  signal.throwIfAborted();
  const work=rendered||renderSource(source);
  const {song,stems,cut}=work;
  const {error,needs}=estimateWork(work,options);
  ensure(!error,error);
  ensure(options.allow&&(!needs.level||options.credit.trim()),'permission');
  const midi=toMidi(cut,{format:1}),midiHash=await sha256(midi);
  const spec=JSON.parse(JSON.stringify({
    ...options,formats:[...options.formats],name:String(source.name||'MIDI').slice(0,180),
    project:source.id||'',version:source.version||midiHash,sourceHash:source.sha256||midiHash,midiHash,
    stems:needs.stems?stems.length:0,region:source.region,muted:source.muted||[],inputs:source.inputs||[],
    instrument:bank.name,voice:bank.voice
  }));
  let id,finished=false,progress=0;
  const canceled=()=>new DOMException('Canceled','AbortError');
  const cancel=()=>{if(id&&!finished)void bridge.publishWork({id,op:'cancel'}).catch(()=>{});};
  const send=async(op,data={})=>{
    signal.throwIfAborted();
    const r=await bridge.publishWork({op,id,...data});
    if(!r?.ok) {
      if(r?.canceled)throw canceled();
      throw Object.assign(Error(r?.error||'exportFailed'),{detail:r?.detail||''});
    }
    return r;
  };
  const put=async(kind,data,name='')=>{
    const bytes=data instanceof Uint8Array?data:new Uint8Array(data);
    const total=bytes.length;
    ensure(total,'missing');
    const digest=kind==='midi'?midiHash:total<=32*mb?await sha256(bytes):'';
    // Don't send a view backed by a huge buffer, which structured clone copies in full.
    for(let at=0;at<total;at+=4*mb)
      await send('put',{kind,at,total,data:bytes.slice(at,at+4*mb),name,sha256:digest});
  };
  const wants=key=>spec.formats.includes(key),parts=[];
  let sum=0,processed=0;
  function step(label,weight,fn) {parts.push({label,weight,fn});sum+=weight;}
  if(wants('midi'))step('MIDI 1',1,()=>put('midi',midi));
  if(wants('midi0'))step('MIDI 0',1,()=>put('midi0',toMidi(cut,{format:0})));
  if(wants('daw'))step('DAWproject',1,async()=>{
    const model=songToDawprojectModel(song,{title:song.name});
    const {files}=makeDawprojectFiles(model,{appVersion:(await getAppVersion()).replace(/^v/i,'')});
    ensure(verifyDawproject(song,model,files[0].data),'daw');
    await send('archive',{kind:'daw',documents:files.map(f=>u8(f.data))});
  });
  if(needs.score)step(t('乐谱'),needs.pages?5:1,async notify=>{
    const xml=songToMusicXML(song),data=u8(xml);
    if(wants('musicxml'))await put('musicxml',data);
    if(wants('mxl'))await send('archive',{kind:'mxl',documents:[data]});
    if(needs.pages)await scorePages(xml,stems.length,spec,send,signal,notify);
  });
  if(needs.level)step(t('音游谱面'),2,async notify=>{
    const pack=prepared.level||await chartBytes(midi,spec,signal,n=>notify(t('音游谱面'),n));
    await put('level',pack);
  });
  if(needs.mix)step(t('混音'),4,async notify=>{
    const pcm=prepared.wav||await masterWav(song,spec,bank,signal,n=>notify(t('混音'),n));
    await put('wav',pcm);
  });
  if(needs.stems)for(const stem of stems)step(stem.name,2,async notify=>{
    const index=cut.tracks.findIndex(tr=>tr.id===stem.track);
    const single=soloSong(song,index);
    const wav=await masterWav(single,spec,bank,signal,n=>notify(stem.name,n),true);
    await put('stem',wav,stem.name.replace(/^\d+-/,''));
  });
  if(needs.video)step(t('可视化视频'),10,notify=>moviePages(song,spec,send,signal,
    (n,count)=>notify(t('可视化视频')+' '+n+'/'+count,n/count)));
  signal.addEventListener('abort',cancel,{once:true});
  try {
    report(t('选择输出目录'),0);
    const begin=await send('begin',{spec});
    id=begin.id;
    for(const {label,weight,fn} of parts) {
      signal.throwIfAborted();
      const notify=(text,portion)=>{
        progress=Math.max(progress,(processed+weight*Math.min(1,Math.max(0,portion)))*.93/sum);
        report(text,progress,begin.free);
      };
      notify(label,0);
      await send('progress',{value:progress});
      await fn(notify);
      processed+=weight;
    }
    report(t('正在校验成品和清单'),.94);
    const result=await send('finish');
    finished=true;
    report(t('导出完成'),1);
    return result;
  } finally {
    signal.removeEventListener('abort',cancel);
    if(id&&!finished)await bridge.publishWork({op:'cancel',id}).catch(()=>{});
  }
}
