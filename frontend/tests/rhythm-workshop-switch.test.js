import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { computed, effectScope, nextTick, ref, shallowReactive, watch } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { pointerDrag } from '../src/core/direct-manipulation.js';
import { chartShift, laneFor, moveItems, nudgeTime, inRange, snapTime } from '../src/core/rhythm/edit.js';
import { LANES, settings, blankChart, adapt, chartIssues, density } from '../src/core/rhythm/chart.js';
import { analyzeChart } from '../src/core/rhythm/six.js';
import { beatTime, clamp, lowerBound, clock, noteName } from '../src/core/rhythm/score.js';
import { SIX_KEYS } from '../src/core/rhythm/input.js';

const component=name=>readFileSync(new URL('../src/components/rhythm/'+name,import.meta.url),'utf8');
const music={length:4000,notes:[],bars:[0,2000].map((at,i)=>({i,at,end:at+2000,num:4,beat:500}))};
const cue={type:'caption',at:350,value:'cue'};
const note={kind:'hold',at:750,end:1800,extra:true,lane:1,pitch:60,refs:[]};

test('Esc restores the workshop selection and cursor, changing the part, route or track cancels a pending drag',async t=>{
  const id='ChartTimeline',filename=id+'.vue';
  const {descriptor,errors}=parse(component(filename),{filename});
  assert.deepEqual(errors,[]);
  const code=compileScript(descriptor,{id}).content.replace(/^import .+$/gm,'').replace('export default','return');
  const hooks={computed,ref,watch,onBeforeUnmount(){},onDeactivated(){},t:x=>x,label:x=>x,pointerDrag,
    LANES,clamp,lowerBound,noteName,clock,beatTime,laneFor,inRange,snapTime,moveItems,chartShift,nudgeTime};
  const scope=effectScope(),events=[];
  t.after(()=>scope.stop());
  const props=shallowReactive({music,part:{targets:[note],events:[cue]},first:0,last:1,selected:[cue],
    cursor:300,grid:0,track:-1,recording:false,zoom:1,visibleRoute:''});
  const api=scope.run(()=>compileFunction(code,Object.keys(hooks))(...Object.values(hooks))
    .setup(props,{expose(){},emit:(...args)=>events.push(args)}));
  const view=new EventTarget(),doc=new EventTarget(),root=new EventTarget();
  doc.defaultView=view;root.ownerDocument=doc;
  let captured=false;
  root.setPointerCapture=()=>{captured=true;};
  root.hasPointerCapture=()=>captured;
  root.releasePointerCapture=()=>{captured=false;};
  api.surface.value={clientWidth:800,clientHeight:320,getBoundingClientRect:()=>({left:0,top:0,width:800,height:320})};
  const pointer={button:0,buttons:1,pointerId:8,pointerType:'mouse',clientX:150,clientY:60};
  const send=(name,fields={})=>{
    const e=Object.assign(new Event(name,{cancelable:true}),pointer,{clientX:190,clientY:305},fields);
    view.dispatchEvent(e);
    return e;
  };
  const begin=()=>{
    events.length=0;
    send('pointerdown',pointer);
    api.begin({...pointer,currentTarget:root},note);
    send('pointermove');
    assert.ok(captured);
    assert.equal(api.proposed.value,950);
    assert.equal(api.laneOffset.value,160); // stop at key 6 even over the logic row
  };
  assert.equal(api.lanes.value.length,8);
  begin();
  assert.ok(send('keydown',{key:'Escape'}).defaultPrevented);
  send('pointerup');
  assert.deepEqual(events.slice(-2),[['select',[cue]],['cursor',300]]);
  assert.equal(api.proposed.value,null);assert.ok(!captured);
  for(const change of [{track:1},{visibleRoute:'other'},{part:{targets:[],events:[]}}]){
    begin();Object.assign(props,change);await nextTick();send('pointerup');
    assert.equal(api.proposed.value,null);assert.equal(api.laneOffset.value,0);
    assert.ok(!captured&&!events.some(([name])=>name==='move'||name==='insert'));
  }
});

test('a late metadata read cannot reopen a superseded draft or take over the song after leaving the workshop',async()=>{
  // Exercise the selection controller with synthetic records only. Do not
  // mount a view, read IndexedDB or start a real worker or audio transport.
  const pending=new Map(),parsed=[];
  const source=component('useRhythm.js').replace(/^import .+$/gm,'').replace(/^export /gm,'');
  const identity=x=>x;
  const hooks={settings,blankChart,chartIssues,density,adapt,analyzeChart,SIX_KEYS,PARTNER_KEYS:[],
    useAppStore:()=>({}),useRoute:()=>({}),useRouter:()=>({}),useListening:()=>({}),matchMedia:()=>({matches:false}),
    readWallet:()=>({}),keyPreview:()=>({}),performanceOptions:()=>({}),feel:()=>({}),errorText:e=>e.message,
    reactive:identity,shallowReactive:identity,watch(){},provide(){},onMounted(){},onBeforeUnmount(){},
    onActivated(){},onDeactivated(){},cancelAnimationFrame(){},nextTick,preset:()=>({}),performanceBackground:()=>({}),
    inspectMidi:()=>({sequences:1}),findLocalMidi:async key=>key,
    get:(store,key)=>store==='metadata'?new Promise(resolve=>pending.set(key,resolve)):Promise.resolve(),
    ScoreAnalysis:class{
      cancel(){}
      dispose(){}
      async request(bytes,meta,options){
        if(options)return {...blankChart(this.music,'fall'),targets:[note]};
        parsed.push(bytes);this.bytes=bytes;this.parsed=true;
        return this.music={...music,key:bytes,title:meta.title,stems:[{drum:false}]};
      }
    }
  };
  const r=compileFunction(source+'\nreturn useRhythm()',Object.keys(hooks))(...Object.values(hooks));
  const row=id=>({id,chart:blankChart({key:id,title:id,sequence:0},'fall')});
  r.setTab('studio');
  const first=r.editDraft(row('one')),second=r.editDraft(row('two'));
  pending.get('two')();await second;
  pending.get('one')();await first;
  assert.equal(r.error,'');
  assert.equal(r.selectedDraft.id,'two');
  assert.equal(r.music.key,'two');
  const third=r.editDraft(row('three'));
  r.setTab('library');pending.get('three')();await third;
  assert.equal(r.tab,'library');assert.equal(r.music.key,'two');
  assert.deepEqual(parsed,['two']);
});
