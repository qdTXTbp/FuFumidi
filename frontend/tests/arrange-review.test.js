import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSong, encodeMidi, parseMidi } from '../src/core/midi.js';
import { Player } from '../src/core/player.js';
import { defaultArrangeState, moveClips, writeArrangeToSong } from '../src/core/arrange.js';
import { readChords, detectHarmony, changeChord } from '../src/core/chord_track.js';
import { editClipNotes, shapeBend } from '../src/core/arrange_detail.js';
import { selectionWindow, recalculateHarmony, exportArrangementTracks, laneDestinations, previewIndex } from '../src/core/arrange_review.js';
import { referenceTime, referenceLoop, positionInLoop } from '../src/core/arrange_reference.js';

const note=(start,midi,end=start+360)=>({start,end,midi,ch:0,vel:80});
const source=()=>({
  tpb:480,totalTicks:5760,sigMap:[{tick:0,num:4,den:4}],
  tracks:[{ch:0,program:27,notes:[60,64,67].map(m=>note(0,m,3840)).concat([62,65,69].map(m=>note(3840,m,5760)))},
    {ch:1,program:4,notes:[],uid:'lane'},{ch:2,program:42,notes:[],uid:'locked'}],
});
test('export includes auto chord track before first edit, MIDI readback keeps exact positions',()=>{
  const input=source(), layout=defaultArrangeState(input);
  const symbols=detectHarmony(input);
  const out=exportArrangementTracks(input,layout,symbols);
  const midi=encodeMidi(out,{division:480,sigMap:input.sigMap,tempoMap:[{tick:0,us:500000}]});
  assert.deepEqual(readChords(buildSong(parseMidi(midi)).tracks),symbols);
  assert.equal(input.tracks[0].events,undefined);
});
test('partial harmony scan uses the correct measure, respects manual segments and preserves held notes',()=>{
  const input=source(), layout=defaultArrangeState(input);
  const symbols=detectHarmony(input).map(m=>({...m,name:'G'}));
  const changed=recalculateHarmony(input,layout,symbols,{start:2400,end:4200});
  assert.deepEqual(changed.map(m=>[m.tick,m.end,m.name]),[
    [0,1920,'G'],[1920,2400,'G'],[2400,3840,'C'],[3840,4200,'Dm'],[4200,5760,'G']
  ]);
  const custom=changeChord(changeChord(symbols,1920,'rename','G/B'),1920,'lock');
  const saved=recalculateHarmony(input,layout,custom,{start:2400,end:4200});
  assert.deepEqual(saved[1],custom[1]);
  assert.equal(saved[0],custom[0]);
  assert.deepEqual(saved.slice(-2).map(m=>m.name),['Dm','G']);
  assert.equal(recalculateHarmony(input,layout,custom,{start:200,end:100}),custom);
});
test('selection and visible notes use original ticks after moving a trimmed clip across tracks',()=>{
  const input=source(), layout=defaultArrangeState(input);
  layout.tracks[2].locked=true;
  const original=layout.clips[0];
  const targets=laneDestinations(layout,[original],'t0');
  assert.deepEqual(targets.map(x=>x.disabled),[false,false,true]);
  const moved=moveClips(layout,[original.id],500,targets[1].delta);
  const c={...moved.clips[0],offsetTick:100,endTick:1480};
  assert.equal(c.trackId,'t1');assert.equal(c.sourceTrackId,'t0');
  const notes=[note(240,48,430),note(950,52,2010),note(0,80,1100),note(120,50,940)];
  assert.deepEqual(selectionWindow(c,{notes},[0,1]),{start:640,end:1480});
  assert.deepEqual(selectionWindow(c,{notes},[]),{start:500,end:1480});
  const visible=previewIndex(notes);
  assert.deepEqual([...visible(c,1120,1400)].map(n=>n.midi),[50,52]);
  assert.deepEqual(notes.map(n=>n.midi),[48,52,80,50]);
});
test('portable articulations restore original dynamics and both slides return to neutral',()=>{
  const input=source(), clip=defaultArrangeState(input).clips[0], track={ch:0,notes:[note(0,62,480)]};
  const mark=editClipNotes(track,clip,[0],{articulation:'marcato'});
  assert.equal(mark.notes[0].vel,104);
  const short=editClipNotes(mark,clip,[0],{articulation:'pizzicato'});
  assert.equal(short.notes[0].end,106);
  assert.deepEqual(editClipNotes(short,clip,[0],{articulation:'reset'}).notes,track.notes);
  for (const key of ['slideUp','slideDown']) {
    const events=shapeBend(track,track.notes[0],key);
    assert.equal(events[0].val,key==='slideUp'?4096:12288);
    assert.equal(events.at(-1).val,8192);
    assert.equal(events.at(-1).tick,480);
  }
});
test('reference offset, clip loops, tempo map and end of file use the same clock',()=>{
  const song={totalSec:27,baseSec:t=>t<=480?t/960:.5+(t-480)/480};
  assert.equal(referenceTime(.2,250,4),null);
  assert.equal(referenceTime(.5,250,4),.25);
  assert.equal(referenceTime(3.75,-250,4),null);
  const loop=referenceLoop(song,{start:480,end:960},false);
  assert.deepEqual(loop,{start:.5,end:1.5,repeat:true});
  assert.equal(positionInLoop(11.75,loop),.75);
  assert.equal(positionInLoop(27,referenceLoop(song,null,false)),null);
});
test('long arrangement schedules six hours of attacks, seeks across tempo changes and loops without drift',()=>{
  const size=48000;
  const notes=Array.from({length:size},(_,i)=>note(i*480,60+i%8));
  const song=buildSong({format:1,ticksPerBeat:480,tracks:[{name:'A',ch:0,program:25,
    events:[{tick:0,type:'tempo',us:500000},{tick:24000*480,type:'tempo',us:400000}],notes}]});
  const layout=defaultArrangeState(song);
  writeArrangeToSong(song,layout);
  const ctx={currentTime:10}, hits=[];
  const p=new Player({ctx,allStop(){},applyRouting(){},noteOn(t,n){hits.push(n.start);},midiEvent(){}});
  p.load(song);
  assert.equal(p.events.length,size);
  assert.equal(song.baseSec(size*480),21600);
  p.setSkipSilence(false);p.playing=true;p.aheadSec=1;
  const start=(size-4)*480, end=size*480;
  p.setLoop(true,start,end);p.seekTick(start);
  for(let i=0;i<50;i++){
    ctx.currentTime=10.05+i*1.6+.01;p._sched();
    assert.ok(Math.abs(p.currentTick()-(start+12))<1e-5);
  }
  assert.ok(hits.length>=50);
  assert.ok(hits.every(t=>t>=start&&t<end));
  const visible=previewIndex(song.tracks[0].notes);
  assert.equal([...visible(layout.clips[0],start,end)].length,4);
  const tail=recalculateHarmony(song,layout,[],{start,end});
  assert.equal(tail.at(-1).end,end);
});
