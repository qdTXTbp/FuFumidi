import test from 'node:test';
import assert from 'node:assert/strict';
import {hasPointerDrag,pointerDrag} from '../src/core/direct-manipulation.js';
import {dialAngle,rotaryGesture,turnDelta,recordWheel} from '../src/core/rhythm/record-wheel.js';
import {reorderVisible,selectionFor,sameOrder} from '../src/core/list-reorder.js';

function fixture(){
  const view=new EventTarget(), doc=new EventTarget(), root=new EventTarget();
  doc.defaultView=view;root.ownerDocument=doc;
  let owner=null;
  root.setPointerCapture=id=>{owner=id;};
  root.hasPointerCapture=id=>id===owner;
  root.releasePointerCapture=()=>{owner=null;};
  root.getBoundingClientRect=()=>({width:100,height:100,left:0,top:0});
  root.closest=()=>root;
  const ev=(x=10,y=20,extra={})=>({pointerId:1,isPrimary:true,button:0,buttons:1,clientX:x,clientY:y,pointerType:'mouse',...extra});
  const fire=(type,x,y,extra={},target=view)=>{
    const event=Object.assign(new Event(type,{cancelable:true}),ev(x,y,extra));
    target.dispatchEvent(event);return event;
  };
  return {view,doc,root,fire,down:(drag,x,y,extra)=>drag.down({...ev(x,y,extra),currentTarget:root,target:root})};
}

