// The browser/system session is an adapter for the active local transport.
// It has no independent clock, player, network access, path or persisted state.
export function bindLibraryMediaSession({ app, watch, bridge, source, media,
  session=globalThis.navigator?.mediaSession, Metadata=globalThis.MediaMetadata,
  doc=globalThis.document }) {
  if (!session || !Metadata) return () => {};
  let owner, id, track, preview, stopped=false, shortcuts=new Set(), revision=0;
  const enabled=new Set();
  const hardware={play:'mediaplaypause',pause:'mediaplaypause',nexttrack:'medianexttrack',
    previoustrack:'mediaprevioustrack',stop:'mediastop'};
  function updateKeys(state) {
    shortcuts=new Set(Object.values(state?.active||{}).map(accel=>String(accel).toLowerCase()));
  }
  const offKeys=bridge?.onHotkeysState?.(state=>{ revision++;updateKeys(state); });
  if (bridge?.hotkeysGet) void Promise.resolve().then(()=>bridge.hotkeysGet()).then(state=>{
    if(!stopped && !revision)updateKeys(state);
  }).catch(()=>{});

  function available() {
    return !stopped && app.isAudio && !app.studioPlaying && app.currentId && source()===app.currentId &&
      app.view!=='rhythm' && !doc?.querySelector?.('[data-rhythm-stage]') &&
      !(preview?.isConnected && !preview.paused && !preview.ended && !preview.muted);
  }
  function release(){
    if(!owner)return;
    // Another player may have taken the session. Never erase foreign metadata.
    if(session.metadata===owner){
      for(const action of enabled)try{session.setActionHandler(action,null);}catch{}
      try{session.setPositionState?.();}catch{}
      try{session.playbackState='none';session.metadata=null;}catch{}
    }
    enabled.clear();owner=id=track=null;
  }
  const actions={
    play:()=>{if(!app.playing)return app.togglePlay();},
    pause:()=>{if(app.playing)return app.togglePlay();},
    stop:()=>app.stopPlay(),
    nexttrack:()=>app.skip(1),
    previoustrack:()=>app.skip(-1),
    seekto:({seekTime})=>seek(seekTime),
    seekforward:({seekOffset})=>seek(position()+offset(seekOffset)),
    seekbackward:({seekOffset})=>seek(position()-offset(seekOffset)),
  };
  // System controls can fire while the UI timer is throttled or suspended.
  function position(){
    const el=media(), sec=el?.currentTime;
    return Number.isFinite(sec) && (!el.src || el.currentSrc===el.src) ? sec : app.curSec;
  }
  function offset(value){return Number.isFinite(value)&&value>0?value:10;}
  function seek(sec){
    if(Number.isFinite(sec) && Number.isFinite(app.totalSec) && app.totalSec>0)
      app.seekSec(Math.max(0,Math.min(sec,app.totalSec)));
  }
  function register(token){
    for(const [name,handle] of Object.entries(actions)){
      try{
        session.setActionHandler(name,async(details={})=>{
          // An OS shortcut registered by Electron already dispatches this key.
          // Never synthesize a second command in response to the same key.
          if(token!==owner || session.metadata!==token || app.currentId!==id ||
             !available() || shortcuts.has(hardware[name]))return;
          try{await handle(details);}catch{}
        });
        enabled.add(name);
      }catch{} // Each optional action has separate platform support.
    }
  }
  function update(){
    const row=app.currentSong;
    if(!available() || !row || (!app.playing && (id!==app.currentId || app.curSec<=0 ||
        !['home','music'].includes(app.view))))return release();
    if(session.metadata && session.metadata!==owner)return release();
    const info=row.audio;
    if(id!==app.currentId || info!==track || owner?.title!==(info?.title||row.name||'')){
      release();
      try{
        owner=new Metadata({title:info?.title||row.name||'',artist:info?.artist||'',album:info?.album||''});
        session.metadata=owner;
        id=app.currentId;track=info;
        register(owner);
      }catch{release();return;}
    }
    try{session.playbackState=app.playing?'playing':'paused';}catch{}
    const duration=app.totalSec;
    if(Number.isFinite(duration) && duration>0 && Number.isFinite(app.curSec)){
      const current=Math.max(0,Math.min(duration,position()));
      const playbackRate=Number.isFinite(app.tempo)&&app.tempo>0?app.tempo:1;
      try{session.setPositionState?.({duration,position:current,playbackRate});}catch{}
    }
  }
  function otherMedia(e){
    if(e.target===media() || e.target?.muted)return;
    if(e.type==='play')preview=e.target;
    else if(preview===e.target)preview=null;
    update();
  }
  const events=['play','pause','ended','emptied'];
  for (const event of events)doc?.addEventListener?.(event,otherMedia,true);
  // Pinia drives updates even when RAF is suspended in a background window.
  const detach=watch([()=>app.currentSong,()=>app.currentSong?.audio,()=>app.playing,
    ()=>app.studioPlaying,()=>app.view,()=>app.tempo,()=>app.totalSec,
    ()=>app.isAudio ? (app.playing ? Math.floor(app.curSec) : app.curSec) : 0],update,{immediate:true});
  return ()=>{
    stopped=true;detach();offKeys?.();release();preview=null;
    for(const event of events)doc?.removeEventListener?.(event,otherMedia,true);
  };
}
