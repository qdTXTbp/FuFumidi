// Preserve the actual IPC path or browser File. This key never leaves the renderer.
const MEDIA = new Set(('mp3 wav flac m4a aac ogg oga opus wma mp4 mkv avi mov webm aiff aif au snd caf m4v m4s ts mpg mpeg flv 3gp amr mka alac ape wv m4b').split(' '));
export function mediaInput(path) {
  return typeof path==='string' && !/[\0\r\n]/.test(path) && MEDIA.has(path.split(/[\\/]/).pop().split('.').at(-1)?.toLowerCase()) && /\.[a-z0-9]+$/i.test(path);
}
export function sourceKey(path) {
  const value=String(path || '');
  return /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(value)
    ? value.replace(/\\/g,'/').toLowerCase() : value;
}

// Grants returned by the native selector are per selection, not per path.
// Never release a grant retained by an active entry, even on capacity failure.
export function splitInputs(rows, files, limit=4096) {
  const byPath=new Map(rows.map(row=>[sourceKey(row.path),row]));
  const held=new Set(rows.map(row=>row.id)), ids=new Set(held);
  const release=new Set(), added=[];
  let duplicate=null;
  for(const file of files) {
    const key=sourceKey(file.path);
    if(byPath.has(key) || ids.has(file.id)) {
      duplicate??=byPath.get(key) || file;
      if(!ids.has(file.id))release.add(file.id);
      continue;
    }
    byPath.set(key,file);ids.add(file.id);
    added.push(file);
  }
  const overflow=rows.length+added.length>limit;
  if(overflow)for(const file of added)release.add(file.id);
  return {added:overflow?[]:added,duplicate,overflow,
    release:[...release].filter(id=>!(overflow?held:ids).has(id))};
}

// Only shuffle the unlocked slots. Entries that started processing while the
// pointer was in flight become immovable, including on keyboard reorders.
export function jobPositions(keys) {
  return new Map(keys.map((id,index)=>[String(id),{id,index}]));
}

export function reorderJobs(rows, keys, from, target, before, id=row=>row.id) {
  const allowed=new Set(keys);
  if(from===target || !allowed.has(from) || !allowed.has(target))return false;
  const slots=[], moving=[];
  rows.forEach((row,i)=>{if(allowed.has(id(row))){slots.push(i);moving.push(row);}});
  const index=moving.findIndex(row=>id(row)===from);
  if(index<0)return false;
  const [row]=moving.splice(index,1);
  const to=moving.findIndex(other=>id(other)===target);
  if(to<0 || index===to+Number(!before))return false;
  moving.splice(to+Number(!before),0,row);
  for(let i=0;i<slots.length;i++)if(rows[slots[i]]!==moving[i])rows[slots[i]]=moving[i];
  return true;
}

// Wait *before* looking up the next job. Several paused workers must never
// hold the same pending item. Claim synchronously before the first await.
export async function drainPending({items,paused,stopped,run,wait=()=>new Promise(done=>setTimeout(done,150))}) {
  while(!stopped()) {
    if(paused()){await wait();continue;}
    const item=items().find(row=>row.status==='pending');
    if(!item)break;
    item.status='running';
    await run(item);
  }
}
