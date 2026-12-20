import { digest, uid, MODES } from './score.js';
import { LIBRARY } from './repertoire.js';
import { validateReplay } from './session.js';

const STORES=['songs','drafts','replays','records','profile','assets','packs','metadata'];
let opening;
function db() {
  if(!opening)opening=new Promise((resolve,reject)=>{
    const req=indexedDB.open('FuFumidi-Rhythm',1);
    req.onupgradeneeded=()=>{for(const key of STORES)if(!req.result.objectStoreNames.contains(key))
      req.result.createObjectStore(key);};
    req.onsuccess=()=>{const value=req.result;value.onversionchange=()=>{value.close();opening=null;};resolve(value);};
    req.onerror=()=>reject(Error('storage'));
    req.onblocked=()=>reject(Error('storage'));
  }).catch(e=>{opening=null;throw e;});
  return opening;
}
async function run(stores,mode,fn) {
  const conn=await db();
  return new Promise((resolve,reject)=>{
    const tx=conn.transaction(stores,mode);
    let result;
    tx.oncomplete=()=>resolve(result);
    tx.onabort=tx.onerror=()=>reject(Error('storage'));
    try {fn(name=>tx.objectStore(name),value=>{result=value;});}
    catch(e){tx.abort();reject(e);}
  });
}
export const get=(store,key)=>run([store],'readonly',(s,out)=>{s(store).get(key).onsuccess=e=>out(e.target.result);});
export const list=store=>run([store],'readonly',(s,out)=>{s(store).getAll().onsuccess=e=>out(e.target.result);});
export const save=(store,key,data)=>run([store],'readwrite',s=>s(store).put(data,key));
export const remove=(store,key)=>run([store],'readwrite',s=>s(store).delete(key));
export function editProfile(key,change) {
  return run(['profile'],'readwrite',(s,out)=>{
    const t=s('profile');
    t.get(key).onsuccess=e=>{const v=change(e.target.result);t.put(v,key);out(v);};
  });
}
export async function storeSong(music,bytes) {
  const key=music.key;
  const item={key,title:music.title,sequence:music.sequence,at:Date.now(),size:bytes.byteLength,
    count:music.notes.length,length:music.length,manualBpm:music.manualBpm};
  await run(['songs','metadata'],'readwrite',s=>{
    s('songs').put(bytes,key);s('metadata').put(item,key);
  });
  return item;
}
export const forgetSong=key=>run(['songs','metadata'],'readwrite',s=>{
  s('songs').delete(key);s('metadata').delete(key);
});

