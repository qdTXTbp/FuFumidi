import { digest, uid } from './score.js';
import { creditSong, REWARD_KEY, readWallet, buyTheme } from './rewards.js';
import { recordEvaluation } from './evaluation.js';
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
// Cache receipts and bytes atomically. Player songs, drafts, saved themes and
// explicitly installed level packs occupy separate stores and are never evicted.
export function updateDownloads(items,drop=[],file=null){
  return run(['profile'],'readwrite',s=>{
    const profile=s('profile');
    for(const hash of drop)profile.delete('communityFile:'+hash);
    if(file)profile.put(file.data,'communityFile:'+file.hash);
    profile.put(items,'communityDownloads');
  });
}
export async function storeSong(music,bytes,libraryId) {
  const key=music.key;
  const item={key,title:music.title,sequence:music.sequence,at:Date.now(),size:bytes.byteLength,
    count:music.notes.length,length:music.length,manualBpm:music.manualBpm};
  if(music.recording)item.recording=music.recording;
  await run(['songs','metadata'],'readwrite',s=>{
    s('songs').put(bytes,key);
    const meta=s('metadata');
    // Different library entries and playlists can point at identical MIDI.
    // Preserve the precise relation when the score is analysed again.
    meta.get(key).onsuccess=e=>{
      const old=e.target.result;
      const ids=new Set(old?.libraryIds||[]);
      if(old?.libraryId)ids.add(old.libraryId);
      if(typeof libraryId==='string'&&libraryId)ids.add(libraryId);
      if(ids.size){
        item.libraryIds=[...ids];item.libraryId=libraryId||old?.libraryId||item.libraryIds[0];
      }
      meta.put(item,key);
    };
  });
  return item;
}
export const forgetSong=key=>run(['songs','metadata'],'readwrite',s=>{
  s('songs').delete(key);s('metadata').delete(key);
});

// Resolve legacy custom looks once, before a first redemption. This cursor
// reads only look entries, never cached downloads or all profile assets at once.
export async function loadWallet(themes=[]){
  return run(['profile'],'readwrite',(s,out)=>{
    const profile=s('profile');
    profile.get(REWARD_KEY).onsuccess=e=>{
      if(e.target.result){out(readWallet(e.target.result));return;}
      const retained=themes.map(v=>v.source);
      profile.openCursor(IDBKeyRange.bound('look:','look;',false,true)).onsuccess=event=>{
        const cursor=event.target.result;
        if(cursor){retained.push(cursor.value?.theme?.source);cursor.continue();return;}
        const wallet=readWallet({retained});
        profile.put(wallet,REWARD_KEY);out(wallet);
      };
    };
  });
}
export const redeemTheme=id=>editProfile(REWARD_KEY,raw=>buyTheme(raw,id));

export function leaderboard(records,board){
  return records.filter(r=>r.category==='ranked'&&r.board===board)
    .sort((a,b)=>b.score-a.score||b.best-a.best||a.at-b.at);
}
export async function recordGame(replay,source,snapshot=null) {
  const {summary:s,board,musicKey,title,options:o}=replay;
  if(!s?.total||s.category==='preview')return;
  const id=uid();
  const header={id,title,board,musicKey,mode:o.mode,at:Date.now(),level:o.level,rawNotes:!!o.rawNotes,adaptive:!!o.adaptive,
    lanes:o.lanes||4,strategy:o.strategy,device:o.device,entry:o.entry,rule:o.rule,category:s.category,score:s.score,accuracy:s.accuracy,
    best:s.best,version:replay.version,official:source?.id,ending:s.ending,
    noteMode:o.noteMode,noMiss:!!o.noMiss,veil:!!o.veil,...recordEvaluation(s)};
  // Serialise first clears, saved score and its replay together. A quota
  // error must not leave an earned coin receipt without the corresponding run.
  return run(['replays','records','assets','profile'],'readwrite',(st,out)=>{
    if(snapshot)st('assets').put(snapshot,'chart:'+replay.hash);
    st('replays').put(replay,id);
    const profile=st('profile');
    profile.get(REWARD_KEY).onsuccess=e=>{
      const {wallet,bonus}=creditSong(e.target.result,replay);
      if(bonus)profile.put(wallet,REWARD_KEY);
      header.bonus=bonus;
      st('records').put(header,id);
      out({header,wallet,bonus});
    };
  });
}
export async function importReplay(value) {
  const r=validateReplay(value);
  const id='shared-'+await digest(JSON.stringify(r));
  const header={id,title:r.title,board:r.board,musicKey:r.musicKey,at:Date.now(),mode:r.mode,
    lanes:r.options.lanes||4,strategy:r.options.strategy,device:r.options.device,level:r.options.level,rawNotes:!!r.options.rawNotes,adaptive:!!r.options.adaptive,rule:r.options.rule,category:'external',version:r.version};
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
