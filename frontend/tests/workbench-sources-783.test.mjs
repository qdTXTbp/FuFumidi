import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {isFileDrag,leftDropZone,watchFileOffer} from '../src/core/creation/file-drop.js';

// Exercise the actual handlers with pending picker/metadata replies. No local
// voice models, reference recordings, project store or renderer are required.
function handlerBlocks(view,blocks,context,expose){
  const source=readFileSync(new URL('../src/views/'+view+'.vue',import.meta.url),'utf8');
  const body=blocks.map(([start,end])=>{
    const from=source.indexOf(start),to=source.indexOf(end,from);
    assert.ok(from>=0&&to>from,start);
    return source.slice(from,to);
  });
  return runInNewContext([...body,'({'+expose+'})'].join('\n'),context);
}
const ref=value=>({value});
function fileTransfer(count=1){
  return {types:['Files'],items:Array.from({length:count},()=>({kind:'file'})),files:[]};
}

test('file drags count files, ignore string metadata and defer protected paths until drop',()=>{
  assert.equal(isFileDrag(null),false);
  assert.equal(isFileDrag({types:['text/plain','text/uri-list']}),false);
  const one=fileTransfer();
  one.items.push({kind:'string'});
  assert.equal(isFileDrag(one,true),true);
  assert.equal(isFileDrag(fileTransfer(2),true),false);
  assert.equal(isFileDrag(fileTransfer(2)),true);
  assert.equal(isFileDrag({types:['Files']},true),true);
  assert.equal(isFileDrag({types:['Files'],files:[{},{}]},true),false);
});

test('external drag offers renew until cancel and never clear a valid drop before delivery',()=>{
  const view=new EventTarget(),timers=new Map();
  let id=0;
  view.setTimeout=fn=>{timers.set(++id,fn);return id;};
  view.clearTimeout=timer=>timers.delete(timer);
  const zone=()=>({ownerDocument:{defaultView:view},contains:t=>t===view});
  const a=zone(),b=zone(),cleared=[];
  const over=z=>watchFileOffer({currentTarget:z},()=>cleared.push(z===a?'a':'b'));
  over(a);
  const first=id;
  over(a);
  assert.equal(timers.size,1);
  assert.ok(!timers.has(first));
  over(b);
  assert.deepEqual(cleared,['a']);
  view.dispatchEvent(Object.assign(new Event('keydown'),{key:'Tab'}));
  assert.equal(timers.size,1);
  view.dispatchEvent(Object.assign(new Event('keydown'),{key:'Escape'}));
  assert.deepEqual(cleared,['a','b']);
  assert.equal(timers.size,0);
  over(a);
  view.dispatchEvent(new Event('drop'));
  assert.deepEqual(cleared,['a','b']);
  assert.equal(timers.size,0);
  over(b);timers.get(id)();
  assert.equal(timers.size,0);
  view.dispatchEvent(new Event('dragend'));
  assert.deepEqual(cleared,['a','b','b']);
  over(a);view.dispatchEvent(new Event('blur'));
  assert.deepEqual(cleared,['a','b','b','a']);
  assert.equal(timers.size,0);
});

test('moving across child icons or adjacent cover drop buttons preserves the active target',()=>{
  const audioOver=ref(''),busy=ref(false);
  const vm=handlerBlocks('ViewCover',[
    ['function allowAudioDrop(', 'async function dropAudio('],
  ],{audioOver,busy,deactivated:false,audio:ref('voice.wav'),isFileDrag,leftDropZone,watchFileOffer},'allowAudioDrop,leaveAudioDrop');
  const icon={nodeType:1},e={dataTransfer:fileTransfer(),currentTarget:{contains:el=>el===icon},relatedTarget:icon};
  vm.allowAudioDrop(e,'backing');
  assert.equal(e.dataTransfer.dropEffect,'copy');
  vm.leaveAudioDrop(e,'backing');
  assert.equal(audioOver.value,'backing');
  e.relatedTarget=null;
  vm.allowAudioDrop(e,'lead');
  vm.leaveAudioDrop(e,'backing');
  assert.equal(audioOver.value,'lead');
  vm.leaveAudioDrop(e,'lead');
  assert.equal(audioOver.value,'');
  busy.value=true;
  vm.allowAudioDrop(e,'source');
  assert.equal(e.dataTransfer.dropEffect,'none');
  assert.equal(audioOver.value,'');
});

