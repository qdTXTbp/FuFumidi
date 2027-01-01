import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fromMidi,toMidi,lastTick,reviewTimeline,rangeOf,retime,clock} from '../src/core/creation/document.js';
import {encodeMidi,parseMidi,buildSong} from '../src/core/midi.js';
import {selectRegion} from '../src/core/creation/selection.js';
const track={name:'Test',ch:0,program:24,ccs:[{tick:80,cc:64,cv:127},{tick:900,cc:64,cv:0}],
  events:[{tick:830,type:'bend',ch:0,val:9536}],endTick:1620,
  notes:[{start:100,end:420,midi:60,vel:44},{start:150,end:600,midi:60,vel:52}]};
const midi=encodeMidi([track],{division:500,tempoMap:[{tick:0,us:500000},{tick:700,us:750000}],
  sigMap:[{tick:0,num:3,den:4},{tick:1500,num:6,den:8}]});
test('retrigger, pedal, bend, tempo, meter and silent EOT survive rewrite',()=>{
  for(const format of [0,1]){
    const doc=fromMidi(midi);
    const parsed=parseMidi(toMidi(doc,{format}),{strict:true});
    const song=buildSong(parsed);
    assert.deepEqual(song.tracks[0].notes.map(n=>[n.start,n.end]),[[100,420],[150,600]]);
    assert.deepEqual([song.lastNoteTick,song.lastControlTick,song.fileEndTick],[600,900,1620]);
    assert.equal(song.sigMap.at(-1).den,8);
    assert.equal(song.tempoMap.at(-1).us,750000);
    assert.equal(song.tracks[0].events.find(e=>e.type==='bend').val,9536);
    assert.equal(song.tracks[0].ccs.at(-1).cv,0);
    const next=retime(doc,[{tick:0,us:400000}]);
    assert.ok(Math.abs(clock(doc).sec(lastTick(doc))-clock(next).sec(lastTick(next)))<.001);
  }
});
test('60 s source allows 55 s selection for 50 s performance without inserting notes',()=>{
  const doc=fromMidi(encodeMidi([{...track,notes:[{start:0,end:50000,midi:62,vel:95}]}],{division:500}));
  const view=reviewTimeline(doc,60);
  assert.equal(rangeOf(view).to,60);
  assert.equal(rangeOf(doc).to,50);
  const silence=selectRegion(view,{start:55000,end:60000},{keepLength:true});
  assert.equal(lastTick(silence),5000);
  assert.equal(silence.tracks[0].notes.length,0);
  assert.equal(parseMidi(toMidi(doc)).tracks[0].endTick,50000);
});
