'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const {registerSelection,DIR}=require('../main/storage-selection');
const {CATEGORY_META,reportStorage}=require('../main/storage');
const {createDbService}=require('../main/db');

function fixture(t) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fu-selected-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const base=path.join(tmp,'data');
  const areas=Object.entries(DIR).map(([id,name])=>({id,dir:path.join(base,name)}));
  for(const {dir} of areas)fs.mkdirSync(dir,{recursive:true});
  const get=id=>areas.find(a=>a.id===id).dir;
  const add=(id,name,old=false)=>{
    const file=path.join(get(id),name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,Buffer.alloc(36,1));
    if(old){const when=new Date(Date.now()-3*86400000);fs.utimesSync(file,when,when);}
    return file;
  };
  const state={approve:false,asked:0,busy:false,retired:0,bin:null,web:0,fail:false,base};
  const mainFrame={},sender={isDestroyed:()=>false,mainFrame},event={sender,senderFrame:mainFrame};
  const ipcMain={handle:(k,v)=>ipcMain[k]=v};
  registerSelection({ipcMain,areas:()=>areas,root:()=>state.base,labels:CATEGORY_META,busy:()=>state.busy,
    retire:async()=>{state.retired++;},
    confirm:async(_,rows)=>{state.asked++;state.rows=rows;return state.approve;},
    trash:async staging=>{
      if(state.fail)throw Error('no bin');
      state.bin=path.join(tmp,'bin');
      fs.renameSync(staging,state.bin);
    },
    clearWeb:async()=>{state.web++;return 15;}
  });
  const review=(ids,ev=event)=>ipcMain['storage:review'](ev,ids?{quick:false,ids}:{quick:true});
  const apply=(plan,opts={},ev=event)=>ipcMain['storage:applySelection'](ev,{quick:false,token:plan.token,confirmed:true,...opts});
  return {add,review,apply,state,get,areas,base,event,tmp};
}