export function voyage(profile={}) {
  const pairs=new Set(profile.pairs||[]);
  const ways=LIBRARY.map(s=>MODES.filter(m=>pairs.has(s.id+'/'+m)));
  const main=ways.filter(w=>w.length).length;
  const all=ways.reduce((n,w)=>n+w.length,0);
  const regions=[0,1,2,3].map(i=>{
    const works=ways.slice(3*i,3*i+3);
    return {count:works.filter(v=>v.length).length,opened:works.some(v=>v.length===4),
      complete:(profile.bonus||[]).includes(i)};
  });
  const endings=[];
  if(main===12)endings.push('homecoming');
  if(main===12&&profile.paths?.includes('mirror'))endings.push('moonlight');
  if(all===48)endings.push('curtain');
  return {main,all,ways,regions,endings,paths:profile.paths||[],bonus:profile.bonus||[]};
}
export function award(previous={},source,summary){
  if(!source||!summary.cleared||summary.category!=='voyage')return previous;
  const {mode,id}=source;
  const entry=LIBRARY.find(song=>song.id===id);
  if(!entry||!MODES.includes(mode))return previous;
  const pairs=new Set(previous.pairs||[]),paths=new Set(previous.paths||[]),bonus=new Set(previous.bonus||[]);
  if(source.hidden){
    if(!voyage(previous).regions[entry.area].opened)return previous;
    bonus.add(entry.area);
  }else{
    pairs.add(id+'/'+mode);
    for(const edge of summary.choices||[])if(edge.pass)paths.add(edge.route);
  }
  return {pairs:[...pairs],paths:[...paths],bonus:[...bonus]};
}
export function leaderboard(records,board){
  return records.filter(r=>r.category==='ranked'&&r.board===board)
    .sort((a,b)=>b.score-a.score||b.best-a.best||a.at-b.at);
}
export async function recordGame(replay,source,snapshot=null) {
  const {summary:s,board,musicKey,title,options:o}=replay;
  if(!s?.total||s.category==='preview')return;
  const id=uid();
  const header={id,title,board,musicKey,mode:o.mode,at:Date.now(),level:o.level,
    device:o.device,entry:o.entry,rule:o.rule,category:s.category,score:s.score,accuracy:s.accuracy,
    best:s.best,version:replay.version,official:source?.id,ending:s.ending};
  // A crash can never leave an awarded result without its corresponding replay.
  return run(['replays','records','profile','assets'],'readwrite',(st,out)=>{
    if(snapshot)st('assets').put(snapshot,'chart:'+replay.hash);
    st('replays').put(replay,id);st('records').put(header,id);
    st('profile').get('voyage').onsuccess=e=>{
      const next=award(e.target.result,source,s);
      if(source)st('profile').put(next,'voyage');
      out({header,progress:next});
    };
  });
}
export async function importReplay(value) {
  const r=validateReplay(value);
  const id='shared-'+await digest(JSON.stringify(r));
  const header={id,title:r.title,board:r.board,musicKey:r.musicKey,at:Date.now(),mode:r.mode,
    device:r.options.device,level:r.options.level,rule:r.options.rule,category:'external',version:r.version};
  await run(['replays','records'],'readwrite',s=>{
    s('replays').put(r,id);s('records').put(header,id);
  });
  return header;
}
export function dropReplay(id) {
  return run(['replays','records','assets'],'readwrite',s=>{
    const store=s('replays');
    store.get(id).onsuccess=e=>{
      const hash=e.target.result?.hash;
      if(hash)store.getAll().onsuccess=all=>{
        if(!all.target.result.some(r=>r.hash===hash))s('assets').delete('chart:'+hash);
      };
    };
    store.delete(id);s('records').delete(id);
  });
}
function persistPack(record,assets) {
  return run(['packs','assets'],'readwrite',s=>{
    for(const [hash,data] of assets)s('assets').put(data,hash);
    s('packs').put(record,record.key);
  });
}
export async function installPack(pack,assets=new Map()){
  const key=pack.id+'@'+pack.version+'-'+pack.hash;
  const record={...pack,key,at:Date.now()};
  await persistPack(record,assets);
  return record;
}
export const assetKeys=()=>run(['assets'],'readonly',(s,out)=>{s('assets').getAllKeys().onsuccess=e=>out(e.target.result);});
export function removePack(key){
  return run(['packs','drafts','assets'],'readwrite',s=>{
    const live=new Set();
    const packs=s('packs');
    packs.delete(key);
    const hold=(id)=>{if(id)live.add(id);};
    for(const store of [packs,s('drafts')]){
      store.getAll().onsuccess=e=>{
        for(const p of e.target.result){
          for(const item of p.assets||[])hold(item.hash);
          for(const older of p.history||[])for(const item of older.assets||[])hold(item.hash);
          for(const item of p.assets||[])for(const part of item.parts||[])hold('part:'+part.hash);
          hold(p.midiHash);
        }
      };
    }
    const archive=s('assets');
    archive.getAllKeys().onsuccess=e=>{
      const keys=e.target.result;
      const charts=keys.filter(key=>String(key).startsWith('chart:'));
      let count=charts.length;
      const sweep=()=>{for(const id of keys)if(!String(id).startsWith('chart:')&&!live.has(id))archive.delete(id);};
      if(!count)sweep();
      for(const key of charts)archive.get(key).onsuccess=rec=>{
        const snapshot=rec.target.result;
        for(const item of snapshot.assets||[])hold(item.hash);
        hold(snapshot.chart?.musicKey?.split('.')[0]);
        if(!--count)sweep();
      };
    };
  });
}
