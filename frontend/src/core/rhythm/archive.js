import { digest, uid } from './score.js';
import { creditSong, REWARD_KEY, readWallet, buyTheme } from './rewards.js';
import { recordEvaluation } from './evaluation.js';
import { validateReplay } from './session.js';

const STORES=['songs','drafts','replays','records','profile','assets','packs','metadata'];
const levelKinds=['light','standard','deluxe'];
const six=chart=>chart?.lanes===6;
const validChart=chart=>six(chart)&&(!chart.variants||Array.isArray(chart.variants)&&
  chart.variants.every(v=>v&&(!Object.hasOwn(v,'lanes')||six(v))));
const sixSheet=row=>validChart(row?.chart)&&(!row.history||Array.isArray(row.history)&&row.history.every(v=>validChart(v?.chart)));
export const supportedEntry=row=>!!row&&(!levelKinds.includes(row.kind)||
  (row.chart?validChart(row.chart)&&(!Object.hasOwn(row,'lanes')||six(row)):six(row)));

// v1 always stored a numeric 6 for six-key charts and replay options.
// Legacy four-key rows either say 4 or omit the lane count entirely. Never
// infer it from the largest lane actually played (a six-key solo can use one).
// IDB's upgrade transaction commits every affected store together or none.
function upgradeLibrary(tx){
  const profile=tx.objectStore('profile');
  const scan=(store,visit,range,done)=>{
    tx.objectStore(store).openCursor(range).onsuccess=e=>{
      const cursor=e.target.result;
      if(!cursor){done?.();return;}
      visit(cursor,cursor.value);
      cursor.continue();
    };
  };
  const revise=(key,fn)=>{
    profile.get(key).onsuccess=e=>{
      const value=e.target.result;
      if(value==null)return;
      const next=fn(value);
      if(next!==undefined)profile.put(next,key);
    };
  };
  scan('records',(c,row)=>{if(!six(row))c.delete();});
  scan('replays',(c,row)=>{if(!six(row?.options))c.delete();});
  // No broad eviction: a song, image, sound or MIDI blob can have another
  // owner even when the last score that referred to it was removed.
  scan('assets',(c,row)=>{if(!validChart(row?.chart))c.delete();},IDBKeyRange.bound('chart:','chart;',false,true));
  scan('packs',(c,row)=>{if(!validChart(row?.chart))c.delete();});
  const removed=new Set();
  scan('drafts',(c,row)=>{
    const old=Array.isArray(row?.history)?row.history:[];
    const history=old.filter(v=>validChart(v?.chart));
    if(validChart(row?.chart)){
      if(history.length!==old.length)c.update({...row,history});
    }else if(history.length){
      // History is newest first. Keep the untouched six-key revision and
      // its own media, never remap or regenerate the discarded sheet.
      const [latest,...others]=history;
      c.update({...row,chart:latest.chart,at:latest.at,assets:latest.assets||[],history:others});
    }else{
      removed.add(c.key);c.delete();
    }
  },undefined,()=>{
    revise('preferences',prefs=>{
      let changed=false;
      if(removed.has(prefs.lastDraft)){delete prefs.lastDraft;changed=true;}
      if(Array.isArray(prefs.keys)&&prefs.keys.length===4){delete prefs.keys;changed=true;}
      if(prefs.preferences?.lanes===4){delete prefs.preferences.lanes;changed=true;}
      if(changed)return prefs;
    });
    // Historical publication receipts store an author/title, not a chart.
    // Only discard a receipt known to belong to a removed draft.
    const obsolete=row=>levelKinds.includes(row?.kind)&&(removed.has(row.id)||row.lanes===4);
    revise('submissions',rows=>{
      if(!Array.isArray(rows))return;
      const keep=rows.filter(row=>!obsolete(row));
      if(keep.length!==rows.length)return keep;
    });
    scan('profile',(c,row)=>{if(obsolete(row))c.delete();},
      IDBKeyRange.bound('submissionDraft:','submissionDraft;',false,true));
  });
  const removedPins=new Set();
  function keepEntry(row){
    if(supportedEntry(row))return true;
    if(row)removedPins.add([row.id,row.version,row.hash].join(':'));
    return false;
  }
  for(const [key,field] of [['market','items'],['catalog','rows']]){
    revise(key,cache=>{
      if(!Array.isArray(cache[field]))return;
      const rows=cache[field].filter(keepEntry);
      if(rows.length!==cache[field].length)return {...cache,[field]:rows};
    });
  }
  revise('communityDownloads',rows=>{
    if(!Array.isArray(rows))return;
    const keep=rows.filter(keepEntry);
    if(keep.length===rows.length)return;
    const live=new Set(keep.map(row=>row.hash));
    for(const row of rows)if(row?.hash&&!live.has(row.hash))profile.delete('communityFile:'+row.hash);
    return keep;
  });
  // IDB serves these requests in insertion order in this transaction.
  revise('communityOptions',options=>{
    if(!Array.isArray(options.pins)||!removedPins.size)return;
    const pins=options.pins.filter(id=>!removedPins.has(id));
    if(pins.length!==options.pins.length)return {...options,pins};
  });
}

