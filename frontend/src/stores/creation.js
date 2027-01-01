import {computed,ref,shallowRef,toRaw} from 'vue';
import {defineStore} from 'pinia';
import {fromMidi,ensure,rangeOf,toMidi,measures,reviewTimeline} from '../core/creation/document.js';
import {encodeMidi,midiSongOptions} from '../core/midi.js';
import {backup,emptyProject,fileName,freeze,getProject,listProjects,makeAsset,moveHistory,persist,
  readAsset,readSource,readVersion,relinkAsset,removeProject,restorePack,withAssets} from '../core/creation/repository.js';

const LAST='fufumidi.creation.active.1';
const plain=v=>JSON.parse(JSON.stringify(v));
export const cleanTitle=name=>String(name||'MIDI').replace(/\.[\w]{1,10}$/,'').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').slice(0,100)||'MIDI';
export const asBytes=song=>encodeMidi(song.tracks,{...midiSongOptions(song),preserveScoreStaff:true});
export const useCreationStore=defineStore('creation',()=>{
  const project=shallowRef(null),doc=shallowRef(null),projects=shallowRef([]);
  const panel=ref('review'),opened=ref(false),busy=ref(false),error=ref(''),missing=ref([]);
  const track=ref(''),muted=ref([]),startBar=ref(1),endBar=ref(0),focus=ref(''),playhead=ref(0);
  const left=ref(true),right=ref(true),density=ref(false),width=ref(286),zoom=ref(1),sideWidth=ref(198);
  const preview=shallowRef(null),renderSelection=shallowRef(null),renderTab=ref('single'),producing=ref(false);
  const version=computed(()=>project.value?.versions.find(v=>v.id===project.value.head));
  const sourceSeconds=ref(0);
  const timeline=computed(()=>reviewTimeline(doc.value,sourceSeconds.value));
  const nBars=computed(()=>timeline.value?measures(timeline.value).count:1);
  const region=computed(()=>timeline.value?rangeOf(timeline.value,startBar.value,endBar.value):null);
  const audio=computed(()=>project.value?.assets.find(a=>a.id===doc.value?.source?.sourceId&&a.kind==='audio')||
    project.value?.assets.find(a=>a.kind==='audio'));
  const available=computed(()=>doc.value?.tracks.filter(t=>t.notes.length)||[]);
  const current=computed(()=>doc.value?.tracks.find(t=>t.id===track.value)||available.value[0]);
  const refresh=async()=>{projects.value=await listProjects();};
  let init;
  async function guard(operation){
    if(busy.value)return false;
    busy.value=true;
    error.value='';
    try{return (await operation())??true;}
    catch(e){error.value=e?.message||String(e);return false;}
    finally{busy.value=false;}
  }
  function activate(p,d){
    const changed=project.value?.id!==p.id;
    project.value=p; doc.value=d;preview.value=null;
    if(changed){
      sourceSeconds.value=0;
      if(!producing.value)renderSelection.value=null;
      const layout=p.layout||{};
      track.value=layout.track||'';
      muted.value=Array.isArray(layout.muted)?layout.muted:[];
      startBar.value=Number(layout.startBar)||1;endBar.value=Number(layout.endBar)||0;
      zoom.value=Math.max(.25,Math.min(12,Number(layout.zoom)||1));
      left.value=layout.left!==false;right.value=layout.right!==false;
      density.value=!!layout.density;
      width.value=Math.max(228,Math.min(486,Number(layout.width)||286));
      sideWidth.value=Math.max(150,Math.min(340,Number(layout.sideWidth)||198));
      playhead.value=region.value?.from||0;
      focus.value='';
      missing.value=p.assets.filter(a=>!a.path&&!a.embedded).map(a=>a.id);
    }
    if(track.value&&!d.tracks.some(t=>t.id===track.value))track.value='';
    startBar.value=region.value.first;
    if(endBar.value)endBar.value=region.value.last;
    try{localStorage.setItem(LAST,p.id);}catch{}
  }
  function layout(){
    return {startBar:startBar.value,endBar:endBar.value,track:track.value,muted:[...muted.value],zoom:zoom.value,
      density:density.value,left:left.value,right:right.value,width:width.value,sideWidth:sideWidth.value};
  }
  async function openProject(id){
    const p=await getProject(id);
    ensure(p,'missing');
    activate(p,await readVersion(p));
  }
  const ready=()=>init??=(async()=>{
    await refresh();
    let id;
    try{id=localStorage.getItem(LAST);}catch{}
    if(id&&projects.value.some(p=>p.id===id)&&!project.value&&!busy.value)
      await guard(()=>openProject(id));
  })().catch(e=>{init=null;error.value=e.message||'projectStorage';});
  async function storeVersion(p,d,name,opts){
    const {project:next,blocks}=await freeze(p,d,name,opts);
    const saved=await persist(next,blocks);
    activate(saved,d);
    await refresh();
  }
  const select=id=>guard(async()=>{await openProject(id);opened.value=true;});
  const edit=(change,name,operation='edit',report=null,entries=[])=>guard(async()=>{
    const p=project.value;
    ensure(p&&doc.value,'missing');
    const next=typeof change==='function'?await change(doc.value):change;
    ensure(next,'invalidProject');
    await storeVersion({...p,layout:layout()},toRaw(next),name,{operation,report:report&&plain(report),entries});
  });
  const history=dir=>guard(async()=>{
    const p=moveHistory({...project.value,layout:layout()},dir);
    const d=await readVersion(p);
    activate(await persist(p),d);await refresh();
  });
  const update=changes=>guard(async()=>{
    ensure(project.value,'missing');
    project.value=await persist({...project.value,layout:layout(),...plain(changes)});
    if('name' in changes)await refresh();
  });
  async function saveLayout(){
    if(!project.value||busy.value||producing.value||JSON.stringify(layout())===JSON.stringify(project.value.layout))return;
    await update({});
  }
  const create=({bytes,name,path='',engine='',model='',source=null,sources=[],observations=[],evidence='',evidenceData=null,region=null,
    report=null,operation='import',take='v1',original=null,alternate=null})=>guard(async()=>{
    const entries=[],parents=[];
    for(const item of [...(source?[source]:[]),...sources]){
      let data=item.bytes;
      if(!data&&item.path&&item.embedded!==false)data=await readSource(item.path,item.kind);
      const s=await makeAsset({...item,bytes:data});
      entries.push(s);parents.push(s.asset.id);
    }
    const entry=await makeAsset({name:fileName(name||path),kind:'midi',bytes:original||bytes,path,parents});
    entries.push(entry);
    const title=cleanTitle(fileName(name||path));
    const d=fromMidi(bytes,{name:title,engine,model,observations,evidence,evidenceData,region,sourceId:parents[0]||entry.asset.id});
    await storeVersion(emptyProject(title),d,take,{entries,operation,report:report&&plain(report)});
    if(alternate){
      const next=fromMidi(alternate.bytes,{name:title,engine,model,sourceId:d.source.sourceId});
      await storeVersion(project.value,next,alternate.title,{operation:'arrangement',report:plain(alternate.settings||{})});
      const original=moveHistory(project.value,'undo');
      activate(await persist(original),d);
    }
    panel.value='review';opened.value=true;
  });
  const fromCurrent=item=>{
    if(!item?.song){error.value='midiRequired';return false;}
    return create({name:item.name+'.mid',bytes:asBytes(item.song),original:item.__bytes,engine:'MIDI',path:item.meta?.path||''});
  };
  const openPack=file=>guard(async()=>{
    const {project:p,blocks}=await restorePack(file);
    const d=await readVersion(p,p.head,key=>blocks.get(key));
    activate(await persist(p,blocks),d);
    await refresh();opened.value=true;panel.value='assets';
  });
  const save=(name,data)=>window.fuBridge.saveBinary({name,data,saveCopy:true});
  const savePack=()=>guard(async()=>{
    const blob=await backup(project.value);
    const result=await save(cleanTitle(project.value.name)+'.fuflow',new Uint8Array(await blob.arrayBuffer()));
    if(result.canceled)return false;
    ensure(result.ok,result.error||'projectStorage');
    return result.path;
  });
  async function append(entries,p=project.value){
    const {project:next,blocks}=withAssets(p,entries);
    project.value=await persist(next,blocks);
  }
  const attach=(items,expectedId=project.value?.id)=>guard(async()=>{
    const p=project.value;
    ensure(p&&p.id===expectedId,'projectChanged');
    const entries=[];
    for(const item of items)entries.push(await makeAsset({...item,version:item.version??p.head}));
    await append(entries,p);
  });
  const exportMidi=(format=1,document=doc.value)=>guard(async()=>{
    const data=toMidi(document,{format});
    const result=await save(cleanTitle(project.value.name)+'-v'+String(project.value.versions.indexOf(version.value)+1)+'-'+format+'.mid',data);
    if(result.canceled)return false;
    ensure(result.ok,result.error||'projectStorage');
    await append([await makeAsset({name:fileName(result.path),kind:'export',bytes:data,path:result.path,version:project.value.head})]);
    return result.path;
  });
  const relink=(id,file)=>guard(async()=>{
    ensure(file.size>0&&file.size<=256*1024**2,'tooLarge');
    project.value=await relinkAsset(project.value,id,await file.arrayBuffer(),window.fuBridge.pathForFile?.(file)||'');
    missing.value=missing.value.filter(k=>k!==id);
  });
  const checkAssets=()=>guard(async()=>{
    const ids=[];
    for(const a of project.value.assets)try{await readAsset(a);}catch{ids.push(a.id);}
    missing.value=ids;
    return ids;
  });
  const drop=()=>guard(async()=>{
    if(producing.value)throw Error('projectChanged');
    const id=project.value.id;
    await removeProject(project.value);
    const {clearRecipeCache}=await import('../core/creation/recipes.js');
    await clearRecipeCache(id).catch(()=>{});
    project.value=null;doc.value=null;preview.value=null;renderSelection.value=null;
    try{localStorage.removeItem(LAST);}catch{}
    await refresh();if(projects.value.length)await openProject(projects.value[0].id);
  });
  function setBars(first,last=0){
    const r=rangeOf(timeline.value,first,last);
    startBar.value=r.first;endBar.value=last?r.last:0;
    playhead.value=r.from;preview.value=null;
  }
  function open(panelName='review'){
    panel.value=panelName;opened.value=true;
  }
  return {project,version,doc,timeline,sourceSeconds,preview,renderTab,producing,projects,track,muted,available,current,panel,opened,busy,error,audio,focus,missing,
    left,right,density,sideWidth,width,zoom,playhead,startBar,endBar,nBars,region,renderSelection,ready,refresh,select,
    create,fromCurrent,edit,update,history,saveLayout,openPack,savePack,exportMidi,checkAssets,attach,relink,drop,setBars,open};
});
