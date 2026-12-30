import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compileFunction} from 'node:vm';
import {computed,effectScope,nextTick,reactive,ref,watch} from 'vue';
import {compileScript,parse} from 'vue/compiler-sfc';
import {selectionFor} from '../src/core/list-reorder.js';

function viewport(t,size=10000){
  const src=readFileSync(new URL('../src/components/SongWindow.vue',import.meta.url),'utf8');
  const {descriptor,errors}=parse(src,{filename:'SongWindow.vue'});
  assert.deepEqual(errors,[]);
  compileScript(descriptor,{id:'SongWindow',inlineTemplate:true});
  const code=compileScript(descriptor,{id:'SongWindow'}).content.replace(/^import .+$/gm,'').replace('export default','return');
  const hooks={computed,nextTick,ref,watch,onMounted:()=>{},onBeforeUnmount:()=>{}};
  const scope=effectScope();t.after(()=>scope.stop());
  const displayed=Array.from({length:size},(_,i)=>'item-'+(i*7));
  const selection={ids:[],anchor:null,focused:null};
  const props=reactive({items:displayed.map(id=>({id})),rowHeight:54,
    selectRange(e,to,from){
      selection.anchor??=from.id;
      selection.ids=selectionFor(displayed,selection.ids,selection.anchor,to.id,{range:true,additive:e.ctrlKey||e.metaKey});
    }});
  const ui=scope.run(()=>compileFunction(code,Object.keys(hooks))(...Object.values(hooks)).setup(props,{expose(){}}));
  const element=i=>({dataset:{songIndex:String(i)},focus(){selection.focused=i;},closest(){return this;}});
  ui.viewport.value={scrollTop:0,clientHeight:540,querySelector(selector){
    const index=Number(selector.match(/"(\d+)"/)[1]);
    assert.ok(ui.rows.value.some(r=>r.index===index));
    return element(index);
  }};
  ui.sync();
  async function key(index,key,options={}){
    const event={key,target:element(index),shiftKey:true,...options,preventDefault(){this.prevented=true;},stopPropagation(){}};
    await ui.move(event);return !!event.prevented;
  }
  return {ui,selection,key,displayed};
}

for(const size of [24,10000])test('Shift navigation selects the same filtered IDs across '+size+' rows',async t=>{
  const {ui,selection,key,displayed}=viewport(t,size);
  assert.ok(await key(3,'ArrowDown'));
  assert.deepEqual(selection.ids,displayed.slice(3,5));
  assert.equal(selection.focused,4);
  await key(4,'PageDown');
  assert.deepEqual(selection.ids,displayed.slice(3,14));
  await key(13,'ArrowUp');
  assert.deepEqual(selection.ids,displayed.slice(3,13));
  await key(12,'End');
  assert.equal(selection.focused,size-1);
  assert.deepEqual(selection.ids,displayed.slice(3));
  assert.ok(ui.rows.value.length<=26);
  await key(size-1,'Home',{ctrlKey:true});
  assert.deepEqual(selection.ids,displayed);
  assert.equal(selection.focused,0);
  assert.equal(await key(0,'ArrowDown',{altKey:true}),false);
});

test('unmodified virtual navigation keeps focus without a range edit',async t=>{
  const {selection,key}=viewport(t);
  await key(1,'End',{shiftKey:false});
  assert.equal(selection.focused,9999);
  assert.deepEqual(selection.ids,[]);
});

test('nested action buttons and ordinary short-list navigation keep their own keyboard handling',async t=>{
  const {ui,selection,key}=viewport(t,16);
  const event={key:'ArrowDown',shiftKey:true,preventDefault(){this.prevented=true;},stopPropagation(){},
    target:{type:'button',closest(){return {dataset:{songIndex:'3'}};}}};
  await ui.move(event);
  assert.equal(event.prevented,undefined);
  assert.deepEqual(selection.ids,[]);
  assert.equal(await key(3,'ArrowDown',{shiftKey:false}),false);
  assert.equal(selection.focused,null);
});

test('ordinary navigation in a long list preserves a focused checkbox instead of invoking playback',async t=>{
  const {ui,selection}=viewport(t);
  let focused;
  ui.viewport.value.querySelector=selector=>({querySelector(input){
    assert.equal(input,'input');
    return {focus(){focused=selector;}};
  }});
  await ui.move({key:'End',stopPropagation(){},preventDefault(){},
    target:{type:'checkbox',closest(){return {dataset:{songIndex:'14'}};}}});
  assert.match(focused,/9999/);
  assert.deepEqual(selection.ids,[]);
});
