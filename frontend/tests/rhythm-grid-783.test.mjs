import test from 'node:test';
import assert from 'node:assert/strict';
import {createRenderer,shallowRef} from 'vue';
import {useShelfDrag} from '../src/components/rhythm/useShelfDrag.js';
import {openControls} from '../src/core/rhythm/controls.js';

function replace(t,overrides,dispose) {
  const original=new Map();
  for(const [name,value] of Object.entries(overrides)) {
    original.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
    Object.defineProperty(globalThis,name,{value,configurable:true});
  }
  t.after(()=>{
    try{dispose();}finally{
      for(const [name,prior] of original) {
        if(prior)Object.defineProperty(globalThis,name,prior);else delete globalThis[name];
      }
    }
  });
}

function grid(t) {
  const view=new EventTarget(),doc=new EventTarget(),root=new EventTarget();
  const box=()=>({left:0,top:0,width:400,height:360,right:400,bottom:360});
  const row={id:'track',origin:'player'},source={id:'pl:src',playlist:'src',items:[row]};
  const dest={id:'pl:dst',playlist:'dst',name:'target',items:[]};
  const lists={playlists:[{id:'src',songIds:[row.id]},{id:'dst',name:dest.name,songIds:[]}],persist(){}};
  const groups=shallowRef([source,dest]);
  const node=id=>({dataset:{group:id},classList:{contains:()=>false},closest(){return this;}});
  let hit=node(dest.id),frame,rack,undo;
  doc.defaultView=view;
  doc.elementFromPoint=()=>hit;
  root.ownerDocument=doc;
  root.getBoundingClientRect=box;
  root.scrollTop=0;
  let captured;
  root.setPointerCapture=id=>{captured=id;};
  root.hasPointerCapture=id=>id===captured;
  root.releasePointerCapture=()=>{captured=null;};
  let app;
  replace(t,{document:doc,requestAnimationFrame:f=>{frame=f;return 1;},cancelAnimationFrame:()=>{frame=null;}},()=>app?.unmount());
  const r={active:true,tab:'library',app:{midiSongs:[row],toast(_message,_kind,options){undo=options.action.run;}}};
  const host=shallowRef({contains:item=>!!item,getBoundingClientRect:box});
  const renderer=createRenderer({createComment:()=>({}),insert(){},remove(){},parentNode:()=>null,nextSibling:()=>null});
  app=renderer.createApp({setup(){
    rack=useShelfDrag({host,groups,grid:shallowRef(root),shelf:shallowRef(),page:shallowRef('grid'),
      marked:shallowRef(new Set()),expanded:shallowRef(false),r,lists,selected:()=>false,select:()=>{}});
    return ()=>null;
  }});
  app.mount({});
  const disc={dataset:{song:row.id},closest:()=>node(source.id),hasAttribute:()=>false,
    querySelector:()=>({getBoundingClientRect:box})};
  const coords={pointerId:1,button:0,buttons:1,pointerType:'mouse',isPrimary:true,clientX:120,clientY:160};
  const fire=(name,fields={})=>view.dispatchEvent(Object.assign(new Event(name,{cancelable:true}),coords,fields));
  const begin=()=>{
    assert.ok(rack.drag.down({...coords,clientY:65,currentTarget:root,target:{closest:()=>disc}}));
    fire('pointermove');
    assert.equal(rack.over.value,dest.id);
  };
  return {begin,rack,groups,source,dest,lists,r,fire,undo:()=>undo(),
    scrollAway(){hit=null;root.scrollTop+=110;},tick:()=>frame(),drop:()=>fire('pointerup',{buttons:0})};
}

test('grid drag re-evaluates the target after a wheel scroll, even before the next display frame',t=>{
  const g=grid(t);
  g.begin();g.tick();g.scrollAway();g.drop();
  assert.deepEqual(g.lists.playlists[1].songIds,[]);
  assert.equal(g.rack.floating.value,null);
});
test('grid scroll under a stationary pointer clears its highlight while dragging',t=>{
  const g=grid(t);
  g.begin();g.tick();g.scrollAway();g.tick();
  assert.equal(g.rack.over.value,'');
  assert.equal(g.rack.floating.value.valid,false);
  g.drop();
  assert.deepEqual(g.lists.playlists[1].songIds,[]);
});
test('removing the track or deactivating the library before release cannot commit a stale copy',t=>{
  const g=grid(t);
  g.begin();g.groups.value=[{...g.source,items:[]},g.dest];g.drop();
  assert.deepEqual(g.lists.playlists[1].songIds,[]);
  g.groups.value=[g.source,g.dest];g.begin();g.r.active=false;g.drop();
  assert.deepEqual(g.lists.playlists[1].songIds,[]);
});
test('grid cancellation swallows the trailing click and a later copy can still be undone',t=>{
  const g=grid(t);
  for(const name of ['keydown','blur','pointercancel']) {
    g.begin();g.fire(name,{key:'Escape'});g.drop();
    assert.equal(g.fire('click',{detail:1}),false);
    assert.equal(g.rack.drag.active,false);
    assert.equal(g.rack.floating.value,null);
    assert.deepEqual(g.lists.playlists[1].songIds,[]);
  }
  g.begin();g.drop();
  assert.deepEqual(g.lists.playlists.map(p=>p.songIds),[['track'],['track']]);
  g.undo();
  assert.deepEqual(g.lists.playlists.map(p=>p.songIds),[['track'],[]]);
});

test('losing capture ends only that finger of a six-key hold, once',t=>{
  const view=new EventTarget(),out=[];
  let controls;
  replace(t,{window:view},()=>controls?.close());
  controls=openControls({device:'touch',action:input=>out.push(input)});
  const finger=(pointerId,currentTarget=view)=>({
    pointerId,pointerType:'touch',button:0,type:'pointerdown',currentTarget,preventDefault(){},timeStamp:5
  });
  const fire=(type,pointerId)=>view.dispatchEvent(Object.assign(new Event(type),{pointerId}));
  for(let i=0;i<6;i++)controls.pointerDown(finger(i+1),i);
  assert.deepEqual([...controls.pressed.values()],[0,1,2,3,4,5]);
  fire('lostpointercapture',3);fire('pointerup',3);fire('pointercancel',3);
  assert.deepEqual([...controls.pressed.values()],[0,1,3,4,5]);
  assert.deepEqual(out.filter(x=>x.kind==='up').map(x=>x.token),['pnt:3']);
  controls.releaseAll();
  assert.equal(out.length,12);
  controls.pointerDown(finger(7,{setPointerCapture(){throw Error('pointer already gone');}}),0);
  assert.equal(controls.pressed.size,0);
  controls.pointerDown(finger(8,{hasPointerCapture:()=>true}),4);
  fire('lostpointercapture',8);
  assert.equal(controls.pressed.get('pnt:8'),4);
  fire('pointercancel',8);
  assert.equal(controls.pressed.size,0);
});
