import {test} from 'node:test';
import assert from 'node:assert/strict';
import {numericRange,sliderAxis,wheelTicks} from '../src/core/parameter.js';
import {computed,ref,reactive,nextTick,watch} from 'vue';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('empty drafts and malformed numbers never wipe a value',()=>{
  const r=numericRange({min:-1,max:1,step:.05});
  for (const t of [' ','','-','1e',undefined,null,NaN,Infinity])assert.equal(r.parse(t,-.6),-.6);
  assert.equal(r.parse('-.63'),-.65);
  assert.equal(r.parse('-.625'),-.6);
  assert.equal(r.parse('15.5'),1);
});
test('integer, fractional, offset and exponential steps remain on the native grid',()=>{
  for(const [min,max,step]of [[.15,.88,.2],[-12,12,.5],[.001,.1,1e-5],[5,5,1],[30,1,1],[150,1500,50]]){
    const r=numericRange({min,max,step});
    for(let i=-1;i<=r.ticks+1;i++){
      const v=r.at(i);
      assert.ok(v>=r.lo&&v<=r.hi);
      assert.equal(r.parse(String(v)),v);
    }
  }
  assert.equal(numericRange({min:.15,max:.88,step:.2}).parse('1'),.75);
});
test('inverse vertical EQ and horizontal sliders share bounds, including the thumb radius',()=>{
  const b={top:20,left:100,width:116,height:216};
  const x=sliderAxis(b,false,false),y=sliderAxis(b,true,true);
  for(const ratio of [0,.5,1]){
    const e={clientX:108+ratio*100,clientY:228-ratio*200};
    assert.equal(x.ratio(e),ratio);
    assert.equal(y.ratio(e),ratio);
  }
  assert.equal(y.unit,-.005);
  assert.equal(x.hit,.08);
});
test('a high-resolution scroll accumulates only in its current direction',()=>{
  let s=wheelTicks(-12,0);
  assert.equal(s.steps,0);
  s=wheelTicks(26,0,s.rest);assert.deepEqual(s,{steps:0,rest:-26});
  assert.deepEqual(wheelTicks(25,0,s.rest),{steps:-1,rest:0});
  assert.equal(wheelTicks(-120,0).steps,1);
  assert.equal(wheelTicks(1,1).steps,-1);
});

function slider(defer=false){
  const text=readFileSync(new URL('../src/components/NumSlider.vue',import.meta.url),'utf8');
  const props=reactive({modelValue:50,min:0,max:100,step:1,defer});
  const events=[],element={matches:()=>false};
  const gesture={state:null,get active(){return !!this.state;},cancel(reason){
    if(!this.active)return;
    const state=this.state;this.state=null;this.handlers.cancel(reason,state);
  }};
  const control=runInNewContext(
    text.slice(text.indexOf('const range=ref('),text.indexOf('</script>'))+
      '\n({range,typing,draft,preview,finishTyping,wheel,resetWheel,current})',
    {props,ref,computed,watch,nextTick,numericRange,sliderAxis,wheelTicks,t:String,
      onBeforeUnmount(){},onDeactivated(){},document:{activeElement:element},
      pointerDrag(handlers){gesture.handlers=handlers;return gesture;},
      emit(type,value){events.push([type,value]);if(type==='update:modelValue')props.modelValue=value;}}
  );
  control.range.value=element;
  function preview(next){
    gesture.state={payload:{last:props.modelValue,origin:props.modelValue}};
    control.preview(next,gesture.state);
  }
  return {props,control,gesture,events,element,preview};
}
test('external slider changes supersede a live or deferred preview without rolling a new track back',async()=>{
  for(const defer of [false,true]){
    const {props,gesture,control,events,preview}=slider(defer);
    preview(63);await nextTick();
    assert.equal(gesture.active,true);
    assert.equal(control.current.value,63);
    props.modelValue=21;await nextTick();
    assert.equal(gesture.active,false);
    assert.equal(control.current.value,21);
    assert.deepEqual(events,defer?[]:[['update:modelValue',63]]);
    preview(47);await nextTick();
    gesture.cancel('escape');await nextTick();
    assert.equal(props.modelValue,21);
    assert.equal(control.current.value,21);
    assert.ok(events.every(([type])=>type!=='change'));
  }
});
test('fieldsets and focus loss discard numeric drafts and wheel remainders',()=>{
  const {element,events,control}=slider();
  const scroll=timeStamp=>control.wheel({currentTarget:element,deltaX:0,deltaY:-30,deltaMode:0,timeStamp,
    preventDefault(){},stopPropagation(){}});
  scroll(100);control.resetWheel();scroll(140);
  assert.deepEqual(events,[]);
  control.typing.value=true;control.draft.value='81';
  element.matches=selector=>selector===':disabled';
  control.finishTyping(true);scroll(170);
  assert.equal(control.draft.value,'50');
  assert.deepEqual(events,[]);
});
