import test from 'node:test';
import assert from 'node:assert/strict';
import { moveNode, startNode, nearestNode, sameNodes, brushStroke, pitchStroke } from '../src/core/curve_brush.js';
import { previewNotes, drawnLength } from '../src/core/vocal_roll_gesture.js';
import { lyricSnapshot, changedLyricTracks, restoreLyrics } from '../src/core/lyrics_snapshot.js';

const frozen = (...items) => Object.freeze(items.map(item=>Object.freeze(item)));
const pts = frozen({beat:1,value:8},{beat:4,value:15},{beat:5,value:6});
const selection = frozen(
  {trackId:'b',id:'lead',b0:23,p0:123,d0:1.5},
  {trackId:'a',id:'other',b0:.125,p0:3,d0:.75},
);
test('new point tracks its own index when inserted before the last point',()=>{
  const d = startNode(pts,-1,{beat:2,value:3});
  const preview = moveNode(d.pts,d.index,{beat:2.25,value:5});
  assert.deepEqual(preview,[pts[0],{beat:2.25,value:5},pts[1],pts[2]]);
  assert.equal(startNode(pts,-1,{beat:4,value:6}).pts.length,3);
  assert.equal(sameNodes(pts,startNode(pts,2,{beat:0,value:10}).pts),true);
});
test('hit in scrolled coordinates selects the nearest node, clamp never changes its neighbour',()=>{
  const i = nearestNode(pts,20,33,t=>t*20-60,v=>v*2);
  assert.equal(i,1);
  assert.equal(nearestNode(pts,10,3,t=>t,v=>v,2),-1);
  const p = moveNode(pts,i,{beat:6,value:36});
  assert.equal(p.at(-1),pts[2]);
  assert.ok(p[1].beat < pts[2].beat);
  assert.deepEqual(moveNode(pts,i,{beat:2,value:19})[1],{beat:2,value:19});
});
test('continuous brush bridges missed pointer events and erases from right to left',()=>{
  const a={beat:2,value:10},b={beat:3,value:50};
  const preview = brushStroke(pts,b,a,{step:.25});
  assert.deepEqual(preview.slice(1,6).map(p=>p.value),[10,20,30,40,50]);
  assert.deepEqual(brushStroke(preview,b,a,{erase:true}),pts);
  assert.deepEqual(brushStroke(pts,a,{beat:2,value:22})[1],{beat:2,value:22});
});
test('shortening drawn strokes restores old points outside the edited interval',()=>{
  const a={beat:1.5,value:200};
  const long = pitchStroke(pts,a,{beat:5.25,value:-200},'sine');
  assert.ok(long.every(p=>Math.abs(p.value)<=200));
  assert.deepEqual(long.at(-1),{beat:5.25,value:-200});
  const short = pitchStroke(pts,a,{beat:2.017,value:17},'line');
  assert.deepEqual(short.slice(-3),[{beat:2.017,value:17},pts[1],pts[2]]);
  assert.equal(pitchStroke(pts,pts[1],pts[1],'smooth')[1].value,10);
});
test('editing a long pitch curve does not globally discard every second point',()=>{
  const source = Array.from({length:5800},(_,i)=>({beat:i/20,value:i%9}));
  const edit = pitchStroke(source,{beat:283,value:60},{beat:285,value:-60},'draw');
  assert.deepEqual(edit.slice(0,5100),source.slice(0,5100));
  assert.deepEqual(edit.at(-1),source.at(-1));
  assert.ok(edit.every((p,i)=>!i || p.beat>edit[i-1].beat));
});
test('group movement preserves simultaneous pitch and time differences at both limits',()=>{
  const atStart = previewNotes(selection,'move',-30,20,.25);
  const atEnd = previewNotes(selection,'move',1.13,-20,.25);
  assert.deepEqual(atStart.map(n=>[n.startBeat,n.pitch]),[[22.875,127],[0,7]]);
  assert.deepEqual(atEnd.map(n=>[n.startBeat,n.pitch]),[[24.25,120],[1.375,0]]);
  assert.equal(atStart[1].trackId,'a');
  assert.equal(atStart[0].noteId,'lead');
  assert.deepEqual(previewNotes(selection,'move',.01,0,.25),[]);
});
test('right resize can shrink, group left resize keeps both original ends, draw length is relative',()=>{
  const right = previewNotes(selection,'rresize',-.8,0,.25);
  assert.deepEqual(right.map(n=>n.durBeat),[1,.25]);
  const left = previewNotes(selection,'lresize',2,0,.25);
  assert.deepEqual(left.map(n=>n.startBeat+n.durBeat),[24.5,.875]);
  assert.equal(drawnLength(2.34,.25),2.25);
  assert.equal(drawnLength(-2,0),.0625);
  assert.deepEqual(previewNotes([{...selection[0],d0:.03125}],'rresize',0,0,.25),[]);
});

test('ordinary MIDI lyric history keeps tracks without IDs separate and same-tick event order stable',()=>{
  const chord={type:'text',tick:100,text:'mark'};
  const lyric={type:'lyric',tick:100,text:'啊',enc:'utf8'};
  const marker={type:'marker',tick:100,text:'bar'};
  const song={tracks:[{events:[]},{events:[chord,lyric,marker],notes:[{pitch:60}]}]};
  const before=lyricSnapshot(song);
  assert.deepEqual(changedLyricTracks(before,song),[]);
  song.tracks[1].events=[chord,marker,{...lyric,tick:300}];
  const changes=changedLyricTracks(before,song);
  assert.equal(changes.length,1);
  assert.equal(changes[0].index,1);
  const redo=restoreLyrics(song,changes);
  assert.deepEqual(song.tracks[1].events,[chord,lyric,marker]);
  assert.equal(song.tracks[1].events[0],chord);
  assert.equal(song.tracks[1].events[2],marker);
  restoreLyrics(song,redo);
  assert.deepEqual(song.tracks[1].events,[chord,marker,{...lyric,tick:300}]);
});
test('lyrics from replaced MIDI tracks cannot be restored into a different track',()=>{
  const song={tracks:[{uid:'a',events:[{type:'lyric',text:'a'}]},{uid:'b',events:[]}]};
  const before=lyricSnapshot(song);
  song.tracks[0].events=[];
  song.tracks[1].uid='other';
  assert.equal(restoreLyrics(song,before),null);
  assert.equal(song.tracks[0].events.length,0);
});
