// A tour is local to one renderer. Never persist file names, paths, queries or job IDs.
export const ACTION_PROGRESS = 'fufumidi_guide_actions_v1';
export const GOALS = [
  ['library','views'], ['library','import'], ['playedit','roll'], ['create','queue'], ['create','review'], ['playedit','training'],
  ['rhythm','keys'], ['create','render'], ['resources','models'], ['appearance','shortcuts'],
];

// Maps stable academy lesson and studio lab IDs to a relevant step, never to a chapter index.
export const LESSON_STEPS = {
  library:'library.import', localAudio:'library.local', link:'library.link', play:'library.views',
  viz:'library.viz', score:'library.score', rhythm:'rhythm.keys', edit:'playedit.roll', lyrics:'playedit.lyrics',
  analyze:'playedit.analysis', arrange:'playedit.arrange', transcribe:'create.queue', omr:'create.score-input',
  singer:'playedit.singer', pitch:'playedit.singer', bank:'playedit.training', cover:'playedit.cover',
  mix:'playedit.cover', speech:'playedit.speech', ai:'start.dot', batch:'create.queue', convert:'create.render',
  plugins:'resources.plugins', appearance:'appearance.look', update:'appearance.shortcuts', finale:'start.help',
};
export const ACTIONS = {
  'start.dot': '打开 Dot 面板后，这一步才会完成。',
  'library.views':'按播放键或快捷键试听一首 MIDI 或本地音频，然后暂停。',
  'appearance.tasks':'点任务中心，查看正在执行或已完成的任务。',
  'library.source': '试着切换曲库，当前播放不会中断。',
  'library.import': '导入一首新的 MIDI，取消选择不会计入进度。',
  'library.local': '添加一首新的本地音频。',
  'rhythm.keys': '六键练习里依次完成短按、双键和长按。按提示的键操作，不计入成绩。',
  'rhythm.show': '打开演奏设置查看延迟校准。',
  'playedit.roll':'打开练习副本，改动一个音符后试听。当前工程不受影响。',
  'playedit.arrange': '切换到编排时间线。',
  'playedit.training': '在调教卷帘顶栏点「声库制作」。无需开始训练。',
  'resources.install': '选择一个已安装模型查看状态，或下载后等待校验通过。',
  'create.delivery': '更改输出选项后可以再切回来。',
  'create.run': '开始转录并等待入库。退出引导不会取消任务。',
  'create.takes': '在同一首曲目的 A 和 B 之间切换。',
  'create.queue': '添加一个短录音，等队列读出音频时长。',
  'create.engines': '试选一个已就绪的模型。内置 Dettato 2.0.1 可离线使用。',
  'create.listen': '播放选段，在底栏切换原声与 MIDI。请保持选区不变。',
  'create.review': '从已完成的转录结果打开校对与编排。',
  'resources.models': '搜索一个模型，确认列表有匹配项。',
  'appearance.look': '打开外观面板。',
  'appearance.shortcuts': '打开设置面板。',
};
export function readActions(raw) {
  try {
    const ids=JSON.parse(raw);
    return Array.isArray(ids) ? [...new Set(ids.filter(id=>typeof id==='string' && Object.hasOwn(ACTIONS,id)))] : [];
  } catch { return []; }
}

// Bind delayed successes to the initiating step and request, even after returning to the same step.
export function createActionSession() {
  let active=null;
  const match=(s,key,id)=>!!s && s===active && s.key===key && id!=null && id!=='' && (s.matches?.(id)!==false);
  function accept(s,id,data){
    if(!match(s,s?.key,id))return false;
    if(s.verify?.(id,data,s.notify)===false)return false;
    active=null;
    s.accept(id,data);
    return true;
  }
  function follow(s,key,id,message,complete,detail){
    if(!match(s,key,id)||s.job!=null && s.job!==id)return false;
    s.job=id;
    s.bound?.(id);
    s.notify(message);
    return complete ? accept(s,id,detail) : true;
  }
  return {
    enter(key,accept,notify=()=>{},{matches,verify,bound}={}){
      const session={key,accept,notify,matches,verify,bound};
      active=session;
      return ()=>{ if(active===session)active=null; };
    },
    // A probe, a real playback callback or a trainer retains its starting
    // session. Never let a late result complete a re-opened guide.
    observe(key){
      const s=active;
      if(!s||s.key!==key)return null;
      return (id,detail)=>accept(s,id,detail);
    },
    followJob(key,id,message){
      const current=active;
      if(!follow(current,key,id,message))return ()=>false;
      const token=Symbol();
      current.attempt=token;
      return (msg,done=false,release=false,detail)=>{
        if(active!==current||current.attempt!==token)return false;
        if(release){this.release(key,id,msg);return false;}
        return follow(current,key,id,msg,done,detail);
      };
    },
    follow(key,id,message,complete=false,detail){
      return follow(active,key,id,message,complete,detail);
    },
    release(key,id,message){
      if(active?.key===key&&active.job===id){active.job=null;active.attempt=null;active.notify(message);}
    },
    begin(key,id){
      const current=active;
      if(!match(current,key,id))return ()=>false;
      const token=Symbol();
      current.token=token;
      return (completed,detail)=>{
        if(current.token!==token||completed!==id)return false;
        return accept(current,id,detail);
      };
    }
  };
}
export const guideActions=createActionSession();

export function changedForStep(key,before,after) {
  if(key==='library.import'||key==='library.local'||key==='create.queue'){
    const seen=new Set(before);
    return after.some(id=>id!=null && !seen.has(id));
  }
  if(key==='library.source')return before!==after && ['audio','midi'].includes(after);
  if(key==='resources.models'||key==='create.delivery')return !!after && before!==after;
  return before===false && after===true;
}

// Route an explicit local request to an open tour, or consume it on mount.
// Retain only an internal chapter.step code, never the message or search text.
const pending=new WeakMap(), listeners=new WeakMap();
export function requestGuide(app,key){
  if(!/^[a-z]+\.[a-z-]+$/.test(key))return;
  const receive=listeners.get(app);
  if(receive)receive(key);
  else pending.set(app,key);
  app.ui.guideOpen=true;
}
export function listenForGuide(app,receive){
  listeners.set(app,receive);
  const key=pending.get(app);
  pending.delete(app);
  if(key)receive(key);
  return ()=>{if(listeners.get(app)===receive)listeners.delete(app);};
}

// Use the current route as a hint only. Never navigate while searching the directory.
export function routeSuggestion(chapters, hash) {
  const [path,q]=hash.split('?'), params=new URLSearchParams(q);
  let best=null, weight=0;
  chapters.forEach((c,chapter)=>c.steps.forEach((s,step)=>{
    if(!s.route)return;
    const [p,search]=s.route.split('?');
    if(p!==path)return;
    let score=1;
    for(const [k,v] of new URLSearchParams(search)){
      if(params.has(k) && params.get(k)!==v)return;
      if(params.get(k)===v)score++;
    }
    if(score>weight){best={chapter,step,title:s.title};weight=score;}
  }));
  return best;
}
