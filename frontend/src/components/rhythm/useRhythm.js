import { shallowReactive, reactive, watch, onMounted, onDeactivated, onActivated, onBeforeUnmount, toRaw, nextTick, provide, inject } from 'vue';
import { cachedSongBytes, useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import { inspectMidi, sourceBytes, uid, MAX_BYTES, barAt, MODES, clamp } from '../../core/rhythm/score.js';
import { ScoreAnalysis } from '../../core/rhythm/analysis.js';
import { LIBRARY, officialMidi } from '../../core/rhythm/repertoire.js';
import { officialChart } from '../../core/rhythm/official.js';
import { settings, adapt, chartHash, chartIssues, blankChart, density } from '../../core/rhythm/chart.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { Session } from '../../core/rhythm/session.js';
import { matchReplay, loadMedia, findLocalMidi } from '../../core/rhythm/match.js';
import { errorText } from '../../core/rhythm/labels.js';
import { DEFAULT_KEYS, deviceOffsetKey } from '../../core/rhythm/input.js';
import { get, list, save, remove, recordGame, storeSong, voyage, importReplay } from '../../core/rhythm/archive.js';
import { plain, saveFile, readJSON, LIMIT } from '../../core/rhythm/package.js';

const service=Symbol('FuFumidi rhythm');
const newest=items=>items.sort((a,b)=>b.at-a.at);
export const rhythm=()=>inject(service);
export async function readFile(file,limit=MAX_BYTES){
  if(!file?.size)throw Error('invalid');
  if(file.size>limit)throw Error('tooBig');
  return new Uint8Array(await file.arrayBuffer());
}
export function useRhythm(){
  const app=useAppStore();
  const o=reactive(settings({reduceMotion:matchMedia('(prefers-reduced-motion: reduce)').matches}));
  const r=shallowReactive({
    tab:'library',active:true,ready:false,loading:false,preparing:false,error:'',progress:0,paused:false,
    keys:DEFAULT_KEYS.slice(),midiId:'',offsets:{},output:'',o,records:[],local:[],drafts:[],packs:[],
    music:null,bytes:null,official:null,fixed:null,chart:null,base:null,customAuto:false,assets:[],packKey:'',
    run:null,result:null,profile:{},map:voyage(),stats:{},listening:'',auditionAt:0,selectedDraft:null,
    useFinale:false,region:0,previewRecord:null,pending:null,offsetKey:'',conflict:0
  });
  let epoch=0,chartEpoch=0,read=null,configuring=false,saving,playingBefore='',player,listenFrame,listenId=0;
  const worker=new ScoreAnalysis(n=>{r.progress=n;});
  const fail=e=>{if(e?.message!=='canceled')r.error=errorText(e);};
  const safe=fn=>async(...args)=>{
    try{return await fn(...args);}catch(e){fail(e);}
  };
  const toast=str=>app.toast(t(str),'ok');
  async function refresh(){
    const [records,local,drafts,packs,profile]=await Promise.all([
      list('records'),list('metadata'),list('drafts'),list('packs'),get('profile','voyage')
    ]);
    r.records=newest(records);r.local=newest(local);r.drafts=newest(drafts);r.packs=newest(packs);
    r.profile=profile||{};r.map=voyage(r.profile);
  }
  function stopListening(restore=true){
    listenId++;cancelAnimationFrame(listenFrame);player?.close();player=null;r.listening='';r.auditionAt=0;
    if(restore)restoreMain();
  }
  function silenceMain(){
    if(app.playing){playingBefore=app.currentId;app.togglePlay().catch(fail);}
  }
  function restoreMain(){
    if(playingBefore&&app.currentId===playingBefore&&!app.playing)app.togglePlay().catch(fail);
    playingBefore='';
  }
  function setTab(tab){
    stopListening();r.tab=tab;r.error='';
  }
  function setMode(mode){
    if(r.fixed&&!r.customAuto||o.mode===mode)return;
    o.mode=mode;o.rule=mode==='perform'&&!r.music?.stems.every(v=>v.drum)?'dual':'rhythm';
    o.sound=mode==='perform'?'live':'follow';
  }
  function setEntry(entry){
    if(entry==='voyage'){
      if(!r.official||r.customAuto){r.region=r.official?.area||0;setTab('world');return;}
      if(o.level==='original')o.level='easy';
    }
    if(entry!=='free'){
      o.from=o.to=0;o.loop=false;o.sameOctave=false;
      if(entry==='ranked'){
        if(o.level==='adaptive')o.level='hard';
        if(['wait','assist'].includes(o.sound))o.sound=o.mode==='perform'?'live':'follow';
        o.speed=1;
      }
    }
    if(entry!=='voyage')o.hidden=false;
    o.entry=entry;
  }
  function offset(){
    const input=o.device==='midi'?r.midiId:o.device==='pad'?Array.from(navigator.getGamepads?.()||[]).find(Boolean)?.id:'';
    r.offsetKey=deviceOffsetKey(o.device,input,r.output);
    o.offset=r.offsets[r.offsetKey]||0;
  }
  function calibrate(ms){
    o.offset=clamp(Math.round(Number(ms)||0),-500,500);
    r.offsets={...r.offsets,[r.offsetKey]:o.offset};
  }
  function cancel(){
    ++epoch;++chartEpoch;worker.dispose();r.paused=r.loading=r.preparing=false;r.progress=0;
    configuring=false;r.pending=null;
  }
  function pauseAnalysis(){
    r.paused=!r.paused;worker.pause(r.paused);
  }
  async function generate(options){
    if(worker.bytes!==r.bytes||!worker.parsed)await worker.request(r.bytes,read);
    return worker.request(r.bytes,read,settings(options));
  }
  function isAuto(){
    return r.customAuto||(!r.fixed&&(!r.official||o.level==='original'));
  }
  async function build(){
    if(!r.music||configuring||r.loading)return;
    const id=++chartEpoch;
    stopListening();worker.cancel();r.chart=r.base=null;r.error='';r.progress=0;r.paused=false;
    r.preparing=true;r.stats={};r.conflict=0;
    try{
      const base=isAuto()?await generate(o):r.fixed||officialChart(r.music,r.official.id,o.mode,o);
      if(id!==chartEpoch)return;
      r.base=base;
      const errors=chartIssues(base,r.music);
      if(errors.length)throw Error(errors[0]);
      const chart=adapt(base,o);
      if(chartIssues(chart,r.music).length)throw Error('invalidChart');
      const alternates=new Set(chart.events.filter(e=>e.type==='branch').map(e=>e.yes));
      const visible=chart.targets.filter(v=>!v.route||!alternates.has(v.route));
      r.stats={...density(visible),total:visible.length,extra:visible.filter(x=>x.extra).length};
      r.chart=chart;
    }catch(e){if(id===chartEpoch){
      if(e.at!=null)r.conflict=barAt(r.music,e.at).i+1;
      fail(e);
    }}finally{if(id===chartEpoch)r.preparing=false;}
  }
  async function choose(bytes,meta={}){
    if(!bytes)throw Error('needMidi');
    const info=inspectMidi(bytes);
    cancel();stopListening();
    if(info.sequences>1&&meta.sequence==null){
      r.pending={bytes,meta,sequences:info.sequences};return;
    }
    const id=epoch;
    r.error='';r.conflict=0;r.loading=true;r.progress=0;configuring=true;
    try{
      const spec={title:meta.title||meta.official?.title,manualBpm:meta.manualBpm||0,sequence:meta.sequence||0};
      const music=await worker.request(bytes,spec);
      if(id!==epoch)return;
      if(meta.chart&&meta.chart.musicKey!==music.key)throw Error('mismatch');
      if(meta.keep){
        try{
          const row=await storeSong(music,bytes);
          if(id!==epoch)return;
          r.local=[row,...r.local.filter(x=>x.key!==row.key)];
        }catch(e){app.toast(errorText(e),'warn');}
      }
      if(id!==epoch)return;
      if(r.selectedDraft?.chart.musicKey!==music.key)r.selectedDraft=null;
      r.music=music;r.official=meta.official||null;r.fixed=meta.chart||null;r.bytes=bytes;
      r.assets=meta.assets||[];r.packKey=meta.packKey||'';r.customAuto=false;read=spec;r.chart=r.base=null;
      r.region=meta.official?.area??r.region;
      o.track=-1;o.hidden=!!meta.hidden;o.arrange='off';o.from=0;o.to=0;o.loop=false;
      if(meta.entry)setEntry(meta.entry);
      else if(!r.official&&o.entry==='voyage')setEntry('free');
      const mode=r.fixed?.mode||meta.mode;
      if(mode&&o.mode!==mode){
        o.mode=mode;o.rule=mode==='perform'?'dual':'rhythm';o.sound=mode==='perform'?'live':'follow';
      }
      if(meta.restore)Object.assign(o,settings(meta.restore));
      if(music.stems.every(v=>v.drum))o.rule='rhythm';
      if(meta.tab!==false)r.tab=meta.tab||'library';
      await nextTick();
      if(id!==epoch)return;
      configuring=false;r.loading=false;
      // A work-in-progress (including a blank chart) does not have to be playable to edit it.
      if(meta.editing){r.fixed=null;r.assets=[];r.packKey='';r.customAuto=true;}
      await build();
      if(id===epoch)remember();
      return music;
    }catch(e){if(id===epoch)fail(e);}
    finally{if(id===epoch)r.loading=configuring=false;}
  }
  const song=(s,more={})=>choose(officialMidi(s.id),{official:s,...more});
  const uploaded=async file=>choose(await readFile(file),{title:file.name.replace(/\.[^.]+$/,''),keep:true});
  async function fromPlayer(item){
    const raw=toRaw(item);
    const bytes=await cachedSongBytes(raw)||sourceBytes(toRaw(raw.song));
    return choose(new Uint8Array(bytes),{title:raw.name,keep:true});
  }
  const localSong=async item=>choose(await get('songs',item.key),{...item});
  const openItem=async(record,opts={})=>{
    const {chart}=record;
    const bytes=await findLocalMidi(chart.musicKey);
    if(!bytes)throw Error('needMidi');
    return choose(bytes,{title:chart.title,chart,sequence:chart.sequence,manualBpm:chart.manualBpm,assets:record.assets,packKey:record.key,...opts});
  };
  const reparse=(more={})=>choose(r.bytes,{title:r.music.title,sequence:r.music.sequence,manualBpm:r.music.manualBpm,keep:!r.official&&!r.fixed,...more});
  function autoVersion(value){
    r.customAuto=value;
    if(!value&&r.fixed&&o.mode!==r.fixed.mode){
      o.mode=r.fixed.mode;o.rule=o.mode==='perform'?'dual':'rhythm';
    }
    if(value&&o.entry==='voyage')setEntry('free');
  }

  async function audition(kind='mix',track=-1){
    if(!r.chart)return;
    const tag=kind+track;
    if(r.listening===tag){stopListening();return;}
    stopListening(false);silenceMain();const id=listenId;
    const music=track>=0?{...r.music,notes:r.music.notes.filter(n=>n.track===track)}:r.music;
    const chart={...r.chart,extras:kind==='mix'?r.chart.extras:[],targets:[]};
    const from=o.from||Math.max(0,(music.notes[0]?.at||0)-150);
    const opts=settings({...o,auto:true,from,to:Math.min(o.to||music.length,from+16000*o.speed)});
    const sim=new Session(music,chart,opts,{countIn:0,preview:true});
    try{
      player=new MusicClock(music,chart,opts,{output:r.output});
      await player.prepare();if(id!==listenId)return;
      player.seek(from);r.listening=tag;
      const frame=()=>{
        if(id!==listenId||!player)return;
        sim.advance(player.position);player.tick(sim);r.auditionAt=sim.now;
        if(sim.complete)stopListening();else listenFrame=requestAnimationFrame(frame);
      };frame();
    }catch(e){if(id===listenId){stopListening();throw e;}}
  }
  async function stage(args) {
    if(r.run||!r.active)return;
    if(!args.replay&&!args.options.auto&&args.options.device==='midi'&&!r.midiId)throw Error('noDevice');
    const serial=epoch;
    const media=await loadMedia(args.assets);
    if(!r.active||r.run||serial!==epoch)return;
    stopListening(false);silenceMain();
    r.error='';r.result=null;
    r.run={...args,keys:r.keys,midiId:r.midiId,output:r.output,key:uid(),media};
  }
  async function launch(extra={}){
    const {preview=false,override,assets=r.assets}=extra;
    if(!r.music||r.loading||r.preparing)return;
    if(o.device==='pad')offset();
    const opts=settings({...o,...extra.options,guide:preview});
    const selected=r.music, serial=epoch;
    const original=extra.chart||r.base;
    const chart=extra.chart?adapt(extra.chart,opts):r.chart;
    if(!chart)throw Error('invalidChart');
    if(opts.from>=r.music.length||opts.to&&opts.from>=opts.to)throw Error('noTargets');
    const errors=chartIssues(chart,r.music);
    if(errors.length)throw Error(errors[0]);
    const hash=await chartHash(chart);
    if(epoch!==serial||selected!==r.music||!extra.chart&&(r.base!==original||r.chart!==chart))return;
    const official=!preview&&original.source==='official'?r.official:null;
    const options={...opts,mode:chart.mode,variant:chart.variant};
    const skin=r.useFinale&&r.map.all===48;
    const board=skin?{...chart,scene:'tide',events:chart.events.map(e=>e.type==='scene'?{...e,value:'tide'}:e.type==='effect'?{...e,value:'stars'}:e)}:chart;
    await stage({music:r.music,chart:board,original,options,hash,official,assets,preview,override});
  }
  function leave(){
    r.run=null;r.result=null;r.previewRecord=null;restoreMain();
  }
  async function finish(data){
    const game=r.run;
    if(!game)return;
    r.run=null;
    if(game.preview||game.options.auto){restoreMain();return;}
    const before=r.map;
    const context={game,...data,before,old:null,personal:false,pending:true};
    r.result=context;
    try{
      if(!game.replay){
        const source=game.official?{mode:game.chart.mode,id:game.official.id,hidden:game.options.hidden}:null;
        const snapshot=game.original?.source==='custom'?{chart:game.original,assets:game.assets}:null;
        const best=r.records.filter(x=>x.category===data.summary.category&&x.board===data.replay.board)
          .sort((a,b)=>b.score-a.score)[0];
        const stored=await recordGame(data.replay,source,snapshot);
        if(stored){
          r.records=[stored.header,...r.records];
          if(source){r.profile=stored.progress||{};r.map=voyage(r.profile);}
          Object.assign(context,{header:stored.header,old:best,personal:!best||best.score<data.summary.score});
        }
      }
    }catch(e){context.error=errorText(e);}
    finally{if(r.result===context)r.result={...context,pending:false};}
  }
  function retry(){
    if(r.run)r.run={...r.run,key:uid()};
    else if(r.result)r.run={...r.result.game,key:uid()};
    r.result=null;
  }
  async function rehearse(branch=false){
    const {game,summary}=r.result;
    const ms=branch?summary.choices.at(-1)?.at:summary.firstMiss;
    const {bars}=game.music;
    const i=barAt(game.music,Math.max(0,ms||0)).i;
    const opts=settings({...game.options,entry:'free',from:bars[Math.max(0,i-1)].at,to:Math.min(bars[i+2]?.end||game.music.length,game.music.length),
      loop:true,auto:false,offset:o.offset,volume:o.volume});
    await stage({...game,options:opts,replay:null,ghost:null,preview:false});
  }
  async function replayFor(row){
    if(!row)throw Error('badReplay');
    const value=await get('replays',row.id);
    if(!value)throw Error('badReplay');
    const match=await matchReplay(value,r);
    if(row.category==='external'){
      const {score,accuracy,best,ending}=match.summary;
      const change={...row,score,accuracy,best,ending};
      await save('records',row.id,change);r.records=r.records.map(x=>x.id===row.id?change:x);
    }
    return match;
  }
  async function watchPlay(row,ghost=false){
    const match=await replayFor(row);
    const options={...match.options,loop:false,offset:ghost?o.offset:0,reduceMotion:o.reduceMotion,volume:o.volume};
    if(ghost){
      const alt=adapt(match.original,{...options,device:o.device});
      if(await chartHash(alt)!==match.hash)throw Error('incompatible');
      options.device=o.device;options.loop=false;
      if(options.entry==='voyage')options.entry='free';
    }
    await stage({...match,options,ghost:ghost?match.replay:null,replay:ghost?null:match.replay});
  }
  async function addReplay(file){
    const row=await importReplay(readJSON(await readFile(file,LIMIT)));
    r.records=[row,...r.records.filter(x=>x.id!==row.id)];
    await replayFor(row);
    toast('回放已导入并复算');
  }
  async function exportReplay(replay){
    const {summary,...value}=replay;
    await saveFile(value.title+'.fureplay',value);
  }

  async function editDraft(record){
    if(!await openItem(record,{tab:false,editing:true}))return;
    r.error='';
    r.selectedDraft=record;r.tab='studio';
  }
  async function draft(kind='copy',adapted=null){
    if(!r.music||r.loading||r.preparing)throw Error('noNotes');
    const idAtStart=chartEpoch;
    let chart;
    if(adapted)chart=adapted;
    else if(kind==='blank')chart=blankChart(r.music,o.mode);
    else if(kind==='auto')chart=await generate(o);
    else if(r.base)chart=plain(r.base);
    if(idAtStart!==chartEpoch||!r.active)return;
    if(!chart)throw Error('noTargets');
    delete chart.id;delete chart.bonus;delete chart.staging;
    Object.assign(chart,{source:'custom',version:1,author:''});
    const id=uid();
    const record={id,at:Date.now(),chart,assets:kind==='copy'?r.assets:[],history:[],bar:barAt(r.music,o.from).i};
    if(!r.official&&r.fixed)record.midiHash=r.music.fingerprint;
    await save('drafts',id,record);
    r.drafts=[record,...r.drafts];
    if(idAtStart===chartEpoch&&r.active){r.selectedDraft=record;setTab('studio');}
  }
  function remember(){
    if(!r.ready||configuring||!r.music)return;
    clearTimeout(saving);
    const value={preferences:settings(o),midiId:r.midiId,keys:r.keys,offsets:r.offsets,output:r.output,useFinale:r.useFinale,
      selected:r.official?.id||(!r.fixed?r.music.key:''),lastDraft:r.selectedDraft?.id};
    saving=setTimeout(()=>save('profile','preferences',value).catch(fail),120);
  }
  async function initial(){
    let prefs;
    try{
      await refresh();prefs=await get('profile','preferences');
      if(prefs){
        Object.assign(o,settings(prefs.preferences));
        r.midiId=prefs.midiId||'';r.output=prefs.output||'';r.offsets=prefs.offsets||{};
        if(prefs.keys?.length===4)r.keys=prefs.keys;
        r.useFinale=!!prefs.useFinale;
      }
    }catch(e){app.toast(errorText(e),'warn');}
    offset();
    if(!r.active){r.ready=true;return;}
    const item=r.local.find(x=>x.key===prefs?.selected);
    const built=LIBRARY.find(x=>x.id===prefs?.selected);
    try{
      const opts={restore:item||built?prefs.preferences:undefined};
      if(item){
        const bytes=await get('songs',item.key);
        if(r.active)await choose(bytes,{...item,...opts});
      }
      else await song(built||LIBRARY[0],opts);
    }catch(e){fail(e);}
    finally{r.ready=true;if(r.active&&r.music)remember();}
  }
  function speedSection(index,last){
    const bars=r.music.bars;
    o.from=bars[clamp(index,0,bars.length-1)].at;
    o.to=Math.min(r.music.length,bars[clamp(last,index,bars.length-1)].end);
  }
  watch(()=>[o.mode,o.level,o.speed,o.device,o.track,o.expand,o.arrange,o.hidden,r.customAuto],()=>{
    if(!configuring&&r.ready&&r.active)build();
  });
  watch(()=>[o.device,r.midiId,r.output],offset);
  watch(()=>[...Object.values(o),r.keys,r.offsets,r.output,r.midiId,r.useFinale],remember);
  Object.assign(r,{app,toast,fail,safe,refresh,stopListening,silenceMain,restoreMain,calibrate,offset,build,
    setMode,setTab,setEntry,autoVersion,isAuto,readFile,choose:safe(choose),uploaded:safe(uploaded),fromPlayer:safe(fromPlayer),
    song:safe(song),localSong:safe(localSong),openItem:safe(openItem),reparse:safe(reparse),cancel,pauseAnalysis,
    audition:safe(audition),launch:safe(launch),finish,leave,retry,rehearse:safe(rehearse),watchPlay:safe(watchPlay),
    addReplay:safe(addReplay),exportReplay:safe(exportReplay),editDraft:safe(editDraft),draft:safe(draft),
    speedSection,remember,deleteDraft:safe(async id=>{
      await remove('drafts',id);if(r.selectedDraft?.id===id)r.selectedDraft=null;
      r.drafts=r.drafts.filter(x=>x.id!==id);
    })});
  function deactivate(){
    r.active=false;cancel();stopListening();leave();
  }
  provide(service,r);
  onMounted(initial);
  onActivated(()=>{
    r.active=true;
    if(!r.ready||r.loading)return;
    if(!r.music){r.ready=false;initial();}
    else if(!r.chart)build();
  });
  onDeactivated(deactivate);
  onBeforeUnmount(deactivate);
  return r;
}
