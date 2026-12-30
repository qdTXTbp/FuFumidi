'use strict';
// node scripts/qa783/rhythm-archive.cjs
// Real Chromium transactions, an anonymous memory partition, no app preload,
// no user profile and no IPC. Run the module twice to check reopening v2.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const assert=require('node:assert/strict');
if(!process.versions.electron){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'fu-six-index-'));
  const env={...process.env,FU_TEST_INDEX:temp};
  delete env.ELECTRON_RUN_AS_NODE;
  try{
    const run=require('node:child_process').spawnSync(require('electron'),
      [__filename,'--user-data-dir='+temp,'--disable-gpu','--mute-audio'],
      {env,windowsHide:true,timeout:30000,stdio:'inherit'});
    if(run.error)throw run.error;
    assert.equal(run.status,0);
  }finally{
    assert.equal(path.dirname(temp),path.resolve(os.tmpdir()));
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:250});
  }
}else{
  require('../../main/stdio').guardOutputPipes();
  const {app,BrowserWindow}=require('electron');
  const dir=process.env.FU_TEST_INDEX;
  assert.ok(dir&&path.basename(dir).startsWith('fu-six-index-')&&process.argv.includes('--user-data-dir='+dir));
  app.setPath('userData',dir);
  app.disableHardwareAcceleration();
  app.whenReady().then(async()=>{
    const front=path.resolve(__dirname,'../../frontend');
    const bundle=require(path.join(front,'node_modules/esbuild')).buildSync({
      entryPoints:[path.join(front,'src/core/rhythm/archive.js')],bundle:true,write:false,
      format:'iife',globalName:'library',logLevel:'silent'
    }).outputFiles[0].text;
    const html=path.join(dir,'idb.html');
    fs.writeFileSync(html,'<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">',{flag:'wx'});
    const win=new BrowserWindow({show:false,webPreferences:{partition:'archive-test',sandbox:true,nodeIntegration:false}});
    await win.loadFile(html);
    const evalCheck=fn=>win.webContents.executeJavaScript('(()=>{'+bundle+'\nreturn ('+fn.toString()+')()})()');
    console.log(await evalCheck(migrate));
    console.log(await evalCheck(reopen));
    win.destroy();app.exit(0);
  }).catch(e=>{console.error(e);app.exit(1);});
}

