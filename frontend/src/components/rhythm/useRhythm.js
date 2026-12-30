import { useRoute,useRouter } from 'vue-router';
import { useListening } from '../../stores/listening.js';
import { resolveAssociation } from '../../core/media-library/pairing.js';
import { readLinkedBytes } from '../../core/media-library/linked.js';
import { alignmentKey } from '../../core/rhythm/recording-map.js';
import { takeConversion } from '../../core/format-handoff.js';
import { shallowReactive, reactive, watch, onMounted, onDeactivated, onActivated, onBeforeUnmount, toRaw, nextTick, provide, inject } from 'vue';
import { cachedSongBytes, useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import { ownsTheme, readWallet, rewardFor } from '../../core/rhythm/rewards.js';
import { recordEvaluation } from '../../core/rhythm/evaluation.js';
import { inspectMidi, sourceBytes, uid, MAX_BYTES, barAt, MODES, clamp } from '../../core/rhythm/score.js';
import { ScoreAnalysis } from '../../core/rhythm/analysis.js';
import { LIBRARY, readSelection } from '../../core/rhythm/repertoire.js';
import { normalPreferences } from '../../core/rhythm/difficulty.js';
import { settings, adapt, chartHash, chartIssues, blankChart, density } from '../../core/rhythm/chart.js';
import { companionTrack } from '../../core/rhythm/performance.js';
import { PARTNER_KEYS } from '../../core/rhythm/ensemble.js';
import { cleanTheme, preset, publicBackground, performanceBackground, recommendedTheme } from '../../core/rhythm/theme.js';
import { performanceOptions } from '../../core/rhythm/performance-options.js';
import { feel } from '../../core/rhythm/feel.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { keyPreview } from '../../core/rhythm/key-preview.js';
import { sfxConfig } from '../../core/sfx.js';
import { Session } from '../../core/rhythm/session.js';
import { matchReplay, loadMedia, findLocalMidi } from '../../core/rhythm/match.js';
import { errorText } from '../../core/rhythm/labels.js';
import { laneCount, sixOptions, analyzeChart, templateChart, TEMPLATES } from '../../core/rhythm/six.js';
import { SIX_KEYS, deviceOffsetKey, validKeys } from '../../core/rhythm/input.js';
import { loadWallet, redeemTheme as redeem, get, list, save, remove, recordGame, storeSong, importReplay } from '../../core/rhythm/archive.js';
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
  const route=useRoute(),router=useRouter(),audioLibrary=useListening();
  function currentPair(id) {
    const row=audioLibrary.byId.get(id);
    if(!row)return null;
    const found=resolveAssociation(audioLibrary.links,row,app.midiSongs,'rhythm');
    return found.status==='confirmed'?{row,...found}:null;
  }
  function assertPair(record) {
    if(!record)return;
    const pair=currentPair(record.audioId);
    if(!pair||alignmentKey(record)!==alignmentKey(pair.record)) {
      r.relink=record.audioId;
      throw Error('linkChanged');
    }
  }
  async function openRecording(id) {
    if(r.run || !r.active || !id)return;
    r.relink=id;r.result=null;
    setTab('library');
    const pair=currentPair(id);
    if(!pair){r.error=errorText(Error('linkChanged'));return;}
    const {midi,row,record}=pair;
    const raw=toRaw(midi);
    return openBytes(async()=>{
      const bytes=await readLinkedBytes(raw);
      assertPair(record);
      if(!bytes && !raw.song)throw Error('linkChanged');
      return bytes || sourceBytes(toRaw(raw.song));
    },{title:row.title||row.displayName,keep:true,recording:record});
  }
  function relinkRecording(){
    audioLibrary.alignmentId=r.relink||r.music?.recording?.audioId||'';
    const row=audioLibrary.byId.get(audioLibrary.alignmentId);
    const pair=row&&resolveAssociation(audioLibrary.links,row,app.midiSongs,'rhythm').record;
    if(pair)audioLibrary.alignmentFocus={audioId:row.id,midiId:pair.midiId};
    audioLibrary.prefs.tab='link';
    audioLibrary.browse('audio');
    return router.push('/music');
  }
  const o=reactive(settings({lanes:6,volume:1,reduceMotion:matchMedia('(prefers-reduced-motion: reduce)').matches}));
  const r=shallowReactive({
    tab:'library',relink:'',libraryReset:0,settingsPage:'',active:true,ready:false,loading:false,preparing:false,error:'',progress:0,paused:false,
    publishForm:null,pendingLevels:null,communityRows:[],communityMusic:'',communityFocus:'',themeIncoming:null,personalSfx:null,tapSfx:null,
    wallet:readWallet(),
    hasTheme:id=>ownsTheme(r.wallet,id),
    rewardFor:key=>rewardFor(r.wallet,key),
    async redeemTheme(id){
      try{
        r.wallet=await redeem(id);
        return r.hasTheme(id);
      }catch(e){app.toast(errorText(e),'warn');return false;}
    },
    look:null,oneLook:null,themes:[],focus:false,favorites:[],tiles:false,partnerId:'',partnerLag:0,partnerKeys:PARTNER_KEYS.slice(),ramp:false,
    performance:reactive(performanceOptions()),unsaved:shallowReactive(new Map()),
    feel:reactive(feel()),visualOffsets:{},bankStatus:'',sixKeys:SIX_KEYS.slice(),
    get keys(){return this.sixKeys;},
    set keys(v){if(validKeys(v,6))this.sixKeys=v;},
    midiId:'',offsets:{},output:'',o,records:[],local:[],drafts:[],packs:[],
    music:null,bytes:null,official:null,fixed:null,chart:null,base:null,customAuto:false,assets:[],packKey:'',
    run:null,result:null,stats:{},listening:'',auditionAt:0,recordLoading:false,selectedDraft:null,
    previewRecord:null,pending:null,offsetKey:'',conflict:0
  });
  const writes=new Map();
  // Call only for explicit gestures on controls marked data-no-sfx. Loading
  // the last song on launch, rebuilding a chart and browsing silently must
  // never sound like a selection. A device error cannot block navigation.
  const cues=keyPreview(r);
  function playCue(kind='select',volume=o.volume){
    if(!r.active||!r.ready||r.run||document.hidden)return;
    const ui=sfxConfig.categories.ui;
    const gain=sfxConfig.enabled&&ui.enabled?sfxConfig.master*ui.volume:0;
    void cues.play(0,kind,volume*gain);
  }
  watch(()=>[o.volume,r.feel.fxEnabled,r.feel.key,r.feel.hit,r.feel.wrong,r.output,
    sfxConfig.enabled,sfxConfig.master,sfxConfig.categories.ui.enabled,sfxConfig.categories.ui.volume],cues.stop);
  let retarget=null;
  let opening=0,epoch=0,chartEpoch=0,read=null,configuring=false,saving,playingBefore='',player,listenFrame,listenId=0;
  const worker=new ScoreAnalysis(n=>{r.progress=n;});
  const fail=e=>{if(e?.message!=='canceled')r.error=errorText(e);};
  const safe=fn=>async(...args)=>{
    try{return await fn(...args);}catch(e){fail(e);}
  };
  const toast=str=>app.toast(t(str),'ok');
  async function refresh(){
    const [records,local,drafts,packs]=await Promise.all([
      list('records'),list('metadata'),list('drafts'),list('packs')
    ]);
    r.records=newest(records);r.local=newest(local);r.drafts=newest(drafts.map(row=>r.unsaved.get(row.id)||row));r.packs=newest(packs);
  }
  // With auto-save disabled an edited chart remains available in the local
  // draft list for this session. Explicit writes to the same draft are ordered
  // across view changes, even when a prior save is still completing.
  function updateDraft(row,write=false){
    const {id}=row;
    r.unsaved.set(id,row);
    r.drafts=[row,...r.drafts.filter(x=>x.id!==id)];
    if(r.selectedDraft?.id===id)r.selectedDraft=row;
    if(!write)return;
    const job=(writes.get(id)||Promise.resolve()).then(()=>save('drafts',id,row)).then(()=>{
      if(r.unsaved.get(id)===row)r.unsaved.delete(id);
    });
    const tail=job.catch(()=>{}).finally(()=>{if(writes.get(id)===tail)writes.delete(id);});
    writes.set(id,tail);
    return job;
  }
  function stopListening(restore=true){
    retarget=null;r.recordLoading=false;
    listenId++;cancelAnimationFrame(listenFrame);player?.close();player=null;r.listening='';r.auditionAt=0;
    if(restore)restoreMain();
  }
  function silenceMain(){
    // Preparing a new local file may outlive the click that opens the game.
    // Cancel it even if the previous song was already paused.
    app.cancelAudioSwitch?.();
    if(app.playing){playingBefore=app.currentId;app.togglePlay().catch(fail);}
  }
  function restoreMain(){
    if(r.run)return;
    if(playingBefore&&app.currentId===playingBefore&&!app.playing)app.togglePlay().catch(fail);
    playingBefore='';
  }
  watch(()=>app.playing,playing=>{
    if(playing && r.active && (r.run || r.listening || r.recordLoading))silenceMain();
  },{flush:'post'});
  function setTab(tab){
    if(tab!=='community')r.pendingLevels=null;
    stopListening();r.tab=tab;r.error='';
  }
  function setMode(mode){
    if(r.fixed&&!r.customAuto||o.mode===mode)return;
    o.mode=mode;o.rule=mode==='perform'&&!r.music?.stems.every(v=>v.drum)?'dual':'rhythm';
    o.sound=mode==='perform'&&!r.music?.recording?'live':'follow';
  }
  function setEntry(entry){
    if(entry!=='ranked')entry='free';
    if(entry!=='free'){
      o.from=o.to=0;o.loop=false;o.sameOctave=false;
      if(entry==='ranked'){
        o.adaptive=false;
        if(['wait','assist'].includes(o.sound))o.sound=o.mode==='perform'&&!r.music?.recording?'live':'follow';
        o.speed=1;
      }
    }
    o.hidden=false;
    o.entry=entry;
  }
  function offset(){
    const input=o.device==='midi'?r.midiId:o.device==='pad'?Array.from(navigator.getGamepads?.()||[]).find(Boolean)?.id:'';
    // Pre-output-clock offsets included speaker latency; don't apply it twice.
    r.offsetKey='output2|'+deviceOffsetKey(o.device,input,r.output,r.feel.lowLatency);
    o.offset=r.offsets[r.offsetKey]||0;
    r.feel.visual=r.visualOffsets[r.offsetKey]||0;
  }
  function calibrate(ms){
    o.offset=clamp(Math.round(Number(ms)||0),-500,500);
    r.offsets={...r.offsets,[r.offsetKey]:o.offset};
  }
  function cancel(){
    ++opening;++epoch;++chartEpoch;worker.dispose();r.paused=r.loading=r.preparing=false;r.progress=0;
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
    return r.customAuto||!r.fixed;
  }
  async function build(){
    if(!r.music||configuring||r.loading)return;
    const id=++chartEpoch;
    stopListening();worker.cancel();r.chart=r.base=null;r.error='';r.progress=0;r.paused=false;
    r.preparing=true;r.stats={};r.conflict=0;
    try{
      const base=isAuto()?await generate(o):r.fixed;
      if(isAuto()&&r.official)base.scene=r.official.scene;
      if(id!==chartEpoch)return;
      r.base=base;
      const errors=chartIssues(base,r.music);
      if(errors.length)throw Error(errors[0]);
      const chart=adapt(base,o);
      if(chartIssues(chart,r.music).length)throw Error('invalidChart');
      const alternates=new Set(chart.events.filter(e=>e.type==='branch').map(e=>e.yes));
      const visible=chart.targets.filter(v=>!v.route||!alternates.has(v.route));
      const info=analyzeChart({...chart,targets:visible},r.music);
      r.stats={...density(visible),backing:info.backing,load:info.load,total:visible.length,extra:visible.filter(x=>x.extra).length};
      r.chart=chart;
    }catch(e){if(id===chartEpoch){
      if(e.at!=null)r.conflict=barAt(r.music,e.at).i+1;
      fail(e);
    }}finally{if(id===chartEpoch)r.preparing=false;}
  }
  async function lookFor(key,song=r.music?.key===key?r.official:null,assets=r.music?.key===key?r.assets:[]){
    // Never replace a pinned song theme, the next-run choice or its scenery.
    // A recommendation is scoped to the current song and is never persisted.
    const local=key?(r.oneLook?.key===key?r.oneLook:await get('profile','look:'+key)):null;
    const entry=local||await get('profile','look:global');
    const recommend=!local&&r.performance.recommend&&Number.isInteger(song?.i);
    const suggested=recommend?recommendedTheme(song.i):null;
    const fallback=entry?.theme&&r.hasTheme(entry.theme.source)?cleanTheme(entry.theme):preset();
    const theme=suggested&&r.hasTheme(suggested.source)?suggested:fallback;
    return {theme,background:performanceBackground(entry?.background,assets),blob:entry?.blob||null};
  }
  async function applyLook(theme,background,blob,scope){
    if(!r.music&&scope!=='global')return;
    const key=r.music?.key||'';
    const look={key,theme:cleanTheme(theme),background:publicBackground(background),blob:blob||null};
    if(!r.hasTheme(look.theme.source))throw Error('invalid');
    if(scope==='once')r.oneLook=look;
    else {
      r.oneLook=null;
      await save('profile','look:'+(scope==='song'?key:'global'),look);
      if(scope==='global'){
        // Choosing a global skin is an explicit override. Enabling automatic
        // recommendations again never discards the saved global look.
        r.performance.recommend=false;
        if(key&&await get('profile','look:'+key))return;
      }
    }
    if(key===(r.music?.key||''))r.look=look;
  }
  async function resetLook(scope){
    if(!r.music&&scope!=='global')return;
    const key=r.music?.key||'';r.oneLook=null;
    if(scope!=='once')await remove('profile','look:'+(scope==='global'?'global':key));
    if(key===(r.music?.key||''))r.look=await lookFor(key);
  }
  async function choose(bytes,meta={}){
    if(meta.editing&&r.tab!=='studio')return;
    if(!bytes)throw Error('needMidi');
    assertPair(meta.recording);
    const info=inspectMidi(bytes);
    cancel();stopListening();
    if(info.sequences>1&&meta.sequence==null){
      r.pending={bytes,meta,sequences:info.sequences};return;
    }
    const id=epoch;
    r.error='';r.conflict=0;r.loading=true;r.progress=0;configuring=true;
    try{
      const spec={title:meta.title||meta.official?.title,manualBpm:meta.manualBpm||0,sequence:meta.sequence||0};
      if(meta.recording)spec.recording=JSON.parse(JSON.stringify(meta.recording));
      const music=await worker.request(bytes,spec);
      if(id!==epoch)return;
      if(meta.chart&&meta.chart.musicKey!==music.key)throw Error('mismatch');
      if(meta.official&&meta.official.sha256!==music.fingerprint)throw Error('badHash');
      if(meta.keep){
        try{
          const row=await storeSong(music,bytes,meta.libraryId);
          if(id!==epoch)return;
          r.local=[row,...r.local.filter(x=>x.key!==row.key)];
        }catch(e){app.toast(errorText(e),'warn');}
      }
      if(id!==epoch)return;
      const look=await lookFor(music.key,meta.official||null,meta.assets).catch(()=>({theme:preset(),background:performanceBackground(null,meta.assets)}));
      if(id!==epoch||meta.editing&&r.tab!=='studio')return;
      if(r.oneLook?.key!==music.key)r.oneLook=null;
      r.look=look;
      if(r.selectedDraft?.chart.musicKey!==music.key)r.selectedDraft=null;
      r.relink='';r.music=music;r.official=meta.official||null;r.fixed=meta.chart||null;r.bytes=bytes;
      r.assets=meta.assets||[];r.packKey=meta.packKey||'';r.customAuto=false;read=spec;r.chart=r.base=null;
      o.track=-1;o.hidden=!!meta.hidden;o.arrange='off';o.from=0;o.to=0;o.loop=false;
      if(meta.entry)setEntry(meta.entry);
      const mode=r.fixed?.mode||meta.mode;
      if(mode&&o.mode!==mode){
        o.mode=mode;o.rule=mode==='perform'?'dual':'rhythm';o.sound=mode==='perform'?'live':'follow';
      }
      if(meta.restore)Object.assign(o,{rawNotes:false,adaptive:false},settings(meta.restore));
      if(music.recording){
        o.arrange='off';o.sound='follow';
        if(o.track>=0&&!music.stems.some(stem=>stem.track===o.track))o.track=-1;
      }
      if(music.stems.every(v=>v.drum))o.rule='rhythm';
      if(meta.tab!==false)r.tab=meta.tab||'library';
      // Set the editor mode before flushing the options watcher. A blank
      // draft can be edited while an automatic chart backs the audition.
      if(meta.editing){r.fixed=null;r.assets=[];r.packKey='';r.customAuto=true;}
      await nextTick();
      if(id!==epoch)return;
      configuring=false;r.loading=false;
      await build();
      if(id!==epoch)return;
      remember();
      return music;
    }catch(e){if(id===epoch)fail(e);}
    finally{if(id===epoch)r.loading=configuring=false;}
  }
  const song=(s,more={})=>openBytes(()=>readSelection(s.id),{official:s,...more});
  // Claim the selection before a file/IndexedDB read, not just when analysis begins.
  async function openBytes(readSource,meta){
    // Invalidate a pending analysis immediately. The next file read may
    // take longer than the abandoned worker's last reply.
    if(r.loading||r.preparing)cancel();
    if(r.recordLoading||r.listening)stopListening();
    const ticket=++opening;
    try{
      const bytes=await readSource();
      if(ticket===opening&&r.active)return choose(bytes,meta);
    }catch(e){if(ticket===opening)throw e;}
  }
  const uploaded=file=>openBytes(()=>readFile(file),{title:file.name.replace(/\.[^.]+$/,''),keep:true});
  function fromPlayer(item){
    const raw=toRaw(item);
    return openBytes(async()=>new Uint8Array(await cachedSongBytes(raw)||sourceBytes(toRaw(raw.song))),
      {title:raw.name,keep:true,libraryId:raw.id});
  }
  const localSong=item=>openBytes(()=>get('songs',item.key),{...item});
  const openItem=(record,opts={})=>{
    const {chart}=record;
    const meta={title:chart.title,chart,sequence:chart.sequence,manualBpm:chart.manualBpm,
      assets:record.assets,packKey:record.key,...opts};
    // Claim the request before either read. Otherwise a slow metadata lookup
    // can take ownership back from the draft the user selected most recently.
    return openBytes(async()=>{
      const saved=r.local.find(row=>row.key===chart.musicKey)||await get('metadata',chart.musicKey);
      if(!Object.hasOwn(opts,'recording'))meta.recording=saved?.recording;
      return findLocalMidi(chart.musicKey);
    },meta);
  };
  const reparse=(more={})=>choose(r.bytes,{title:r.music.title,recording:r.music.recording,official:r.official,sequence:r.music.sequence,manualBpm:r.music.manualBpm,keep:!r.official&&!r.fixed,...more});
  function autoVersion(value){
    r.customAuto=value;
    if(!value&&r.fixed&&o.mode!==r.fixed.mode){
      o.mode=r.fixed.mode;o.rule=o.mode==='perform'?'dual':'rhythm';
    }
  }

  function seekRecord(at) {
    if(!r.chart||r.recordLoading||r.run||!Number.isFinite(at))return;
    const ms=clamp(Math.round(at),0,Math.max(0,r.music.length-1));
    if(r.listening==='mix-1'&&retarget)retarget(ms);
    else if(r.listening)stopListening();
    r.auditionAt=ms;
  }
  async function toggleRecord(){
    if(r.recordLoading||!r.chart)return;
    if(r.listening){
      const ms=r.auditionAt;
      stopListening(false);
      r.auditionAt=ms;
      return;
    }
    await audition('mix',-1,r.auditionAt,true);
  }
  async function audition(kind='mix',track=-1,at=null,full=false){
    if(!r.chart||r.run||!r.active)return;
    assertPair(r.music.recording);
    const tag=kind+track;
    if(r.listening===tag&&at===null){stopListening();return;}
    stopListening(false);silenceMain();const id=listenId;
    const music=track>=0?{...r.music,notes:r.music.notes.filter(n=>n.track===track)}:r.music;
    const chart={...r.chart,extras:kind==='mix'?r.chart.extras:[],targets:[]};
    const from=at==null?o.from||Math.max(0,(music.notes[0]?.at||0)-150):clamp(Math.round(at),0,music.length-1);
    const opts=settings({...o,auto:true,from,to:full?music.length:Math.min(at==null&&o.to||music.length,from+16000*o.speed)});
    r.recordLoading=true;
    try{
      let sim=new Session(music,chart,opts,{countIn:0,preview:true});
      player=new MusicClock(music,chart,opts,{output:r.output,feedback:r.feel});
      await player.prepare();if(id!==listenId)return;
      r.bankStatus=player.backing?t('音频联动'):player.bank?'SF2':player.bankUnavailable?t('音色包加载失败，正在使用内置音色'):t('内置音色');
      if(player.bankUnavailable)app.toast(r.bankStatus,'warn');
      retarget=ms=>{
        sim=new Session(music,chart,{...opts,from:ms,to:music.length},{countIn:0,preview:true});
        player.seek(ms);
      };
      player.seek(from);r.listening=tag;r.recordLoading=false;
      const frame=()=>{
        if(id!==listenId||!player)return;
        const problem=player.outputIssue||player.backing?.issue;
        if(problem){fail(problem);stopListening();return;}
        sim.advance(player.position);player.tick(sim);r.auditionAt=sim.now;
        if(sim.complete)stopListening();else listenFrame=requestAnimationFrame(frame);
      };frame();
    }catch(e){if(id===listenId){stopListening();throw e;}}
  }
  async function stage(args) {
    if(r.run||!r.active)return;
    assertPair(args.music.recording);
    if(!args.replay&&!args.options.auto&&args.options.device==='midi'&&!r.midiId)throw Error('noDevice');
    if(args.options.duet&&!args.replay&&!args.companion){
      if(args.options.device==='midi'){
        if(!r.partnerId||r.partnerId===r.midiId)throw Error('noDevice');
      }else if(args.options.device!=='keyboard'||r.partnerKeys.some(k=>r.sixKeys.includes(k)))throw Error('incompatible');
    }
    const serial=epoch,generation=chartEpoch,profile=r.offsetKey;
    const media=await loadMedia(args.assets);
    if(r.personalSfx&&!media.some(v=>v.info.role==='sample')){
      const data=await get('profile','communityFile:'+r.personalSfx.hash);
      if(data)media.push({data,info:{role:'sample',hash:r.personalSfx.hash,mime:r.personalSfx.mime}});
    }
    const look=args.look||await lookFor(args.music.key,args.official,args.assets);
    if(!r.active||r.run||serial!==epoch||generation!==chartEpoch||profile!==r.offsetKey)return;
    assertPair(args.music.recording);
    if(r.oneLook?.key===args.music.key&&!args.preview){
      r.oneLook=null;
      lookFor(args.music.key).then(value=>{if(serial===epoch&&!r.oneLook)r.look=value;}).catch(fail);
    }
    cues.stop();stopListening(false);silenceMain();
    r.error='';r.result=null;
    r.run={...args,wallet:r.wallet,tapSfx:r.tapSfx,bytes:args.bytes||r.bytes,look,focus:r.focus,partnerId:r.partnerId,partnerLag:r.partnerLag,partnerKeys:r.partnerKeys,
      ramp:r.ramp&&args.options.loop&&!args.replay,feedback:feel(r.feel),keys:r.sixKeys,midiId:r.midiId,output:r.output,key:uid(),media};
  }
  async function launch(extra={}){
    const {preview=false,override,assets=r.assets}=extra;
    if(!r.music||r.loading||r.preparing)return;
    if(o.device==='pad')offset();
    const source=extra.chart||r.chart;
    const opts=settings({...o,...extra.options,guide:preview,lanes:laneCount(source||o),strategy:source?.strategy||o.strategy});
    if(opts.entry!=='free'||opts.auto){
      for(const key of ['duet','challenge','grade','hand'])delete opts[key];
    }
    if(opts.duet&&opts.device!=='midi')opts.rule='rhythm';
    const selected=r.music, serial=epoch,profile=r.offsetKey;
    const original=extra.chart||r.base;
    const chart=extra.chart?adapt(extra.chart,opts):r.chart;
    if(!chart)throw Error('invalidChart');
    if(opts.from>=r.music.length||opts.to&&opts.from>=opts.to)throw Error('noTargets');
    const errors=chartIssues(chart,r.music);
    if(errors.length)throw Error(errors[0]);
    const hash=await chartHash(chart);
    if(epoch!==serial||profile!==r.offsetKey||selected!==r.music||!extra.chart&&(r.base!==original||r.chart!==chart))return;
    const official=!preview&&original.source==='auto'?r.official:null;
    const options={...opts,mode:chart.mode,variant:chart.variant};
    // Gallery trials are disposable. Never consume a pending one-off look,
    // replace a user's preset, write a score, or credit currency for a preview.
    const look=preview&&extra.look?{theme:cleanTheme(extra.look.theme),
      background:publicBackground(extra.look.background),blob:extra.look.blob||null}:null;
    await stage({music:r.music,chart,original,options,hash,official,assets,preview,override,look});
  }
  function leave(){
    cues.stop();
    r.run=null;r.result=null;r.previewRecord=null;restoreMain();
  }
  async function finish({volume,...data}){
    const game=r.run;
    if(!game)return;
    r.run=null;
    if(game.preview||game.options.auto){restoreMain();return;}
    const context={game,...data,old:null,personal:false,pending:true};
    r.result=context;
    try{
      if(!game.replay){
        // The stage clock closes on unmount. Keep the temporary stage volume
        // for this gesture only, separate from the score and replay.
        playCue(data.summary.failed?'failed':'result',volume??game.options.volume);
        const source=game.official?{mode:game.chart.mode,id:game.official.id,hidden:game.options.hidden}:null;
        const snapshot=game.original?.source==='custom'?{chart:game.original,assets:game.assets}:null;
        const best=r.records.filter(x=>x.category===data.summary.category&&x.board===data.replay.board)
          .sort((a,b)=>b.score-a.score)[0];
        const stored=await recordGame(data.replay,source,snapshot);
        if(stored){
          r.wallet=stored.wallet;
          context.bonus=stored.bonus;
          r.records=[stored.header,...r.records];
          Object.assign(context,{header:stored.header,old:best,personal:!best||best.score<data.summary.score});
        }
      }
    }catch(e){context.error=errorText(e);}
    finally{if(r.result===context)r.result={...context,pending:false};}
  }
  function retry(){
    cues.stop();
    if(r.run)r.run={...r.run,key:uid()};
    else if(r.result)r.run={...r.result.game,key:uid()};
    r.result=null;
  }
  async function rehearse(branch=false,bar=null,hand='',speed=null,grade=null,measures=3){
    const {game,summary}=r.result;
    const ms=branch?summary.choices.at(-1)?.at:summary.firstMiss;
    const {bars}=game.music;
    const i=bar??barAt(game.music,Math.max(0,ms||0)).i;
    const from=Math.max(0,Math.round(bars[i].at));
    const to=Math.min(Math.round(bars[Math.min(i+measures,bars.length)-1].end),game.music.length);
    const opts=settings({...game.options,entry:'free',duet:'',noMiss:false,veil:false,hand,speed:speed||game.options.speed,grade:grade||game.options.grade,from,to,
      loop:true,auto:false,offset:o.offset,volume:o.volume});
    await stage({...game,options:opts,replay:null,ghost:null,companion:null,preview:false});
  }
  async function replayFor(row){
    if(!row)throw Error('badReplay');
    const value=await get('replays',row.id);
    if(!value)throw Error('badReplay');
    const match=await matchReplay(value,r,row.stageRevision);
    if(row.category==='external'){
      const {score,accuracy,best,ending}=match.summary;
      const change={...row,score,accuracy,best,ending,...recordEvaluation(match.summary)};
      await save('records',row.id,change);r.records=r.records.map(x=>x.id===row.id?change:x);
    }
    return match;
  }
  async function watchPlay(row,ghost=false,duet=false){
    const match=await replayFor(row);
    const options={...match.options,loop:false,offset:ghost?o.offset:0,reduceMotion:o.reduceMotion,volume:o.volume};
    if(ghost){
      const alt=adapt(match.original,{...options,device:o.device});
      if(await chartHash(alt)!==match.hash)throw Error('incompatible');
      options.device=o.device;options.loop=false;
      if(options.entry==='voyage')options.entry='free';
    }
    if(duet){
      if(laneCount(match.chart)!==6||match.options.duet||match.options.hand)throw Error('incompatible');
      Object.assign(options,{entry:'free',duet:'hands',rule:match.options.rule});
      const companion=companionTrack(match.music,match.chart,match.replay,'hands');
      if(!companion.length)throw Error('noTargets');
      await stage({...match,options,ghost:null,companion,replay:null});return;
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
    const music=await openItem(record,{tab:false,editing:true});
    if(!music||music!==r.music||!r.active||r.tab!=='studio')return;
    r.error='';
    r.selectedDraft=record;
  }
  async function draft(kind='copy',adapted=null){
    if(!r.music||r.loading||r.preparing)throw Error('noNotes');
    const idAtStart=chartEpoch,tabAtStart=r.tab;
    let chart;
    if(adapted)chart=adapted;
    else if(kind==='blank')chart={...blankChart(r.music,o.mode),...sixOptions(o)};
    else if(TEMPLATES.includes(kind))chart=templateChart(r.music,kind);
    else if(kind==='auto')chart=await generate(o);
    else if(r.base)chart=plain(r.base);
    if(idAtStart!==chartEpoch||!r.active)return;
    if(!chart)throw Error('noTargets');
    delete chart.id;delete chart.bonus;delete chart.staging;
    Object.assign(chart,{source:'custom',version:1,author:''});
    const id=uid();
    const record={id,at:Date.now(),chart,assets:['copy','six'].includes(kind)?r.assets:[],history:[],bar:barAt(r.music,o.from).i};
    if(!r.official&&r.fixed)record.midiHash=r.music.fingerprint;
    await save('drafts',id,record);
    r.drafts=[record,...r.drafts];
    if(idAtStart===chartEpoch&&r.active&&r.tab===tabAtStart){r.selectedDraft=record;setTab('studio');}
  }
  function remember(){
    if(!r.ready||configuring)return;
    clearTimeout(saving);
    const value={focus:r.focus,favorites:r.favorites,tiles:r.tiles,partnerId:r.partnerId,partnerLag:r.partnerLag,partnerKeys:r.partnerKeys,ramp:r.ramp,preferences:{...settings(o),lanes:laneCount(o)},performance:performanceOptions(r.performance),feedback:feel(r.feel),visualOffsets:r.visualOffsets,midiId:r.midiId,sixKeys:r.sixKeys,offsets:r.offsets,output:r.output,
      selected:r.official?.id||(!r.fixed?r.music?.key||'':''),lastDraft:r.selectedDraft?.id};
    saving=setTimeout(()=>save('profile','preferences',value).catch(fail),120);
  }
  async function initial(){
    const ticket=opening;
    let prefs;
    try{
      await refresh();r.personalSfx=await get('profile','personalSfx')||null;
      r.tapSfx=await get('profile','tapSfx')||null;
      r.communityRows=(await get('profile','market'))?.items||[];
      r.themes=(await get('profile','stageThemes')||[]).map(cleanTheme);
      r.wallet=await loadWallet(r.themes);
      prefs=await get('profile','preferences');
      if(prefs){
        Object.assign(o,settings({...normalPreferences(prefs.preferences),lanes:6}));
        // An existing installation may already have an explicit global look.
        Object.assign(r.performance,performanceOptions(prefs.performance||{recommend:false}));
        Object.assign(r.feel,feel(prefs.feedback));r.visualOffsets=prefs.visualOffsets||{};
        r.midiId=prefs.midiId||'';r.output=prefs.output||'';r.offsets=prefs.offsets||{};
        r.focus=!!prefs.focus;r.favorites=Array.isArray(prefs.favorites)?prefs.favorites:[];r.tiles=!!prefs.tiles;
        r.partnerId=prefs.partnerId||'';r.partnerLag=clamp(Number(prefs.partnerLag)||0,-500,500);
        if(validKeys(prefs.partnerKeys,6))r.partnerKeys=prefs.partnerKeys;
        r.ramp=!!prefs.ramp;
        if(validKeys(prefs.sixKeys,6))r.sixKeys=prefs.sixKeys;
      }
    }catch(e){app.toast(errorText(e),'warn');}
    offset();
    if(!r.active||ticket!==opening){r.ready=true;return;}
    const item=r.local.find(x=>x.key===prefs?.selected);
    const built=LIBRARY.find(x=>x.id===prefs?.selected);
    try{
      const opts={tab:false,restore:item||built?normalPreferences(prefs.preferences):undefined};
      if(route.name==='rhythm' && typeof route.query.audio==='string')await openRecording(route.query.audio);
      else if(item)await openBytes(()=>get('songs',item.key),{...item,...opts});
      else if(LIBRARY.length)await song(built||LIBRARY[0],opts);
      else r.look=await lookFor('');
    }catch(e){fail(e);}
    finally{r.ready=true;if(r.active&&r.music)remember();}
  }
  function speedSection(index,last){
    const bars=r.music.bars;
    if(!bars.length||r.music.length<1)return;
    const first=clamp(index,0,bars.length-1),end=clamp(last,first,bars.length-1);
    o.from=clamp(Math.round(bars[first].at),0,r.music.length-1);
    o.to=end===bars.length-1?r.music.length:clamp(Math.round(bars[end].end),o.from+1,r.music.length);
  }
  watch(()=>[o.mode,o.level,o.rawNotes,o.adaptive,o.speed,o.device,o.track,o.expand,o.arrange,o.hidden,o.strategy,o.lanes,r.customAuto],()=>{
    if(!configuring&&r.ready&&r.active)build();
  });
  watch(()=>[o.device,r.midiId,r.output,r.feel.lowLatency],offset);
  watch([()=>r.output,()=>r.feel.lowLatency],()=>{
    if(r.recordLoading||r.listening)stopListening();
  });
  watch(()=>r.performance.recommend,async recommend=>{
    if(!r.ready||!r.music)return;
    const music=r.music,prior=r.look;
    try{
      const look=await lookFor(music.key);
      if(r.music===music&&prior===r.look&&recommend===r.performance.recommend)r.look=look;
    }catch(e){fail(e);}
  });
  watch(()=>r.feel.visual,v=>{if(r.offsetKey)r.visualOffsets={...r.visualOffsets,[r.offsetKey]:v};},{flush:'sync'});
  watch(()=>[...Object.values(o),...Object.values(r.feel),...Object.values(r.performance),r.focus,r.favorites,r.tiles,r.partnerId,r.partnerKeys,r.partnerLag,r.ramp,r.sixKeys,r.offsets,r.output,r.midiId],remember);
  Object.assign(r,{app,toast,applyLook,resetLook,fail,safe,refresh,stopListening,silenceMain,restoreMain,calibrate,offset,build,
    relinkRecording,playCue,selectSound:()=>playCue('select'),
    setMode,setTab,setEntry,autoVersion,isAuto,readFile,choose:safe(choose),uploaded:safe(uploaded),fromPlayer:safe(fromPlayer),
    song:safe(song),localSong:safe(localSong),openItem:safe(openItem),reparse:safe(reparse),cancel,pauseAnalysis,
    seekRecord:safe(seekRecord),toggleRecord:safe(toggleRecord),audition:safe(audition),launch:safe(launch),finish,leave,retry,rehearse:safe(rehearse),watchPlay:safe(watchPlay),
    addReplay:safe(addReplay),exportReplay:safe(exportReplay),editDraft:safe(editDraft),draft:safe(draft),
    speedSection,remember,updateDraft,deleteDraft:safe(async id=>{
      await writes.get(id);
      await remove('drafts',id);r.unsaved.delete(id);if(r.selectedDraft?.id===id)r.selectedDraft=null;
      r.drafts=r.drafts.filter(x=>x.id!==id);
    })});
  function deactivate(){
    r.active=false;r.pendingLevels=null;r.settingsPage='';cancel();stopListening();leave();
  }
  provide(service,r);
  watch(()=>[r.active,r.ready],()=>{
    if (!r.active || !r.ready) return;
    const incoming=takeConversion('rhythm');
    if (incoming) {
      r.stageMedia=incoming;
      setTab('themes');
    }
  },{flush:'post'});
  watch(()=>route.name==='rhythm'?route.query.audio:null,(id)=>{
    if(typeof id==='string'&&r.active&&r.ready)safe(openRecording)(id);
  },{flush:'pre'});
  onMounted(initial);
  onActivated(()=>{
    r.active=true;
    if(!r.ready||r.loading)return;
    if(route.name==='rhythm' && typeof route.query.audio==='string'){
      if(r.ready && !r.loading)safe(openRecording)(route.query.audio);
    }
    else if(!r.music){r.ready=false;initial();}
    else if(!r.chart)build();
  });
  onDeactivated(deactivate);
  onBeforeUnmount(deactivate);
  return r;
}
