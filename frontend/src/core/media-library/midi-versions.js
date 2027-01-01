// Private MIDI variants. Only the normal primary record belongs to the shared song index.
// Never serialize this store (or source audio and task references) into MIDI cloud payloads.
let opening;
function open(){
  if(!opening)opening=new Promise((resolve,reject)=>{
    const req=indexedDB.open('FuFumidi-LocalMidiVersions',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('versions',{keyPath:'id'});
    req.onsuccess=()=>{
      req.result.onversionchange=()=>{req.result.close();opening=null;};
      resolve(req.result);
    };
    req.onerror=req.onblocked=()=>reject(Error('曲目版本存储不可用'));
  }).catch(e=>{opening=null;throw e;});
  return opening;
}
async function transaction(id,change){
  const db=await open();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('versions',change?'readwrite':'readonly');
    const store=tx.objectStore('versions');
    let result,error;
    const request=store.get(id);
    request.onsuccess=()=>{
      try{
        result=request.result;
        if(change){
          result=change(result);
          if(result)store.put(result);else store.delete(id);
        }
      }catch(e){error=e;tx.abort();}
    };
    tx.onabort=()=>reject(error||tx.error||Error('曲目版本未保存'));
    tx.oncomplete=()=>resolve(result);
  });
}
export function activeVersion(row,fp){
  if(!row||row.primaryFp!==fp)return null;
  return row.takes[row.active]||row.takes[row.primary]||null;
}
export function summaryOf(row){
  if(!row)return null;
  return {primary:row.primary,active:row.active,taskId:row.taskId,primaryFp:row.primaryFp,
    takes:Object.entries(row.takes).map(([id,t])=>({id,edited:!!t.edited,tracks:t.tracks,duration:t.duration,step:t.step,strength:t.strength}))};
}
export function mergeVersions(row,{id,primaryFp,taskId,primary,takes}){
  if(row&&(row.taskId!==taskId||row.primary!==primary||row.primaryFp!==primaryFp))
    throw Error('曲目已有独立修改，请另存为新曲目');
  const versions={...row?.takes};
  for(const [key,take] of Object.entries(takes)){
    if(!versions[key])versions[key]=take;
    else if(key!==primary&&versions[key].fp!==take.fp&&!versions[key].edited)versions[key]=take;
  }
  if(!versions[primary])throw Error('主版本缺失');
  return {id,primaryFp,taskId,primary,active:row?.active||primary,takes:versions};
}
// A new arrangement is always a sibling. It cannot replace an edited take,
// switch playback, or silently move another project's variants into this one.
export function appendTake(row,{id,primaryFp,taskId,primary,original,arranged}){
  if(!id||!taskId||!primaryFp||!original||!arranged?.bytes)throw Error('主版本缺失');
  if(row&&(row.taskId!==taskId||row.primaryFp!==primaryFp||row.primary!==primary))
    throw Error('曲目已有独立修改，请另存为新曲目');
  if(!row&&primaryFp!==original.fp)throw Error('曲目已有独立修改，请另存为新曲目');
  const takes=row?{...row.takes}:{[primary]:original};
  if(!Object.entries(takes).some(([key,v])=>key!=='performance'&&v.fp===arranged.fp&&
     v.step===arranged.step&&v.strength===arranged.strength&&!v.edited)){
    let name='arranged';
    for(let n=2;Object.hasOwn(takes,name);n++)name='arranged_'+n;
    takes[name]={...arranged};
  }
  return {id,primaryFp,taskId,primary,active:row?.active||primary,takes};
}
export const addArrangement=input=>transaction(input.id,row=>appendTake(row,input));
export const readVersions=id=>transaction(id);
export const attachVersions=input=>transaction(input.id,row=>mergeVersions(row,input));
export const forgetVersions=id=>transaction(id,()=>null);
export const selectVersion=(id,active,fp)=>transaction(id,row=>{
  if(!activeVersion(row,fp)||!Object.hasOwn(row.takes,active))throw Error('版本已失效，请重新导入');
  return {...row,active};
});
export const saveVersion=(id,key,take,fp)=>transaction(id,row=>{
  if(!activeVersion(row,fp)||row.active!==key)throw Error('版本已切换，请重新打开曲目');
  row.takes[key]={...row.takes[key],...take,edited:true};
  if(key===row.primary)row.primaryFp=take.fp;
  return row;
});