async function migrate(){
  const same=(a,b,msg)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error(msg+' '+JSON.stringify(a));};
  const fail=async(job,msg)=>{
    try{await job;}catch(e){if(e.message===msg)return;throw e;}throw Error('unexpected success '+msg);
  };
  const request=req=>new Promise((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
  const name='FuFumidi-Rhythm';
  const open=indexedDB.open(name,1);
  const old={lanes:4,targets:[{lane:2}]},implicit={targets:[{lane:0}]};
  const ok={lanes:6,strategy:'smart',algorithm:2,targets:[{lane:1}]};
  const latest={chart:ok,at:120,assets:[{hash:'held'}]};
  const prior={chart:old,at:80,assets:[]};
  const songs=new Uint8Array([19,7,1]),wallet={credited:['one'],redeemed:['mist']};
  const four={id:'gone',version:1,kind:'standard',lanes:4,hash:'bad'};
  const six={id:'stay',version:2,kind:'light',lanes:6,hash:'ok'};
  const theme={id:'saved',version:1,kind:'theme',hash:'shared'};
  const logical=[four,six,{...four,hash:'shared'},theme,{id:'v1',kind:'light'}];
  open.onupgradeneeded=()=>{
    const t=s=>open.result.createObjectStore(s);
    const records=t('records'),replays=t('replays'),drafts=t('drafts'),packs=t('packs'),assets=t('assets');
    t('songs').put(songs,'song');
    t('metadata').put({title:'Fixture',libraryIds:['a','b']},'song');
    for(const [id,chart] of [['four',old],['legacy',implicit],['six',ok]]){
      records.put({id,lanes:chart.lanes},id);
      replays.put({id,hash:id,options:chart,events:[{lane:0}]},id);
      drafts.put({id,chart,history:[prior]},id);
      packs.put({id,chart,midiHash:'held'},id);
      assets.put({chart},'chart:'+id);
    }
    drafts.put({id:'mixed',chart:ok,history:[prior,latest]},'mixed');
    drafts.put({id:'salvage',chart:old,history:[prior,latest,prior]},'salvage');
    drafts.put({id:'gone',chart:old},'gone');
    assets.put(songs,'held');
    const p=t('profile');
    p.put(wallet,'recitalWallet');p.put({theme:'local'},'look:global');
    p.put({preferences:{lanes:4,mode:'fall'},keys:[1,2,3,4],sixKeys:[6,5,4,3,2,1],lastDraft:'gone'},'preferences');
    p.put([four,six,theme],'submissions');p.put(four,'submissionDraft:gone-light');p.put(six,'submissionDraft:stay-light');
    p.put({items:logical},'market');p.put({rows:logical},'catalog');
    p.put(logical,'communityDownloads');p.put(songs,'communityFile:bad');p.put(songs,'communityFile:shared');
    p.put({pins:['gone:1:bad','stay:2:ok','saved:1:shared'],quota:256},'communityOptions');
  };
  (await request(open)).close();
  // Force a failure after the upgrade has started, then confirm the old
  // stores still contain every row. A subsequent retry must be sufficient.
  const realOpen=indexedDB.open.bind(indexedDB);
  indexedDB.open=(...args)=>{
    const req=realOpen(...args);
    req.addEventListener('upgradeneeded',()=>{
      const tx=req.transaction;
      const scan=tx.objectStore('records').openCursor();
      scan.onsuccess=()=>{if(scan.result)scan.result.continue();else tx.abort();};
    });
    return req;
  };
  try{await fail(library.list('records'),'storage');}finally{indexedDB.open=realOpen;}
  const before=await request(indexedDB.open(name,1));
  const count=await request(before.transaction('records').objectStore('records').count());
  same(count,3,'v1 rollback');before.close();
  for(const store of ['records','replays','packs'])same((await library.list(store)).map(r=>r.id),['six'],store);
  same((await library.list('drafts')).map(r=>r.id),['mixed','salvage','six'],'draft IDs');
  const get=library.get;
  same((await get('drafts','mixed')).history,[latest],'filtered history');
  same((await get('drafts','six')).history,[],'old revision removed');
  const saved=await get('drafts','salvage');
  same(saved.chart,ok,'untouched six-key version');same(saved.assets,latest.assets,'version media');
  same(await get('assets','chart:six'),{chart:ok},'snapshot');
  same(await get('assets','chart:four'),undefined,'obsolete snapshot');
  same(await get('assets','chart:legacy'),undefined,'implicit snapshot');
  same(await get('assets','held'),songs,'shared media');
  same(await get('songs','song'),songs,'MIDI');
  same((await get('metadata','song')).libraryIds,['a','b'],'MIDI references');
  const read=key=>get('profile',key);
  same(await read('recitalWallet'),wallet,'rewards');
  same(await read('look:global'),{theme:'local'},'appearance');
  same(await read('preferences'),{preferences:{mode:'fall'},sixKeys:[6,5,4,3,2,1]},'preferences');
  same((await read('market')).items,[six,theme],'market');same((await read('catalog')).rows,[six,theme],'catalog');
  same(await read('communityDownloads'),[six,theme],'receipts');
  same(await read('communityOptions'),{pins:['stay:2:ok','saved:1:shared'],quota:256},'pins');
  same(await read('communityFile:shared'),songs,'shared cache');
  same(await read('communityFile:bad'),undefined,'obsolete cache');
  same(await read('submissions'),[six,theme],'submissions');
  same(await read('submissionDraft:gone-light'),undefined,'removed draft receipt');
  same(await read('submissionDraft:stay-light'),six,'kept draft receipt');
  for(const chart of [old,implicit]){
    const bad={id:'bad',chart};
    await fail(library.save('drafts','bad',bad),'invalidChart');
    await fail(library.save('drafts','bad',{chart:ok,history:[bad]}),'invalidChart');
    await fail(library.save('assets','chart:bad',bad),'invalidChart');
    await fail(library.save('records','bad',chart),'badReplay');
    await fail(library.recordGame({options:chart}),'badReplay');
    await fail(library.importReplay({options:chart}),'badReplay');
    await fail(library.installPack(bad,new Map([['held',new Uint8Array([0])]])),'invalidChart');
  }
  await fail(library.updateDownloads([four],['shared']),'invalidChart');
  same(await read('communityFile:shared'),songs,'invalid download leaves previous entry');
  await library.save('drafts','new',{id:'new',chart:ok});
  return 'PASS · v1 rollback, atomic v2 migration, mixed histories, six-key data, non-chart data, rejected stale writes';
}
async function reopen(){
  const rows=await library.list('drafts');
  if(rows.length!==4||!rows.every(r=>r.chart.lanes===6))throw Error('v2 reopen');
  const items=await indexedDB.databases();
  if(items.length!==1||items[0].name!=='FuFumidi-Rhythm'||items[0].version!==2)throw Error('profile boundary');
  return 'PASS · reopened v2, four genuine six-key revisions, one isolated database';
}