function checkWrite(store,key,row){
  if(store==='records'&&!six(row)||store==='replays'&&!six(row?.options))throw Error('badReplay');
  if((store==='packs'||store==='drafts'||store==='assets'&&String(key).startsWith('chart:'))&&!sixSheet(row))
    throw Error('invalidChart');
  if(store==='profile'){
    const entries=key==='market'?row?.items:key==='catalog'?row?.rows:key==='communityDownloads'?row:null;
    if(entries!=null&&(!Array.isArray(entries)||!entries.every(supportedEntry)))throw Error('invalidChart');
  }
}
let opening;
function db() {
  if(!opening)opening=new Promise((resolve,reject)=>{
    const req=indexedDB.open('FuFumidi-Rhythm',2);
    let blocked=false;
    req.onupgradeneeded=e=>{
      for(const key of STORES)if(!req.result.objectStoreNames.contains(key))req.result.createObjectStore(key);
      if(e.oldVersion===1)upgradeLibrary(req.transaction);
    };
    req.onsuccess=()=>{
      const value=req.result;
      if(blocked){value.close();return;}
      value.onversionchange=()=>{value.close();opening=null;};resolve(value);
    };
    req.onerror=()=>reject(Error('storage'));
    req.onblocked=()=>{blocked=true;reject(Error('storage'));};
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
export async function save(store,key,data){
  checkWrite(store,key,data);
  return run([store],'readwrite',s=>s(store).put(data,key));
}
export const remove=(store,key)=>run([store],'readwrite',s=>s(store).delete(key));
export function editProfile(key,change) {
  return run(['profile'],'readwrite',(s,out)=>{
    const t=s('profile');
    t.get(key).onsuccess=e=>{const v=change(e.target.result);t.put(v,key);out(v);};
  });
}
// Cache receipts and bytes atomically. Player songs, drafts, saved themes and
// explicitly installed level packs occupy separate stores and are never evicted.
export async function updateDownloads(items,drop=[],file=null){
  checkWrite('profile','communityDownloads',items);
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
  return records.filter(r=>six(r)&&r.category==='ranked'&&r.board===board)
    .sort((a,b)=>b.score-a.score||b.best-a.best||a.at-b.at);
}
// The leaderboard hash intentionally ignores staging. Keep this discriminator
// in the local score header only, never in the shared input replay. The hash
// already covers all playable notes, so don't serialize the note list again.
function stageRevision({chart,assets},options){
  const variants=(chart.variants||[]).map(v=>[v.id,v.device,v.level,v.events]);
  return digest(JSON.stringify([chart.version,chart.title,chart.scene,chart.events,variants,
    options.device,options.level,!!options.adaptive,!!options.rawNotes,
    (assets||[]).map(a=>[a.hash,a.role,a.mime])]));
}
const revision=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
const stageKey=(hash,id)=>'chart:'+hash+(revision(id)?':'+id:'');
const stageRange=hash=>IDBKeyRange.bound(stageKey(hash),stageKey(hash)+';',false,true);
export function readStage(hash,id){
  if(!revision(hash))throw Error('badReplay');
  // Unversioned records find the original chart:<hash> first. An imported
  // replay may also match a local chart saved after staging was versioned.
  return get('assets',revision(id)?stageKey(hash,id):stageRange(hash));
}
export async function recordGame(replay,source,snapshot=null) {
  if(!six(replay?.options))throw Error('badReplay');
  if(snapshot&&!sixSheet(snapshot))throw Error('invalidChart');
  const {summary:s,board,musicKey,title,options:o}=replay;
  if(!s?.total||s.category==='preview')return;
  const id=uid();
  const header={id,title,board,musicKey,mode:o.mode,at:Date.now(),level:o.level,rawNotes:!!o.rawNotes,adaptive:!!o.adaptive,
    lanes:o.lanes,strategy:o.strategy,device:o.device,entry:o.entry,rule:o.rule,category:s.category,score:s.score,accuracy:s.accuracy,
    best:s.best,version:replay.version,official:source?.id,ending:s.ending,
    noteMode:o.noteMode,noMiss:!!o.noMiss,veil:!!o.veil,...recordEvaluation(s)};
  if(snapshot)header.stageRevision=await stageRevision(snapshot,o);
  // Serialise first clears, saved score and its replay together. A quota
  // error must not leave an earned coin receipt without the corresponding run.
  return run(['replays','records','assets','profile'],'readwrite',(st,out)=>{
    if(snapshot){
      const assets=st('assets'),key=stageKey(replay.hash,header.stageRevision);
      assets.getKey(key).onsuccess=e=>{if(e.target.result===undefined)assets.add(snapshot,key);};
    }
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
  if(!six(value?.options))throw Error('badReplay');
  const r=validateReplay(value);
  const id='shared-'+await digest(JSON.stringify(r));
  const header={id,title:r.title,board:r.board,musicKey:r.musicKey,at:Date.now(),mode:r.mode,
    lanes:r.options.lanes,strategy:r.options.strategy,device:r.options.device,level:r.options.level,rawNotes:!!r.options.rawNotes,adaptive:!!r.options.adaptive,rule:r.options.rule,category:'external',version:r.version};
  await run(['replays','records'],'readwrite',s=>{
    s('replays').put(r,id);s('records').put(header,id);
  });
  return header;
}
export function dropReplay(id) {
  return run(['replays','records','assets'],'readwrite',s=>{
    const records=s('records'),assets=s('assets');
    records.get(id).onsuccess=e=>{
      const board=e.target.result?.board;
      const hash=typeof board==='string'?board.split('/')[0]:null;
      if(!revision(hash))return;
      // The two deletes below are already queued. Inspect only the remaining
      // small headers, not the full event streams of every long performance.
      records.getAll().onsuccess=all=>{
        const live=new Set();
        for(const row of all.target.result){
          if(typeof row.board!=='string'||!row.board.startsWith(hash+'/'))continue;
          // A legacy or imported record can use the first matching snapshot.
          // Retain this group until that last unversioned reference is gone.
          if(!revision(row.stageRevision))return;
          live.add(stageKey(hash,row.stageRevision));
        }
        assets.openKeyCursor(stageRange(hash)).onsuccess=event=>{
          const cursor=event.target.result;
          if(!cursor)return;
          if(!live.has(cursor.key))assets.delete(cursor.key);
          cursor.continue();
        };
      };
    };
    records.delete(id);s('replays').delete(id);
  });
}
function persistPack(record,assets) {
  return run(['packs','assets'],'readwrite',s=>{
    for(const [hash,data] of assets)s('assets').put(data,hash);
    s('packs').put(record,record.key);
  });
}
export async function installPack(pack,assets=new Map()){
  if(!sixSheet(pack))throw Error('invalidChart');
  for(const [key,data] of assets)checkWrite('assets',key,data);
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
    const retain=row=>{
      hold(row.midiHash);
      hold(row.chart?.musicKey?.split('.')[0]);
      for(const item of row.assets||[]){
        hold(item.hash);
        for(const part of item.parts||[])hold('part:'+part.hash);
      }
    };
    for(const store of [packs,s('drafts')]){
      store.getAll().onsuccess=e=>{
        for(const p of e.target.result){
          retain(p);
          for(const older of p.history||[])retain(older);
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
        retain(rec.target.result);
        if(!--count)sweep();
      };
    };
  });
}
