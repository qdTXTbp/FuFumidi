import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {computed,nextTick,reactive,ref,watch} from 'vue';
import {pointerDrag} from '../src/core/direct-manipulation.js';
import {sliderAxis} from '../src/core/parameter.js';
import {reorderVisible,sameOrder,selectionFor} from '../src/core/list-reorder.js';

const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8');
function handlers(name,from,to,context,expose){
  const file=read('components/'+name+'.vue'),start=file.indexOf(from),end=file.indexOf(to,start);
  assert.ok(start>=0&&end>start);
  return runInNewContext(file.slice(start,end)+'\n({'+expose+'})',{
    ref,computed,watch,pointerDrag,sliderAxis,onBeforeUnmount(){},...context,
  });
}
function surface(){
  const view=new EventTarget(),doc=new EventTarget(),root=new EventTarget();
  doc.defaultView=view;root.ownerDocument=doc;
  let pointer;
  root.focus=()=>{doc.activeElement=root;};
  root.getBoundingClientRect=()=>({left:0,width:113,top:0,height:4});
  root.setPointerCapture=id=>{pointer=id;};
  root.hasPointerCapture=id=>pointer===id;
  root.releasePointerCapture=()=>{pointer=undefined;};
  const at=(x,options)=>({clientX:x,clientY:2,pointerId:5,isPrimary:true,button:0,buttons:1,pointerType:'mouse',...options});
  const down=(x,options)=>({...at(x,options),currentTarget:root,target:root,preventDefault(){}});
  const fire=(type,x,options)=>view.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),at(x,options)));
  return {view,root,down,fire};
}
function progress(){
  const el=surface(),state=reactive({currentSong:{id:'one'},totalSec:120,progress:.3,practice:null,isAudio:false});
  const seeks=[];
  const api=handlers('PlayerBar','const canSeek =','function stepTempo(',{
    state,currentSong:computed(()=>state.currentSong),isAudio:computed(()=>state.isAudio),
    getComputedStyle:()=>({direction:'ltr'}),
    seekRatio(value){seeks.push([state.currentSong.id,value]);state.progress=value;},
  },'onProgressDragStart,onProgressInput,displayProgress,progressDrag,onProgressHover,hoverRatio');
  return {...api,...el,state,seeks,press:(ratio,opts)=>api.onProgressDragStart(el.down(6.5+ratio*100,opts))};
}

test('progress ignores secondary presses, preserves thumb grab, and restores live seeks on Escape/blur',()=>{
  const p=progress();
  p.press(.8,{button:2});p.press(.7,{isPrimary:false});
  assert.equal(p.progressDrag.active,false);assert.equal(p.displayProgress.value,.3);
  p.press(.32);assert.equal(p.state.progress,.3);
  p.fire('pointermove',78.5);
  assert.ok(Math.abs(p.state.progress-.7)<1e-8);
  p.fire('keydown',0,{key:'Escape'});
  p.fire('pointermove',99);p.fire('pointerup',99);
  assert.equal(p.state.progress,.3);
  p.press(.56);p.fire('blur',0);
  assert.equal(p.displayProgress.value,.3);assert.equal(p.progressDrag.active,false);
  p.press(.8);p.fire('pointerup',120);
  assert.equal(p.state.progress,1);
  p.onProgressInput({target:{value:'0.15'}});assert.equal(p.state.progress,.15);
});

test('the large-score preview shares one layout read per gesture and releases its bounds',()=>{
  const p=progress();
  p.state.currentSong.song={tracks:[{notes:{length:500000}}]};
  let reads=0;
  p.root.getBoundingClientRect=()=>({left:0,width:++reads===1?113:226});
  p.press(.3);
  for (const x of [50,65,80,88]) {
    p.fire('pointermove',x);
    p.onProgressHover(p.down(x));
    assert.equal(p.hoverRatio.value,x/113);
  }
  assert.equal(reads,1);
  assert.equal(p.seeks.length,0);
  p.fire('pointerup',88);
  assert.equal(p.seeks.length,1);
  p.onProgressHover(p.down(113));
  assert.equal(reads,2);
  assert.equal(p.hoverRatio.value,.5);
});

test('switching from MIDI to audio discards the old gesture without seeking into the next source',()=>{
  const p=progress();
  p.press(.7);
  p.state.currentSong={id:'audio'};p.state.isAudio=true;p.state.progress=.14;
  p.fire('pointermove',92);p.fire('pointerup',92);
  assert.deepEqual(p.seeks,[['one',.7]]);
  assert.equal(p.displayProgress.value,.14);
  p.press(.75);p.fire('pointercancel',80);
  assert.equal(p.state.progress,.14);
  p.state.totalSec=0;p.press(.6);assert.equal(p.progressDrag.active,false);
});

test('crossing an active practice loop previews the seek without clearing the loop on cancellation',()=>{
  const p=progress();
  p.state.practice={start:10,end:30};
  p.press(.5);p.fire('pointermove',86.5);
  assert.equal(p.displayProgress.value,.8);assert.equal(p.seeks.length,0);
  p.fire('pointercancel',86.5);assert.equal(p.state.progress,.3);assert.equal(p.seeks.length,0);
  p.press(.7);p.fire('pointerup',96.5);
  assert.deepEqual(p.seeks,[['one',.9]]);
});

