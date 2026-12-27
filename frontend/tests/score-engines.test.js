import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { computed, reactive } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';

const source=readFileSync(new URL('../src/components/models/ScoreEngines.vue',import.meta.url),'utf8');
const {descriptor,errors}=parse(source,{filename:'ScoreEngines.vue'});
assert.deepEqual(errors,[]);
// Exercise the real setup and its computed actions while supplying only fake
// bridges. No renderer, filesystem installation or access to a user library.
const script=compileScript(descriptor,{id:'score-engines'}).content
  .replace(/^import .+$/gm,'').replace('export default','const component =');
function fixture(api) {
  const routes=[];
  const store={opened:true,saves:0,saveLayout(){this.saves++;}};
  const component=runInNewContext(script+'\ncomponent',{
    computed,reactive,onMounted(){},onActivated(){},Icon:{},t:s=>s,
    useRouter:()=>({push:route=>routes.push(route)}),useCreationStore:()=>store,
    window:{fuBridge:api?{omrEngine:api,scoreToMidi(){}}:undefined}
  });
  function mount(){
    const vm=component.setup({},{expose(){}});
    return {refresh:vm.refresh,row:id=>vm.rows.value.find(item=>item.id===id)};
  }
  return {mount,store,routes,...mount()};
}

test('built-in, Audiveris and homr use the score tab without touching the editable project',async()=>{
  const f=fixture({status:async()=>({installed:true}),homrStatus:async()=>({installed:true,ready:true})});
  await f.refresh();
  for(const id of ['classical','audiveris','homr']){
    const card=f.row(id);
    assert.equal(card.state,'ready');
    card.run();
    assert.equal(f.routes.at(-1).path,'/transcode');
    assert.deepEqual({...f.routes.at(-1).query},{tab:'score',engine:id});
  }
  assert.equal(f.store.opened,false);
  assert.equal(f.store.saves,1);
  assert.equal(f.row('notelia'),undefined);
});
test('absent desktop, missing installer, broken environment and missing weights have distinct outcomes',async()=>{
  const noBridge=fixture();
  await noBridge.refresh();
  for(const id of ['classical','audiveris','homr'])assert.equal(noBridge.row(id).run,undefined);
  const api={status:async()=>{throw Error('offline');},homrStatus:async()=>({installed:false})};
  const f=fixture(api);
  await f.refresh();
  assert.equal(f.row('audiveris').error,'offline');
  assert.equal(f.row('homr').status,'需外部安装');
  assert.equal(f.row('homr').run,undefined);
  api.status=async()=>({installed:true});
  await f.row('audiveris').run();
  assert.equal(f.row('audiveris').state,'ready');
  api.homrInstall=async()=>({ok:false,error:'mock failure'});
  api.homrStatus=async()=>({installed:true,ready:false,broken:true});
  await f.refresh();
  assert.equal(f.row('homr').status,'需要修复');
  await f.row('homr').run();
  assert.equal(f.row('homr').error,'mock failure');
  api.homrStatus=async()=>({installed:true,ready:false,missing:1});
  await f.refresh();
  assert.equal(f.row('homr').status,'缺少权重');
  assert.equal(f.row('homr').action,'修复');
});
test('install progress, blocking and completion survive a category change and ignore unrelated events',async()=>{
  let calls=0,finish,report;
  const f=fixture({
    status:async()=>({installed:false}),homrStatus:async()=>({installed:false,ready:false}),
    onProgress(fn){report=fn;return ()=>{report=null;};},
    install:async()=>{calls++;return new Promise(resolve=>{finish=resolve;});},
    homrInstall:async()=>{calls++;return {installed:true,ready:true};}
  });
  await f.refresh();
  assert.equal(calls,0);
  const job=f.row('audiveris').run();
  const again=f.mount();
  await again.refresh();
  assert.equal(again.row('homr').disabled,true);
  await again.row('homr').run();
  assert.equal(calls,1);
  report({phase:'download',percent:37});
  report({phase:'homr-weights',percent:81});
  assert.equal(again.row('audiveris').percent,37);
  finish({ok:true,installed:true});
  await job;
  assert.equal(report,null);
  assert.equal(again.row('audiveris').state,'ready');
  await again.row('homr').run();
  assert.equal(again.row('homr').state,'ready');
  assert.equal(calls,2);
});
