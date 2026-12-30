import {ensure} from './document.js';
import {sha256} from './repository.js';

const mb=1024**2;
const encoded=value=>new TextEncoder().encode(JSON.stringify(value));
export const presets={
  correct:['off','light','strict'], arrange:['off','chamber','acoustic','electric'],
  model:['basic','piano_pt','miros','muscriptor','yourmt3','transkun','aria','hft'],
};
const isRecord=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const records=value=>Array.isArray(value)?value.filter(isRecord):[];
export function settingsForRecipe(input){
  const steps=records(input?.steps);
  const pick=(key,fallback)=>{
    const value=steps.find(s=>s.type===key)?.preset??input?.[key];
    return presets[key].includes(value)?value:fallback;
  };
  return {correct:pick('correct','light'),arrange:pick('arrange','off'),model:pick('model','basic'),
    asset:typeof input?.asset==='string'?input.asset:'',budget:[64,128,256].includes(input?.budget)?input.budget:128};
}

// A current-song render has no project/version. Never match two missing IDs
// or attach a previous project's checkpoint to a fresh selection.
function matchesProject(project,source){
  const {first,last}=source?.region||{};
  return typeof source?.id==='string'&&source.id&&source.id===project?.id&&
    typeof source.version==='string'&&source.version&&Number.isSafeInteger(first)&&first>0&&Number.isSafeInteger(last)&&last>=first;
}
const stepTypes=['extract','transcribe','correct','arrange','chart','render','deliver'];
const phases=['running','paused','done','failed','canceled'];
const restored=state=>state==='running'?'paused':state;
export function restoreRecipe(project,source){
  if(!matchesProject(project,source))project=null;
  const assets=records(project?.assets).filter(a=>a.id&&['audio','video'].includes(a.kind));
  const recipe=records(project?.recipes).find(r=>r.name==='workbench');
  const config=settingsForRecipe(recipe);
  const result={project,assets,config,phase:'',states:{}};
  if(!recipe)return result;
  if(config.asset&&!assets.some(a=>a.id===config.asset)){
    config.asset='';
    return result;
  }
  const job=records(project.jobs).find(j=>j.type==='recipe'&&j.version===source.version&&
    j.first===source.region.first&&j.last===source.region.last&&isRecord(j.states)&&
    (j.phase==='ready'||phases.includes(j.phase)));
  if(!job)return result;
  result.phase=restored(job.phase);
  for(const type of stepTypes){
    const state=job.states[type];
    if(state==='cached'||phases.includes(state))result.states[type]=restored(state);
  }
  return result;
}

export function recipeChanges(project,source,config,phase,states){
  ensure(matchesProject(project,source),'projectChanged');
  const recipe={name:'workbench',...config,steps:['model','correct','arrange'].map(type=>({type,preset:config[type]}))};
  const job={type:'recipe',version:source.version,first:source.region.first,last:source.region.last,
    states:{...states},phase:phase||'ready',updated:Date.now()};
  return {recipes:[recipe,...records(project.recipes).filter(r=>r.name!=='workbench')],
    jobs:[job,...records(project.jobs).filter(j=>j.type!=='recipe')]};
}

// Descriptors contain only the dependencies that affect this output. A change
// in a codec or credit must not cause another inference pass on the same audio.
export function recipePlan(cfg,o,needs,bank,asset){
  const steps=[];
  const push=(type,inlet,outlet,preset,params={})=>steps.push({type,inlet,outlet,preset,params});
  if(asset){
    push('extract',asset.kind,'WAV','PCM 24',{hash:asset.sha256});
    push('transcribe','WAV','MIDI',cfg.model);
  }
  if(cfg.correct!=='off')push('correct','MIDI','MIDI',cfg.correct);
  if(cfg.arrange!=='off')push('arrange','MIDI','MIDI',cfg.arrange);
  if(needs.level)push('chart','MIDI','.fulevel',o.lanes+'K · Lv.'+o.level,{credit:o.credit});
  if(needs.mix)push('render','MIDI','WAV',o.rate+' Hz · '+o.bits+' bit',{
    bank,gain:o.gain,channels:o.channels,lufs:o.lufs,tail:o.tail,mode:o.mode});
  push('deliver',needs.mix?'MIDI + WAV':'MIDI',o.formats.join(' · '),'manifest.json');
  return steps;
}

// Reusable outputs are bounded, local and disposable. They are never included
// in a project backup and never contain paths, executable data or permissions.
let opened;
function db(){
  return opened??=new Promise((resolve,reject)=>{
    const r=indexedDB.open('FuFumidi-RecipeCache',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('steps').createIndex('at','at');
    r.onsuccess=()=>{r.result.onversionchange=()=>{r.result.close();opened=null;};resolve(r.result);};
    r.onerror=r.onblocked=()=>reject(Error('projectStorage'));
  }).catch(e=>{opened=null;throw e;});
}
async function transaction(mode,body){
  const database=await db();
  return new Promise((resolve,reject)=>{
    const tx=database.transaction('steps',mode),store=tx.objectStore('steps');
    let value;
    tx.oncomplete=()=>resolve(value);
    tx.onabort=()=>reject(Error('projectStorage'));
    body(store,v=>{value=v;});
  });
}
export function clearRecipeCache(project){
  return transaction('readwrite',store=>{
    store.delete(IDBKeyRange.bound(project+':',project+':\uffff'));
  });
}
export const recipeCache={
  async get(key){
    const entry=await transaction('readonly',(store,done)=>{store.get(key).onsuccess=e=>done(e.target.result);});
    if(entry?.data instanceof Uint8Array&&entry.data.length<=256*mb&&await sha256(entry.data)===entry.hash)
      return entry.data;
  },
  async put(key,data){
    const hash=await sha256(data);
    await transaction('readwrite',store=>{
      store.put({data,hash,at:Date.now()},key);
      let used=data.length,items=1;
      store.index('at').openCursor(null,'prev').onsuccess=e=>{
        const cur=e.target.result;
        if(!cur)return;
        if(cur.primaryKey!==key){
          const size=cur.value.data.length;
          if(used+size>256*mb||items>=32)cur.delete();
          else{used+=size;items++;}
        }
        cur.continue();
      };
    });
  },
};

// "deliver" is a side effect. Never cache a destination, resume a write into
// an old folder or treat an interrupted publication as a completed one.
export async function executeRecipe({plan,scope,budget=128,signal,run,apply,notify=()=>{},pause=()=>false,
  rerun='',cache=recipeCache}){
  const prefix=(scope.id||'local')+':';
  let seed=await sha256(encoded(['recipe-v1',scope])),forced=false;
  for(const step of plan){
    signal.throwIfAborted();
    if(step.type===rerun)forced=true;
    const key=prefix+await sha256(encoded([seed,step]));
    await notify(step,'running');
    signal.throwIfAborted();
    if(step.type==='deliver')return {paused:false};
    let data=forced?null:await cache.get(key);
    signal.throwIfAborted();
    const hit=!!data;
    if(!hit){
      data=await run(step);
      signal.throwIfAborted();
      ensure(data instanceof Uint8Array&&data.length>0,'missing');
    }
    ensure(data.byteLength<=budget*mb,'tooLarge');
    await apply(step,data);
    if(!hit)await cache.put(key,data);
    signal.throwIfAborted();
    if(!['chart','render'].includes(step.type))seed=await sha256(encoded([key,await sha256(data)]));
    await notify(step,hit?'cached':'done');
    signal.throwIfAborted();
    if(pause())return {paused:true};
  }
  throw Error('selectFormat');
}
