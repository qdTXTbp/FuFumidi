import {createOutput,playbackGain} from './output.js';
import {watchOutputRecovery} from './recovery.js';
import {createPcmDeck,inspectPcm,pcmEligible} from './gapless.js';

// Native decoding stays the default. The optional seamless path only claims
// a compatible, same-clock WAV. Browsing a different library is irrelevant.
export function libraryPlayback({ctx,synth,api,devices,prefs,row,tempo,volume,media,
  lookup,nextId,advance,finished,notify,status,fallback,clock,active,recover,verified}) {
  const graph=createOutput({ctx,synth,devices,onFallback:fallback});
  let deck=null, url='', decoded=false, disposed=false, header=null;
  let unwatch,unsupported='';
  let standby=null, opening=null,miss='', generation=0;
  const current=()=>deck||media();
  const release=uri=>{if(uri?.startsWith('fufu-media:'))void api?.close(uri)?.catch(()=>{});};
  const eligible=item=>pcmEligible(item,prefs(),tempo(),ctx.sampleRate);
  const actualGain=item=>playbackGain(item,prefs().level);
  const wantsNext=()=>prefs().gapless && !prefs().fade ? nextId() : null;
  function clearStandby() {
    if(opening) {
      opening=null;
      void api?.cancel('next')?.catch(()=>{});
    }
    if(!standby)return;
    const {el,url:uri}=standby;
    standby=null;
    el.onerror=el.oncanplay=null;
    el.pause();
    el.removeAttribute('src');
    el.load();
    release(uri);
  }
  function claim(id) {
    if(!standby || !standby.ready || standby.id!==id || wantsNext()!==id)return null;
    if(standby.source && standby.source.path!==lookup(id)?.path){clearStandby();return null;}
    const ready=standby;
    ready.el.onerror=ready.el.oncanplay=null;
    standby=null;
    return ready;
  }
  async function warm() {
    const player=media();
    if(!url || deck || !api || player.paused || !Number.isFinite(player.duration))return;
    const left=player.duration-player.currentTime;
    if(left>Math.max(6,tempo()*4) || left<=0)return;
    const id=wantsNext();
    if(!id || standby?.id===id || opening?.id===id || miss===id)return;
    const item=lookup(id);
    if(!item?.mime || item.startSec!=null || item.endSec!=null)return;
    clearStandby();
    const request=opening={id};
    try {
      const data=await api.open(id,false,'next');
      if(!data?.url)throw Error('PRELOAD');
      if(opening!==request || id!==wantsNext()) {release(data.url);return;}
      const el=new Audio();
      const ticket=standby={id,url:data.url,decoded:data.decoded,source:data.source,ready:false,el};
      el.preload='auto';el.crossOrigin='anonymous';
      el.oncanplay=()=>{
        if(standby!==ticket)return;
        ticket.ready=true;
        verified?.(item,data.source);
        status('ready');
      };
      el.onerror=()=>{
        if(standby!==ticket)return;
        miss=id;
        clearStandby();
        status('fallback');
      };
      el.src=data.url;
    } catch {if(opening===request)miss=id;}
    finally {if(opening===request)opening=null;}
  }
  async function prepare(id,signal) {
    const item=lookup(id);
    if(!eligible(item))return null;
    const stop=()=>{void api.cancel('next')?.catch(()=>{});};
    signal.addEventListener('abort',stop,{once:true});
    let data,descriptor;
    try {
      data=await api.open(id,false,'next');
      if(!data?.url || data.decoded || signal.aborted)return null;
      descriptor=await inspectPcm(data.url,item,ctx.sampleRate,signal);
      if(descriptor && !signal.aborted && verified?.(item,data.source)===false)descriptor=null;
      return descriptor;
    } finally {
      signal.removeEventListener('abort',stop);
      if(!descriptor)release(data?.url);
    }
  }
  function reset(restore=true) {
    unwatch?.();unwatch=null;
    generation++;
    header?.abort();header=null;
    deck?.dispose();deck=null;
    clearStandby();
    graph.attach(null);
    url='';miss='';unsupported='';
    if(restore)void graph.sink.restore();
    status('');
  }
  function nativeAt(position,resume) {
    if(!deck)return;
    const run=++generation;
    deck.dispose();
    deck=null;
    const el=media();
    graph.attach(el);
    el.defaultPlaybackRate=el.playbackRate=tempo();
    el.preservesPitch=true;
    el.src=url;
    if(position>0)el.currentTime=position;
    void graph.apply(row(),prefs(),volume());
    status('fallback');
    if(resume)void el.play().catch(e=>{
      // The same element can already be playing a different selection.
      if(!disposed && generation===run && el.src===url && e.name!=='AbortError')notify();
    });
  }
  async function apply() {
    if(disposed || !url)return;
    const item=row();
    const canStream=!decoded && unsupported!==url && eligible(item);
    if(deck && !canStream)nativeAt(deck.currentTime,!deck.paused);
    if(!canStream) {
      header?.abort();header=null;
      if(!wantsNext())clearStandby();
      status(standby?.ready?'ready':prefs().gapless?'fallback':'native');
    }
    const sink=graph.apply(item,prefs(),volume());
    if(deck)deck.update();
    else if(canStream && !header) {
      const run=generation;
      const pending=header=new AbortController();
      let first;
      try {first=await inspectPcm(url,item,ctx.sampleRate,pending.signal);}
      catch {} // Unfamiliar RIFF variant or failed range request: stay native.
      if(run!==generation || header!==pending || pending.signal.aborted)return;
      header=null;
      if(first && eligible(item)) {
        const el=media(),position=el.currentTime,resume=!el.paused;
        el.pause();
        clearStandby();
        graph.attach(null);
        el.removeAttribute('src');el.load();
        deck=createPcmDeck({ctx,input:graph.input,initial:first,gain:actualGain,nextId:wantsNext,prepare,release,
          onAdvance:(active,previous)=>{
            url=active.url;
            release(previous.url);
            advance(active.row,url);
          },
          onEnd:finished,onStatus:status,
          onFail:position=>{unsupported=url;nativeAt(position,true);},
        });
        status('pcm');
        if(position>0)deck.seek(position);
        void graph.apply(item,prefs(),volume());
        clock();
        if(resume)await deck.play();
      } else {
        if(!first)unsupported=url;
        status('fallback');
      }
    }
    await sink;
  }
  function mount(uri,isDecoded) {
    url=uri;
    decoded=isDecoded;
    graph.attach(media());
    unwatch?.();
    unwatch=watchOutputRecovery({ctx,devices,media:media(),active,recover,notify});
  }
  function dispose() {
    disposed=true;
    reset();
    void graph.dispose();
  }
  function refresh() {
    if(deck){deck.update();return;}
    if((standby||opening) && (standby||opening).id!==wantsNext()) {
      clearStandby();
      status(prefs().gapless?'fallback':'native');
    }
    void warm();
  }
  return {ctx,input:graph.input,apply,current,mount,warm,claim,reset,dispose,volume:graph.volume,
    pcm:()=>!!deck,refresh};
}
