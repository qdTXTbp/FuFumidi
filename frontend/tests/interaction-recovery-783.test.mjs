import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,unlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {createPinia,setActivePinia} from 'pinia';
import {parse,compileScript} from 'vue/compiler-sfc';
import {createStudio} from '../src/core/studio_project.js';
import {parseProject} from '../src/core/song_project.js';

test('vocal history restores the group, live tracks, solo mask, membership, order and revision together',async()=>{
  const out=new URL('../.tmp/interaction-recovery-'+process.pid+'.mjs',import.meta.url);
  mkdirSync(new URL('./',out),{recursive:true});
  await build({entryPoints:[fileURLToPath(new URL('../src/stores/singer.ts',import.meta.url))],
    outfile:fileURLToPath(out),bundle:true,format:'esm',platform:'node',external:['pinia','vue'],logLevel:'silent'});
  const storage={getItem:()=>null,setItem(){},removeItem(){}};
  globalThis.localStorage=storage;
  globalThis.window={localStorage:storage,fuBridge:{}};
  try {
    const {useSingerStore}=await import(out.href);
    setActivePinia(createPinia());
    const s=useSingerStore();
    s.studio=createStudio('group','reference');
    const [a,b,c,d]=Array.from({length:4},()=>s.addTrack());
    const lane=id=>s.tracks.find(t=>t.id===id);
    const audio=s.addAudioTrack('test.wav','test.wav',2500);
    lane(audio).muted=false;
    lane(d).muted=true;
    const snap=()=>JSON.parse(s._snapshotNotes());
    const check=fn=>{
      const before=snap(),revision=s.restoreRev;
      const result=fn();
      const after=snap();
      assert.notDeepEqual(before,after);
      s.undo();
      assert.deepEqual(snap(),before);
      assert.equal(s.restoreRev,revision+1);
      s.redo();
      assert.deepEqual(snap(),after);
      assert.equal(s.restoreRev,revision+2);
      return result;
    };
    const g=check(()=>s.addGroup([a,a,'missing'],'Duet'));
    const group=()=>s.meta.groups.find(x=>x.id===g);
    assert.deepEqual(group().trackIds,[a]);
    check(()=>s.renameGroup(g,'Lead'));
    check(()=>s.setGroupMembers(g,[a,b,'missing']));
    assert.deepEqual(group().trackIds,[a,b]);
    check(()=>s.applyGroup(g,{gainDb:35}));
    assert.deepEqual([group().gainDb,lane(a).gainDb,lane(b).gainDb],[24,24,24]);
    check(()=>s.applyGroup(g,{muted:true}));
    assert.deepEqual([group().muted,lane(a).muted,lane(b).muted],[true,true,true]);
    check(()=>s.applyGroup(g,{muted:false}));
    check(()=>s.applyGroup(g,{solo:true}));
    assert.deepEqual([a,b,c,d,audio].map(id=>!!lane(id).muted),[false,false,true,true,false]);
    const portable=JSON.parse(JSON.stringify(s.projectSnapshot().json));
    const saved=parseProject(portable);
    assert.equal(saved.ok,true);
    assert.deepEqual(saved.project.meta.groups.find(x=>x.id===g).soloBackup,[d]);
    delete portable.meta.groups[0].soloBackup;
    assert.equal(parseProject(portable).project.meta.groups[0].soloBackup,undefined);
    check(()=>s.setGroupMembers(g,[a,b,c]));
    assert.equal(lane(c).muted,false);
    check(()=>s.setGroupMembers(g,[a,b]));
    assert.equal(lane(c).muted,true);
    check(()=>s.removeGroup(g));
    assert.deepEqual([a,b,c,d,audio].map(id=>!!lane(id).muted),[false,false,false,true,false]);
    s.undo();
    assert.deepEqual([a,b,c,d,audio].map(id=>!!lane(id).muted),[false,false,true,true,false]);
    check(()=>s.applyGroup(g,{solo:false}));
    assert.deepEqual([a,b,c,d,audio].map(id=>!!lane(id).muted),[false,false,false,true,false]);
    const rev=s.histRev;
    s.applyGroup(g,{gainDb:24});
    s.removeGroup('missing');
    s.renameGroup(g,'Lead');
    s.setGroupMembers(g,[a,b]);
    assert.equal(s.histRev,rev,'no-op must not consume history');
    check(()=>s.cycleTrackColor(a));
    check(()=>s.moveTrack(a,b));
    check(()=>s.removeTrack(b));
    assert.deepEqual(group().trackIds,[a]);
    check(()=>s.removeGroup(g));
    assert.equal(group(),undefined);
    s.undo();
    const legacy=snap();
    delete legacy.groups;
    s._restoreNotes(JSON.stringify(legacy));
    assert.deepEqual(group().trackIds,[a]);
  } finally {
    unlinkSync(out);
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});

test('SFC compile and control semantics for the four repaired surfaces',()=>{
  const views=['views/ViewEdit','views/ViewSing','views/ViewScoreConvert','components/ThemeLibrary'];
  const elements=[];
  for(const view of views){
    const filename=view+'.vue';
    const src=readFileSync(new URL('../src/'+filename,import.meta.url),'utf8');
    const {descriptor,errors}=parse(src,{filename});
    assert.deepEqual(errors,[]);
    const walk=q=>{
      if(q.tag)elements.push(q);
      for(const child of q.children||[])walk(child);
    };
    walk(descriptor.template.ast);
    compileScript(descriptor,{id:view,inlineTemplate:true});
  }
  for(const name of ['rs-ib','rs-color','rs-choose','thm-card','sc-dropzone','tk-drag','adv-move','auto-select']){
    const hits=elements.filter(q=>q.props.some(p=>p.name==='class'&&p.value.content.split(' ').includes(name)));
    assert.ok(hits.length,name);
    assert.ok(hits.every(q=>q.tag==='button'),name);
  }
  for(const name of ['ed-split','roll-resizer']){
    const hit=elements.find(q=>q.props.some(p=>p.name==='class'&&p.value.content.split(' ').includes(name)));
    assert.ok(hit,name);
    assert.ok(hit.props.some(p=>p.name==='role'&&p.value.content==='separator'));
    assert.ok(hit.props.some(p=>p.name==='tabindex'&&p.value.content==='0'));
    assert.ok(hit.props.some(p=>p.arg?.content==='keydown'));
  }
});