test('large MIDI previews the thumb locally and seeks only the final page, including taps',()=>{
  const p=progress();
  p.state.currentSong.song={tracks:Array.from({length:64},()=>({notes:{length:7813}}))};
  p.press(.4);
  p.fire('pointermove',56.5);
  p.fire('pointermove',96.5);
  assert.equal(p.displayProgress.value,.9);
  assert.deepEqual(p.seeks,[]);
  p.fire('pointerup',96.5);
  assert.deepEqual(p.seeks,[['one',.9]]);
  p.press(.2);p.fire('pointercancel',26.5);
  assert.equal(p.displayProgress.value,.9);
  assert.equal(p.seeks.length,1);
  p.press(.5);p.fire('pointerup',56.5);
  assert.deepEqual(p.seeks,[['one',.9],['one',.5]]);
});

test('keyboard and pointer sidebar limits agree and temporary narrowing never saves a smaller preference',()=>{
  const el=surface(),saved=[],classes=new Set();
  const app=reactive({sidebarWidth:480,setSidebarWidth(n){this.sidebarWidth=n;saved.push(n);}});
  const ctx={app,listening:{},SIDEBAR_DEFAULT_W:240,SIDEBAR_MIN_W:200,SIDEBAR_MAX_W:520,
    window:el.view,document:{body:{classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)}}}};
  el.view.innerWidth=780;
  const v=handlers('SideBar','const widthLimit=','const libSort =',ctx,'fitSidebar,onResizerKey,resize');
  const key=k=>v.onResizerKey({key:k,preventDefault(){},stopPropagation(){}});
  v.fitSidebar();key('ArrowRight');assert.equal(app.sidebarWidth,420);assert.deepEqual(saved,[]);
  el.view.innerWidth=1200;v.fitSidebar();assert.equal(app.sidebarWidth,480);
  key('End');key('Home');assert.deepEqual(saved,[520,240]);
  v.resize.down(el.down(0));el.fire('pointermove',50);assert.equal(app.sidebarWidth,290);
  key('ArrowLeft');el.fire('keydown',0,{key:'Escape'});
  assert.equal(app.sidebarWidth,240);assert.equal(classes.size,0);assert.deepEqual(saved,[520,240]);
  v.resize.down(el.down(0));el.fire('pointerup',-100);
  assert.equal(app.sidebarWidth,200);assert.deepEqual(saved,[520,240,200]);
});

test('batch move bounds apply to the entire selection, including non-contiguous groups',()=>{
  const bmSel=ref(new Set(['a','c'])),bmSongs=ref(['a','b','c','d'].map(id=>({id})));
  const v=handlers('SideBar','function bmIsSel(','function bmToggle(',{bmSel,bmSongs},'bmAtEdge');
  assert.equal(v.bmAtEdge('c',-1),true);
  assert.equal(v.bmAtEdge('c',1),false);
  assert.equal(v.bmAtEdge('b',-1),false);
  bmSel.value.add('d');assert.equal(v.bmAtEdge('a',1),true);
});

test('playlist ordering restores focus, respects the audio boundary and hands disabled buttons back to the row',async()=>{
  const body=src=>src.slice(src.indexOf('export function ')).replace('export function ','function ');
  const use=runInNewContext(body(read('core/playlist-edits.js'))+'\n'+body(read('components/useMidiReorder.js'))+'\nuseMidiReorder',{
    ref,computed,nextTick,watch(){},onBeforeUnmount(){},pointerDrag,makeLongPress:()=>({}),
    t:x=>x,reorderVisible,sameOrder,selectionFor,
  });
  const songs=['a','b','c'].map(id=>({id})),app={midiSongs:songs,toast(){}};
  const list={id:'first',songIds:['a','b','c']},second={id:'second',songIds:[]};
  const playlist={playlists:[list,second],activePlaylistId:'first',persist(){}};
  const listening={audioMode:false};
  const api=use({app,playlist,listening,bmSongs:ref(songs),bmSel:ref(new Set(['a','b'])),batchManagerPl:ref(list),
    batchManagerOpen:ref(true),libSort:ref('default')});
  let focus;
  const target=name=>({isConnected:true,focus(){focus=name;},scrollIntoView(){},ownerDocument:{body:null,activeElement:null}});
  const row=target('row');
  api.key({target:row,altKey:true,key:'ArrowUp',preventDefault(){},stopPropagation(){}},'pl','second');
  await nextTick();assert.equal(focus,'row');assert.equal(playlist.playlists[0].id,'second');
  listening.audioMode=true;api.nudge('pl','first',-1);assert.equal(playlist.playlists[0].id,'second');
  listening.audioMode=false;
  const button={...target('down'),closest:()=>({querySelector:()=>target('checkbox')})};
  api.nudge('bm','b',1,button);button.disabled=true;await nextTick();
  assert.equal(focus,'checkbox');assert.deepEqual(list.songIds,['c','a','b']);
});
