import test from 'node:test';
import assert from 'node:assert/strict';
import {focusMenuButton} from '../src/core/menu.js';

function group() {
  const actions=[];
  function item(id,visible=true,inert=false){
    return {
      getClientRects:()=>visible?[{}]:[],
      closest:()=>inert?{}:null,
      focus:options=>actions.push(['focus',id,options]),
      scrollIntoView:options=>actions.push(['scroll',id,options]),
      click:()=>assert.fail('navigation must never select a model or run a command'),
    };
  }
  const first=item(1), middle=item(2), last=item(3);
  const currentTarget={querySelectorAll(selector){
    assert.equal(selector,':scope > button:enabled');
    return [first,item('hidden',false),middle,item('inert',true,true),last];
  }};
  function send(target,key,options={}){
    actions.length=0;
    focusMenuButton({target,currentTarget,key,preventDefault:()=>actions.push('prevent'),
      stopPropagation:()=>actions.push('stop'),...options});
    return actions;
  }
  return {send,first,middle,last};
}
test('arrow navigation wraps past hidden, inert and disabled items without changing the selection',()=>{
  const {send,first,middle,last}=group();
  for (const [source,key,index] of [[first,'ArrowRight',2],[middle,'ArrowDown',3],
    [first,'ArrowUp',3],[last,'ArrowDown',1],[middle,'ArrowLeft',1],[middle,'Home',1],[middle,'End',3]]) {
    assert.deepEqual(send(source,key),['prevent','stop',['focus',index,{preventScroll:true}],
      ['scroll',index,{block:'nearest',inline:'nearest'}]]);
  }
});
test('input editing, composition, activation, modifiers and previous handlers keep their keys',()=>{
  const {send,first}=group();
  for (const key of ['Enter',' ','Tab','Escape']) assert.deepEqual(send(first,key),[]);
  for (const flag of ['shiftKey','metaKey','ctrlKey','altKey','isComposing','defaultPrevented'])
    assert.deepEqual(send(first,'Home',{[flag]:true}),[]);
  assert.deepEqual(send({},'ArrowLeft'),[]);
});