test('filtered moves preserve the exact slots of hidden or offline items, including at the end',()=>{
  const all=['1','!','3','4','?','6'],shown=['1','3','4','6'];
  assert.deepEqual(reorderVisible(all,shown,['6','3'],'1'),['3','!','6','1','?','4']);
  assert.deepEqual(reorderVisible(all,shown,['1'],null),['3','!','4','6','?','1']);
  assert.deepEqual(reorderVisible(all,shown,['1'],'4',false),['3','!','4','1','?','6']);
  assert.deepEqual(all,['1','!','3','4','?','6']);
  assert.ok(!sameOrder(all,shown));
});
test('reject stale, repeated, sorted, missing and self drop IDs',()=>{
  const all=['a','b','c','d'];
  for (const [visible,moving,target] of [[['d','b'],['d'],'b'],[['a','b'],['z'],'a'],[['a','a','b'],['a'],'b'],
    [all,['a'],'z'],[all,['a','b'],'b'],[all,['a','a'],'b'],[all,[],'b']]){
    assert.equal(reorderVisible(all,visible,moving,target),all);
  }
  const mixed=['a','b','a'];
  assert.equal(reorderVisible(mixed,['a','b'],['b'],'a'),mixed);
});
test('10k items, disjoint selections and reversible visible slot moves',()=>{
  const ids=Array.from({length:10000},(_,i)=>String(i));
  const subset=ids.filter((_,i)=>i%7===0),moved=subset.slice(-100);
  const after=reorderVisible(ids,subset,moved,'0');
  assert.equal(after[0],moved[0]);assert.equal(new Set(after).size,ids.length);
  for(let i=0;i<ids.length;i++)if(i%7)assert.equal(after[i],ids[i]);
  assert.deepEqual(reorderVisible(after,after.filter((_,i)=>i%7===0),moved,null),ids);
  assert.deepEqual(selectionFor(subset,['0'],'35','21',{range:true,additive:true}),['0','21','28','35']);
  assert.deepEqual(selectionFor(subset,['0','21'],'35','0',{additive:true}),['21']);
});
test('one captured pointer, a slop threshold, no synthetic click after commit',()=>{
  const f=fixture(),out=[];
  const d=pointerDrag({threshold:4,start:()=>2,move:(e,s)=>out.push(s.dx),commit:(e,s)=>out.push(s.payload+s.dx),tap:()=>out.push('tap')});
  assert.ok(f.down(d));assert.ok(f.root.hasPointerCapture(1));
  assert.equal(f.down(d,20,20,{pointerId:2}),false);
  f.fire('pointerup',40,20,{pointerId:2});assert.ok(d.active);
  f.fire('pointermove',13,20);f.fire('pointerup',14,20);assert.deepEqual(out,['tap']);
  f.down(d);f.fire('pointermove',17,20);f.fire('pointerup',22,20);f.fire('pointerup',25,20);
  assert.deepEqual(out,['tap',7,12,14]);assert.ok(!d.active&&!f.root.hasPointerCapture(1));
  assert.equal(f.fire('click',22,20,{detail:0}).defaultPrevented,false);
  assert.equal(f.fire('click',22,20,{detail:1}).defaultPrevented,true);
  assert.equal(f.fire('click',22,20,{detail:1}).defaultPrevented,false);
});
test('escape, blur, undo, no button, capture loss, pointercancel and teardown never commit',()=>{
  const f=fixture(),out=[];
  const d=pointerDrag({cancel:reason=>out.push(reason),commit:()=>out.push('commit')});
  for(const fn of [()=>f.fire('keydown',0,0,{key:'Escape'}),()=>f.fire('blur'),()=>f.fire('keydown',0,0,{key:'z',ctrlKey:true}),
    ()=>f.fire('pointermove',30,10,{buttons:0}),()=>f.fire('lostpointercapture',0,0,{},f.root),()=>f.fire('pointercancel'),()=>d.cancel('route')]){
    f.down(d);f.fire('pointermove',30,10);fn();f.fire('pointerup',35,10);assert.equal(d.active,false);
  }
  assert.deepEqual(out,['escape','blur','history','buttons','lostpointercapture','pointercancel','route']);
});
test('an earlier workspace history shortcut yields to the active pointer only in its own window',()=>{
  const f=fixture(),other=fixture(),out=[];
  f.view.addEventListener('keydown',()=>{if(!hasPointerDrag(f.view))out.push('undo');},{capture:true});
  const drag=pointerDrag({cancel:reason=>out.push(reason)});
  f.down(drag);f.fire('pointermove',45,20);
  assert.equal(hasPointerDrag(other.view),false);
  f.fire('keydown',0,0,{key:'z',ctrlKey:true});
  assert.deepEqual(out,['history']);
  assert.equal(hasPointerDrag(f.view),false);
  f.fire('pointerup',45,20);f.fire('keydown',0,0,{key:'z',ctrlKey:true});
  assert.deepEqual(out,['history','undo']);
});
test('composition and AltGr keep their keys, and native text undo can still run when a drag ends',()=>{
  const f=fixture(),out=[];
  const drag=pointerDrag({cancel:reason=>out.push(reason)});
  f.down(drag);
  assert.equal(f.fire('keydown',0,0,{key:'Escape',isComposing:true}).defaultPrevented,false);
  assert.equal(f.fire('keydown',0,0,{key:'z',altKey:true,ctrlKey:true}).defaultPrevented,false);
  assert.equal(drag.active,true);
  f.view.isContentEditable=true;
  assert.equal(f.fire('keydown',0,0,{key:'z',metaKey:true}).defaultPrevented,false);
  assert.deepEqual(out,['history']);
  assert.equal(drag.active,false);
  f.down(drag);
  f.view.isContentEditable=false;
  f.view.closest=query=>query.includes('textarea')?{}:null;
  assert.equal(f.fire('keydown',0,0,{key:'y',ctrlKey:true}).defaultPrevented,false);
  assert.deepEqual(out,['history','history']);
});
test('continuous turns work across midnight, reverse instantly at the end and restore on escape',()=>{
  assert.equal(dialAngle(0,-1),0);assert.equal(dialAngle(1,0),.25);
  assert.ok(Math.abs(turnDelta(.99,.01)-.02)<1e-8);
  assert.ok(Math.abs(turnDelta(.01,.99)+.02)<1e-8);
  let last=0,n=0;const f=fixture();
  const d=rotaryGesture({mode:'seek',enabled:()=>true,position:()=>.5,
    preview:v=>last=v,commit:v=>{last=v;n++;},cancel:v=>last=v});
  const pos=a=>[50+45*Math.sin(2*Math.PI*a),50-45*Math.cos(2*Math.PI*a)];
  f.down(d,...pos(.95));for(let j=1;j<=30;j++)f.fire('pointermove',...pos(.95+j*.05));
  assert.equal(last,1);f.fire('pointerup',...pos(2.35));assert.ok(Math.abs(last-.9)<1e-8);assert.equal(n,1);
  f.down(d,...pos(.5));f.fire('pointermove',...pos(.32));d.cancel();assert.equal(last,.5);assert.equal(n,1);
});
test('rail consumes vertical wheel only and ignores cancellations and keyboard-generated click',()=>{
  const f=fixture(),picked=[];
  const d=recordWheel({count:()=>4,enabled:()=>true,spacing:()=>60,preview:()=>{},choose:n=>picked.push(n)});
  f.down(d,20,180);f.fire('pointermove',20,55);d.cancel();f.fire('pointerup',20,55);
  f.down(d,20,180);f.fire('pointermove',20,54);f.fire('pointerup',20,54);
  const w={target:f.root,deltaX:0,deltaY:18,preventDefault(){},timeStamp:200};
  d.wheel({...w,ctrlKey:true});d.wheel({...w,deltaX:120});d.wheel(w);d.wheel(w);
  assert.deepEqual(picked,[2,1]);
});

test('cancel during a long hold blocks only that release and leaves a fresh tap alone',async()=>{
  const f=fixture();
  const d=pointerDrag({capture:false});
  f.down(d);f.fire('pointermove',44,20);
  f.fire('keydown',0,0,{key:'Escape'});
  await new Promise(resolve=>setTimeout(resolve,730));
  f.fire('pointerup',44,20);
  assert.equal(f.fire('click',44,20,{detail:1}).defaultPrevented,true);
  f.down(d);f.fire('pointerup',10,20);
  assert.equal(f.fire('click',10,20,{detail:1}).defaultPrevented,false);
});