test('quick cleanup removes only old reproducible artifacts and web disk cache',async t=>{
  const {review,apply,add,state}=fixture(t);
  const keep=[
    add('models','a.pt'),add('midi','one.mid'),add('cache','mystery.bin'),add('cache','chromium/CodeCache/live'),
    add('hfModels','hub/model.bin',true),add('temp','fufumidi-update/file.zip',true),
    add('autosave','v1/project.json',true),add('logs','main.log',true),
    add('temp','fufumidi-score-png/score-001.png'),add('temp','picture.jpg',true),
  ];
  const out=[add('cache','pip/wheels/entry',true),add('temp','fufumidi-score-png/score-032.png',true)];
  for(let i=1;i<=6;i++)add('logs','main.log.'+i,true);
  const plan=await review();
  assert.equal(plan.files,3);
  assert.equal(plan.confirm,false);
  const result=await apply(plan,{quick:true,confirmed:false});
  assert.equal(result.freedBytes,123);
  assert.equal(result.trashedBytes,0);
  assert.equal(state.asked,0);assert.equal(state.web,1);
  for(const file of keep)assert.ok(fs.existsSync(file),file);
  for(const file of out)assert.ok(!fs.existsSync(file),file);
});
test('every category has an explicit action, assets, drafts and MIDI require both approvals',async t=>{
  const {review,apply,add,state,areas}=fixture(t);
  for(const id of Object.keys(DIR))add(id,id==='midi'?'local.mid':id==='logs'?'main.log.5':'dir/file-1.bin');
  const report=await reportStorage(areas);
  assert.equal(report.totalBytes,areas.length*36);
  const ids=Object.keys(DIR);
  const plan=await review(ids);
  assert.equal(plan.files,ids.length);assert.equal(plan.confirm,true);
  assert.equal((await apply(plan,{confirmed:false})).code,'INVALID');
  assert.equal(state.asked,0);
  assert.equal((await apply(plan)).code,'STALE');
  const cancel=await apply(await review(ids));
  assert.equal(cancel.code,'CANCEL');
  assert.equal(state.bin,null);assert.equal(state.asked,1);
  state.approve=true;
  const done=await apply(await review(ids));
  assert.ok(done.ok,JSON.stringify(done));
  assert.equal(done.trashedBytes,36*(areas.length-1));
  assert.equal(done.freedBytes,51);
  assert.equal(done.midiPaths.length,1);
  assert.equal(state.asked,2);assert.equal(state.retired,1);
  assert.ok(fs.existsSync(path.join(state.bin,'midi','local.mid')));
  assert.ok(fs.existsSync(path.join(state.bin,'temp','autosave','dir','file-1.bin')));
});
test('selected temporary files exclude drafts, updater and possible user credentials',async t=>{
  const {review,apply,add,state}=fixture(t);
  state.approve=true;
  const keep=[add('temp','fufumidi-update/7.zip'),add('autosave','draft/voice.bin'),add('hfModels','token'),add('temp','tmp.part')];
  const file=add('temp','out.wav');
  const done=await apply(await review(['temp','hfModels']));
  assert.equal(done.trashedBytes,36);
  for(const k of keep)assert.ok(fs.existsSync(k));
  assert.ok(!fs.existsSync(file));
});
test('wrong sender and forged category cannot change scope; busy consumes a plan',async t=>{
  const {review,apply,add,state,event}=fixture(t);
  state.approve=true;
  const a=add('soundfonts','instrument.sf2'),b=add('midi','x.mid');
  for(const ids of [['../temp'],['__proto__'],['toString'],['cache','cache'],['midi',null],[]])assert.equal((await review(ids)).code,'INVALID');
  const plan=await review(['soundfonts']);
  assert.equal((await apply(plan,{}, {...event,senderFrame:{}})).code,'INVALID');
  state.busy=true;assert.equal((await apply(plan)).code,'BUSY');
  state.busy=false;assert.equal((await apply(plan)).code,'STALE');
  assert.ok(fs.existsSync(a));
  const done=await apply(await review(['soundfonts']),{ids:['midi']});
  assert.ok(done.ok);assert.ok(fs.existsSync(b));
});
test('no implicit widening after preview, changed files and trash errors roll back',async t=>{
  const {review,apply,add,state}=fixture(t);state.approve=true;
  const a=add('models','a.bin'),b=add('models','z.bin');
  const plan=await review(['models']);fs.appendFileSync(b,'new');
  assert.equal((await apply(plan)).code,'CHANGED');
  assert.ok(fs.existsSync(a));assert.equal(fs.statSync(b).size,39);
  state.fail=true;assert.equal((await apply(await review(['models']))).code,'TRASH');
  assert.ok(fs.existsSync(a));assert.ok(fs.existsSync(b));
  state.fail=false;
  const p=await review(['models']);
  const added=add('models','later.bin');
  assert.ok((await apply(p)).ok);assert.ok(fs.existsSync(added));
});
test('junctions, hard links and mismatched data root remain untouched',async t=>{
  const {review,apply,add,state,get,areas}=fixture(t);
  state.approve=true;
  const target=add('midi','stay.mid');
  fs.symlinkSync(get('midi'),path.join(get('temp'),'bound'),'junction');
  fs.linkSync(target,path.join(get('cache'),'other'));
  const other=add('temp','scratch.xyz');
  const plan=await review(['cache','temp']);
  assert.equal(plan.files,1);assert.ok((await apply(plan)).ok);
  assert.ok(fs.existsSync(target));assert.ok(!fs.existsSync(other));
  const first=areas.find(a=>a.id==='cache');first.dir=get('midi');
  assert.equal((await review(['cache'])).code,'LOCATION');
});
test('managed song index cleanup is scoped to absent MIDI paths and leaves external songs alone',async t=>{
  const {tmp,add}=fixture(t);
  const db=createDbService({app:{getPath:()=>tmp},fs,path});
  const live=add('midi','active.mid');
  const absent=path.join(tmp,'data','midi','absent.mid');
  const rows=[{id:'one',path:absent},{id:'two',path:live},{id:'outside',path:path.join(tmp,'mine.mid')},{id:'audio',path:absent,kind:'audio'}];
  for(const row of rows)await db.songPut({...row,bytes:[1]});
  assert.deepEqual(await db.removeLibraryMirrors([absent,live]),['one']);
  assert.deepEqual((await db.songsAll()).map(v=>v.id).sort(),['audio','outside','two']);
  await db.close();
});
