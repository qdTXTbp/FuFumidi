import { computed, nextTick, ref, shallowRef, watch, onBeforeUnmount, onDeactivated } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useListening } from '../../stores/listening.js';
import { readMidiReference } from '../../core/media-library/linked.js';
import { resolveAssociation, linkedClock } from '../../core/media-library/pairing.js';
import { audioLyricIndex, loadAudioCover } from '../../core/media-library/metadata.js';
import { readLibraryLyrics } from '../../core/media-library/analyser.js';
import { signalPages, mediaPosition, videoRoute, visualId } from '../../core/media-library/audio-video.js';
import { createAudioSpectrum } from '../../core/viz/audio-spectrum.js';
import { t } from '../../core/i18n.js';

export function useAudioVideo(app,creation,ve,redraw,stop) {
  const route=useRoute(), router=useRouter(), audio=useListening();
  const id=ref(''), linked=ref(false), rate=ref(1), mode=ref('bars');
  const src=shallowRef(null), issue=ref(''), analysing=ref(false);
  const row=computed(()=>audio.byId.get(id.value));
  const current=computed(()=>audio.current || audio.selected);
  const choice=computed(()=>resolveAssociation(audio.links,row.value,app.midiSongs,'viz'));
  const confirmed=computed(()=>choice.value.status==='confirmed');
  const open=computed(()=>!!id.value);
  const pure=computed(()=>open.value && !linked.value);
  const bridge=window.fuBridge?.localAudio;
  let epoch=0, previous='waterfall', lastRoute='', active=true, pending=null;

  function browse(tab) {
    if(ve.veBusy)return;
    if(tab==='link' && row.value) audio.alignmentId=row.value.id;
    audio.prefs.tab=tab;audio.browse('audio');router.push('/music');
  }
  function select(item,withMidi=false) {
    if(ve.veBusy)return;
    if(!item && !id.value)return browse('library');
    const target=item?videoRoute(item,withMidi):{path:'/transcode',query:{tab:'convert'}};
    router.replace(target);
  }
  function readRoute(){
    if((route.path!=='/transcode'||route.query.tab!=='convert')&&route.path!=='/convert'){
      lastRoute='';return;
    }
    if(ve.veBusy || lastRoute===route.fullPath)return;
    lastRoute=route.fullPath;
    const key=typeof route.query.audio==='string'?route.query.audio:'';
    const pair=!!key && route.query.linked==='1';
    if(key)creation.renderTab='single';
    if(key===id.value && pair===linked.value)return;
    stop();
    if(!id.value)previous=ve.visual;
    if(key!==id.value){rate.value=1;mode.value=visualId(audio.prefs.visual);ve.durMode='full';}
    id.value=key;linked.value=pair;
    ve.visual=key?(pair?'waterfall':'spectrum'):previous;
  }
  watch([()=>route.fullPath,()=>ve.veBusy],readRoute,{immediate:true,flush:'post'});

  function release(){
    epoch++;pending=null;src.value?.pages.dispose();src.value?.visual.dispose();
    src.value=null;issue.value='';analysing.value=false;
  }
  async function load() {
    if(ve.veBusy)return;
    release();
    if(!active)return;
    const item=row.value, pair=linked.value?choice.value:null, rev=epoch;
    if(!open.value)return;
    if(!item || !bridge || item.legacy || audio.missing[item.id] || !(item.duration>0)){
      issue.value=t('请在音频曲库中重新定位文件');return;
    }
    if(pair && pair.status!=='confirmed'){issue.value=t('关联已失效，请重新对齐或改用音频画面');return;}
    const valid=()=>rev===epoch;
    try{
      const midi=pair?await readMidiReference(pair.midi):null;
      if(!valid())return;
      const clock=pair?linkedClock(pair.record,midi,item.duration):null;
      const [lyrics,cover]=await Promise.all([
        readLibraryLyrics(item).catch(()=>null),
        loadAudioCover(item,valid).then(async url=>{
          if(!url||!valid())return null;
          const image=new Image();image.src=url;await image.decode();return image;
        }).catch(()=>null)
      ]);
      if(!valid())return;
      const title=item.title||item.displayName;
      const visual=createAudioSpectrum({mode:mode.value,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches});
      // A plain audio source has no fabricated tracks, tempo or notes.
      src.value={id:item.id,title,artist:item.artist,row:item,duration:item.duration,clock,
        song:midi || {name:title,totalSec:item.duration}, lyrics,cover,visual,mode:mode.value,
        pages:signalPages(bridge,item,rate.value<1?120:60),
        accent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()};
      await nextTick();if(valid())redraw();
    }catch(err){
      if(valid())issue.value=err?.message==='linkChanged' ? t('关联已失效，请重新对齐或改用音频画面') : t('无法读取音频或对应的 MIDI');
    }
  }
  watch([id,linked,mode,()=>rate.value<1,()=>row.value,()=>audio.missing[id.value],
    ()=>linked.value?choice.value.record:null,()=>linked.value?choice.value.status:'',
    ()=>ve.veBusy],()=>{if(!ve.veBusy)void load();},{immediate:true});
  function warm(time,done) {
    const source=src.value;
    if(!source || ve.veBusy || !active || issue.value)return;
    const page=Math.floor(time/4);
    if(pending?.source===source && pending.page===page)return;
    const token=pending={source,page};analysing.value=true;
    source.pages.ensure(time).then(()=>{
      if(pending===token && source===src.value && !ve.veBusy)done();
    }).catch(error=>{
      if(pending===token && source===src.value && !ve.veBusy && error.name!=='AbortError'){
        issue.value=t('读取音频画面失败，请重试');stop();
      }
    }).finally(()=>{if(pending===token){pending=null;analysing.value=false;}});
  }
  function resume(){
    active=true;
    if(open.value && !src.value && !ve.veBusy)void load();
  }
  onDeactivated(()=>{active=false;stop();if(!ve.veBusy)release();});
  onBeforeUnmount(release);
  return {id,open,pure,linked,mode,rate,row,current,issue,analysing,src,confirmed,choice,select,browse,
    reload:load,warm,resume,bridge};
}

export function audioFrame(source,time,signal,fallback) {
  const position=mediaPosition(source.clock,time);
  const lines=source.lyrics?.lines;
  const lyric=source.lyrics?.timed ? lines[audioLyricIndex(lines,time)]?.text||'' :
    (position.tick!=null && source.clock ? fallback(source.song,position.tick):'');
  return {...position,signal,source,lyricAt:!source.clock && source.mode==='lyrics'?'':lyric};
}