test('transcription accepts a batch, separation only one file, transitions reset a pending drag',()=>{
  const mode=ref('universal'),confirming=ref(false);
  let reset;
  const vm=handlerBlocks('ViewTranscribe',[
    ['const dropOver=ref(false)', 'function onDrop(e)'],
  ],{ref,mode,confirming,selecting:ref(false),sepBusy:ref(false),watch:(_,fn)=>{reset=fn;},isFileDrag,leftDropZone,watchFileOffer},'allowFiles,dropOver');
  function check(dataTransfer,accepted){
    vm.allowFiles({dataTransfer});
    assert.equal(vm.dropOver.value,accepted);
    assert.equal(dataTransfer.dropEffect,accepted?'copy':'none');
  }
  check({types:['text/plain']},false);
  check(fileTransfer(2),true);
  mode.value='separate';reset();
  assert.equal(vm.dropOver.value,false);
  check(fileTransfer(2),false);
  check(fileTransfer(),true);
  confirming.value=true;
  check(fileTransfer(),false);
});

test('format only offers file drops and keeps the locked queue explanation without accepting files',()=>{
  const dragging=ref(false),q={canAdd:true};
  let leave;
  const vm=handlerBlocks('ViewFormat',[
    ['function over(e)', 'function drop(e)'],
  ],{q,dragging,isFileDrag,leftDropZone,watchFileOffer,onDeactivated:fn=>{leave=fn;}},'over');
  const text={types:['text/uri-list']},file=fileTransfer();
  vm.over({dataTransfer:text});
  assert.equal(text.dropEffect,'none');
  assert.equal(dragging.value,false);
  vm.over({dataTransfer:file});
  assert.equal(file.dropEffect,'copy');
  q.canAdd=false;
  vm.over({dataTransfer:file});
  assert.equal(file.dropEffect,'none');
  assert.equal(dragging.value,true);
  leave();
  assert.equal(dragging.value,false);
});

function deferred(){
  let resolve,reject;
  const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
  return {resolve,reject,promise};
}

test('a delayed preset reset stays on the initiating model and persistence follows the UI order',async()=>{
  const first=deferred(),entered=deferred(),writes=[],applied=[],warnings=[];
  let model='basic';
  const modelPreset=ref({basic:'old',piano_pt:'piano'});
  const vm=handlerBlocks('ViewTranscribe',[
    ['let presetWrites=', 'async function loadPresets()'],
    ['async function bindPresetToCurrentModel(name)', '// With out-in transitions'],
  ],{
    currModelKey:()=>model,modelPreset,lastModelKey:model,locked:ref(false),
    autoApplyForCurrentModel:()=>applied.push(model),t:String,toast:(message,kind)=>{if(kind==='warn')warnings.push(message);},
    bridge:{presets:{setModelPreset(key,name){
      writes.push([key,name]);
      if(writes.length===1){entered.resolve();return first.promise;}
      return {ok:true,saved:name!=='failure'};
    }}},
  },'bindPresetToCurrentModel,restoreModelDefault');
  vm.restoreModelDefault();
  assert.deepEqual(applied,['basic']);
  assert.equal(modelPreset.value.basic,undefined);
  await entered.promise;
  model='piano_pt';
  const saved=vm.bindPresetToCurrentModel('second');
  assert.equal(modelPreset.value.piano_pt,'second');
  assert.deepEqual(writes,[['basic','']]);
  first.resolve({ok:true,saved:true,model_preset:{piano_pt:'piano'}});await saved;
  assert.deepEqual(applied,['basic']);
  assert.equal(modelPreset.value.piano_pt,'second');
  assert.deepEqual(writes,[['basic',''],['piano_pt','second']]);
  await vm.bindPresetToCurrentModel('failure');
  assert.equal(warnings.length,1);
  await vm.bindPresetToCurrentModel('retry');
  assert.equal(modelPreset.value.piano_pt,'retry');
});

