import test from 'node:test';
import assert from 'node:assert/strict';
import {intervalTree,nextLive,visitWindow} from '../src/core/event-window.js';
import {stressFile} from '../../scripts/midi-load-bench.mjs';
import {parseMidi,buildSong,encodeMidi} from '../src/core/midi.js';
import {parsePacket,decodePacket} from '../src/core/midi-buffers.js';
import {loadMidi} from '../src/core/midi-loader.js';
import {Player} from '../src/core/player.js';
import {indexPerformance} from '../src/core/viz/waterfall-fx.js';
import {activeNotesAt,buildActiveIndex} from '../src/core/viz.js';
import {editingMidi,readMidiSource,playbackData,trimMidiViews} from '../src/core/midi-resource.js';

test('window prunes silent branches under one very long bass',()=>{
  let reads=0;
  const notes=Array.from({length:100000},(_,i)=>({start:i,get end(){reads++;return i===0?110000:i+1;}}));
  const tree=intervalTree(notes);
  reads=0;
  const found=[];
  visitWindow(notes,tree,99990,99995,(_,i)=>found.push(i));
  assert.deepEqual(found,[0,99989,99990,99991,99992,99993,99994,99995]);
  assert.ok(reads<60,'checked '+reads+' of 100000 ends');
});

test('inclusive and exclusive seek agree with complete scan at all leaf boundaries',()=>{
  for(const n of [0,1,15,16,17,62,64,65,4133]) {
    const events=Array.from({length:n},(_,i)=>({start:i,end:i+(i%137?i*123%19:600)}));
    const tree=intervalTree(events);
    for(let i=0;i<180;i++){
      const tick=(i*317)%(n+366),from=(i*13)%Math.max(1,n);
      const found=[];
      visitWindow(events,tree,tick,tick+11,n=>found.push(n));
      assert.deepEqual(found,events.filter(n=>n.start<=tick+11&&n.end>=tick));
      const first=events.findIndex((e,k)=>k>=from&&e.end>tick);
      assert.equal(nextLive(events,tree,tick,from),first<0?n:first);
    }
  }
});

test('typed transfer preserves clock, notes, pedal, bends, controller order and instrument assignments',async()=>{
  const bytes=encodeMidi([{name:'低音',ch:1,notes:[
    {start:0,end:40,midi:50,vel:15,staff:2,ch:1},{start:42,end:56,midi:50,vel:65,ch:1},
    {start:52,end:57,midi:62,vel:127,ch:1},{start:4,end:50,midi:34,vel:31,ch:9}],
    ccs:[{tick:0,cc:0,cv:3,ch:1},{tick:20,cc:64,cv:127,ch:1},{tick:25,cc:64,cv:68,ch:1},{tick:65,cc:64,cv:0,ch:1}],
    events:[{type:'program',tick:0,ch:1,program:83},{type:'bend',tick:7,ch:1,val:9100}]}],
    {tempoMap:[{tick:0,us:400000},{tick:41,us:819200}],sigMap:[{tick:30,num:5,den:8}]});
  const song=buildSong(parseMidi(bytes));
  const packet=parsePacket(bytes);
  const prepared=await decodePacket(structuredClone(packet.data,{transfer:packet.transfer}));
  const one=new Player({ctx:{}}),two=new Player({ctx:{}});
  one.load(song);two.load(prepared.song,prepared);
  assert.deepEqual(prepared.song.tracks,song.tracks);
  assert.deepEqual(two.events,one.events);
  assert.deepEqual(two.ctlEvents,one.ctlEvents);
  assert.equal(one.events[0].end,65);
  const track=buildActiveIndex(prepared.song,true);
  const raw=buildActiveIndex(song,true);
  for(const tick of [10,67,65,49,7,0,39,44,43,61]){
    assert.equal(song.baseSec(tick),prepared.song.baseSec(tick));
    assert.deepEqual(activeNotesAt(prepared.song,tick,{index:track}),activeNotesAt(song,tick,{index:raw}));
  }
  const frames=indexPerformance(prepared.song,true,{from:41,to:62});
  assert.deepEqual(frames.get(50),indexPerformance(song,true).get(50));
});

test('cancel a worker without detaching source, then reimport, reuse and release only clean, idle views',async()=>{
  const bytes=stressFile(31000,16,12);
  const controller=new AbortController();
  let terminated=0;
  const makeWorker=()=>({
    terminate(){terminated++;},
    postMessage({bytes:b},transfer){structuredClone(b,{transfer});controller.abort();}
  });
  await assert.rejects(loadMidi(bytes,'test',{signal:controller.signal,createWorker:makeWorker}),{name:'AbortError'});
  assert.equal(terminated,1);
  assert.ok(bytes.length>192*1024);
  const previous=globalThis.Worker;
  try{
    globalThis.Worker=class {
      postMessage({bytes,name}){
        const packet=parsePacket(bytes,{name});
        this.onmessage({data:{data:structuredClone(packet.data,{transfer:packet.transfer})}});
      }
      terminate(){terminated++;}
    };
    const item={id:'1',__bytes:bytes,song:await readMidiSource(bytes,'test','selection')};
    assert.equal(playbackData(item.song).events.length,31000);
    assert.equal(playbackData(item.song),undefined);
    trimMidiViews([item],'1','',0);
    assert.ok(item.song);
    editingMidi(item.song);
    item.song.tracks[0].notes[0].midi=54;
    trimMidiViews([item],'2','',0);
    assert.equal(item.song.tracks[0].notes[0].midi,54);
    item.song=await readMidiSource(bytes,'test','selection');
    trimMidiViews([item],'2','',0);
    assert.equal(item.song,null);
    assert.equal(bytes[0],77);
  }finally{if(previous)globalThis.Worker=previous;else delete globalThis.Worker;}
});

test('seeking past an old held bass schedules only active and future notes in original order',()=>{
  const starts=[],external=[];
  const notes=Array.from({length:30100},(_,i)=>({start:i,end:i?i+1:31000,vel:60,midi:i?71:40,ch:0}));
  const ctx={currentTime:0};
  const player=new Player({ctx,noteOn:(_,n)=>starts.push(n.start),midiEvent(){},allStop(){},_sf2SeqMode:true});
  player.load({tpb:480,totalTicks:32000,tracks:[{index:0,ch:0,notes}],baseSec:t=>t/100,secToTick:t=>100*t});
  player.onNote=n=>external.push(n.start);
  player.playing=true;
  player._restartAt(30000,0);
  assert.deepEqual(starts,[0,...Array.from({length:100},(_,i)=>30000+i)]);
  assert.equal(external.at(-1),30035);
  assert.equal(player.timing.expired,0);
});
