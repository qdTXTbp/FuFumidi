import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { effectScope, nextTick, reactive, ref, watch } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';

function field(t) {
  const file = '../src/components/ScorePositionInput.vue';
  const {descriptor} = parse(readFileSync(new URL(file, import.meta.url),'utf8'));
  compileScript(descriptor,{id:'position',inlineTemplate:true});
  const code = compileScript(descriptor,{id:'position'}).content
    .replace(/^import .+$/gm,'').replace('export default','return');
  const props = reactive({position:2466,max:4775,source:{}}), jumps=[];
  const scope=effectScope();
  t.after(()=>scope.stop());
  const hooks={ref,watch,onDeactivated(){}};
  const component=compileFunction(code,Object.keys(hooks))(...Object.values(hooks));
  const ui=scope.run(()=>component.setup(props,{expose(){},emit:(name,n)=>jumps.push([name,n])}));
  const target={value:'23',get valueAsNumber(){return this.value===''?NaN:Number(this.value);},
    blur(){ui.commit({target});ui.finish({target});}};
  const key=(key,isComposing=false)=>ui.onKey({target,key,isComposing,preventDefault(){},stopPropagation(){}});
  return {ui,target,key,props,jumps};
}

test('a playing measure or page cannot overwrite typing; Enter jumps only once',async t=>{
  const {ui,target,key,props,jumps}=field(t);
  ui.onInput({target});
  props.position+=3;
  await nextTick();
  assert.equal(ui.draft.value,'23');
  key('Enter');
  assert.deepEqual(jumps,[['jump',23]]);
  assert.equal(ui.draft.value,null);
});

test('escape, IME, blank input and passive focus changes do not seek',t=>{
  const {ui,target,key,jumps}=field(t);
  target.blur();
  ui.onInput({target});
  key('Enter',true);
  assert.equal(ui.draft.value,'23');
  key('Escape');
  target.value='';
  ui.onInput({target});
  target.blur();
  assert.deepEqual(jumps,[]);
});

test('changing songs discards a stale edit; click-away clamps the destination',async t=>{
  const {ui,target,props,jumps}=field(t);
  ui.onInput({target});
  props.source={};
  props.max=8;
  await nextTick();
  target.blur();
  assert.deepEqual(jumps,[]);
  ui.onInput({target});
  target.blur();
  assert.deepEqual(jumps,[['jump',8]]);
});