test('a late cover import cannot replace a new source, unlock a second picker, or attach a stale backing track',async()=>{
  const old=deferred(),fresh=deferred(),backing=deferred(),warnings=[],pairs=[];
  const reads=[old,fresh,backing],draftBusy=ref(false),audioOver=ref('lead');
  const context={
    draftBusy,busy:draftBusy,audioOver,deactivatedForRun:ref(false),deactivated:false,
    audio:ref('lead.wav'),sourceDuration:ref(6),toast:warning=>warnings.push(warning),t:String,
    bridge:{coverPickAudio:async()=>({ok:true,path:'old.wav'}),audioDuration:()=>reads.shift().promise},
    pair:(...args)=>pairs.push(args),
  };
  const vm=handlerBlocks('ViewCover',[
    ['let sourceRequest =','async function applyPrefill('],
    ['function leaveCover()','onDeactivated(leaveCover)'],
    ['async function pickAudio(','async function startCover('],
    ['async function pickBacking(','async function startSeparate('],
  ],context,'pickAudio,pickBacking,leaveCover');
  const one=vm.pickAudio('',false,{path:'old.wav'});
  assert.equal(draftBusy.value,true);
  vm.leaveCover();context.deactivated=false;
  assert.equal(audioOver.value,'');
  assert.equal(draftBusy.value,false);
  const two=vm.pickBacking('fresh.wav');
  old.resolve({ok:true,seconds:6});await one;
  assert.equal(draftBusy.value,true);
  fresh.resolve({ok:true,seconds:6});await two;
  assert.deepEqual(pairs,[['lead.wav','fresh.wav']]);
  assert.equal(draftBusy.value,false);
  const three=vm.pickBacking('late.wav');
  vm.leaveCover();context.deactivated=false;
  backing.reject(Error('late picker error'));await three;
  assert.deepEqual(pairs,[['lead.wav','fresh.wav']]);
  assert.deepEqual(warnings,[]);
  draftBusy.value=true;vm.leaveCover();
  assert.equal(draftBusy.value,true,'an independent save still owns its lock');
});

test('reactivating dialogue drops stale scans, model reference replies and native picker results',async()=>{
  const first=deferred(),second=deferred(),old=deferred(),external=deferred(),fresh=deferred();
  const scans=[first,second],picks=[external,fresh],issues=[],bound=[];
  const context={
    active:true,alive:true,request:0,scanTicket:0,waveTicket:0,
    pending:ref(false),scanning:ref(false),picking:ref(false),waveLoading:ref(false),
    voices:ref([]),voice:ref(''),runtime:ref(null),version:ref('v5turbo'),versions:ref(['v5turbo']),
    message:ref(''),reference:ref(''),references:ref([]),route:{query:{}},
    bridge:{dialoguePick:()=>picks.shift().promise,gptVoices:()=>scans.shift().promise,dialogueRefs:()=>old.promise},
    stop(){},useReference:item=>bound.push(item?.key),issue:e=>issues.push(e),t:String,
  };
  const vm=handlerBlocks('ViewDialogue',[
    ['async function loadReferences()','watch(voice,'],
    ['function leaveDialogue()','onDeactivated(leaveDialogue)'],
  ],context,'scan,pickReference,loadReferences,leaveDialogue');
  function switchPage(){vm.leaveDialogue();context.active=true;}
  const a=vm.scan();switchPage();const b=vm.scan();
  first.resolve({voices:[{key:'old'}]});await a;
  assert.equal(context.scanning.value,true);
  assert.deepEqual(context.voices.value,[]);
  second.resolve({voices:[{key:'new'}]});await b;
  assert.equal(context.voices.value[0].key,'new');
  context.voice.value='new';
  const c=vm.loadReferences();switchPage();
  const d=vm.pickReference();switchPage();
  const e=vm.pickReference();
  old.reject(Error('stale role'));external.resolve({item:{key:'stale'}});
  await Promise.all([c,d]);
  assert.equal(context.picking.value,true);
  assert.deepEqual(bound,[undefined]);
  fresh.resolve({item:{key:'current'}});await e;
  assert.equal(context.picking.value,false);
  assert.deepEqual(bound,[undefined,'current']);
  assert.deepEqual(issues,[]);
});
