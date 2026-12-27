import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectHarmony, changeChord, protectChords, NO_CHORD, scoreHarmony, chordPair,
  markerChord, readChords, writeChords, validChord,
} from '../src/core/chord_track.js';
import {
  clipLocked, clipShift, editClipNotes, inClip, joinClips, GUITAR_TUNINGS, guitarTab,
  fingering, shapeBend, drawController,
} from '../src/core/arrange_detail.js';
import {
  createArrangeState, splitClip, setTrackFlags, writeArrangeToSong, readArrangeFromSong,
  moveClip, defaultArrangeState,
} from '../src/core/arrange.js';
import { arrangedMidiTracks } from '../src/core/arrange_midi.js';
import { buildSong, encodeMidi, midiSongOptions, parseMidi } from '../src/core/midi.js';
import { fromMidi, toMidi, retime, clock } from '../src/core/creation/document.js';
import { createHistoryStack } from '../src/core/history_stack.js';

const note=(start,midi,end=start+240,ch=0)=>({start,end,midi,vel:84,ch});
const song=()=>({
  tpb:480,totalTicks:3840,sigMap:[{tick:0,num:4,den:4}],
  tracks:[{ch:0,notes:[[60,64,67],[62,65,69]].flatMap((row,i)=>row.map(m=>note(i*960,m,i*960+960)))},
    {ch:9,notes:[36,42,49].map(m=>note(0,m,3840,9))}],
});
const summary=track=>track.map(m=>[m.tick,m.end,m.name]);
const clip={id:'x',trackId:'t1',sourceTrackId:'t0',startTick:1200,endTick:2160,offsetTick:480};
const layout=()=>createArrangeState({tracks:[{id:'t0'},{id:'t1'}],clips:[clip]});

test('beat analysis changes inside a measure, retains rests and excludes channel-10 percussion',()=>{
  const out=detectHarmony(song());
  assert.deepEqual(summary(out),[[0,960,'C'],[960,1920,'Dm'],[1920,3840,NO_CHORD]]);
  assert.equal(chordPair(out,959).now.name,'C');
  assert.equal(chordPair(out,959).next.name,'Dm');
  assert.equal(chordPair(out,960).now.name,'Dm');
  assert.equal(chordPair(out,3840).now,null);
  assert.deepEqual(chordPair([],0),{now:null,next:null});
});

test('a meter change can cut a measure short, then start a new beat grid',()=>{
  const input=song();
  input.sigMap.push({tick:960,num:3,den:8});
  const out=detectHarmony(input);
  assert.deepEqual(summary(out).slice(0,3),[[0,960,'C'],[960,1680,'Dm'],[1680,1920,'Dm']]);
  assert.equal(out.at(-1).end,input.totalTicks);
  for(let i=1;i<out.length;i++)assert.equal(out[i].tick,out[i-1].end);
});
test('locked and hand-edited portions are protected independently when analysis is reapplied',()=>{
  const source=detectHarmony(song());
  let a=changeChord(source,0,'split',220);
  a=changeChord(a,220,'rename','G7/B');
  a=changeChord(a,220,'lock');
  assert.equal(changeChord(a,0,'join'),a);
  assert.equal(changeChord(a,220,'rename','Cm'),a);
  assert.equal(changeChord(a,220,'split',360),a);
  assert.equal(changeChord(a,0,'rename','invalid'),a);
  assert.equal(validChord('N.C.'),true);
  assert.equal(validChord('D#m7/F#'),true);
  const restored=protectChords(source,[...a.slice(1,2),...changeChord(a,960,'rename',NO_CHORD).slice(2,3)]);
  assert.deepEqual(summary(restored).slice(0,3),[[0,220,'C'],[220,960,'G7/B'],[960,1920,NO_CHORD]]);
  a=changeChord(a,220,'lock');
  assert.deepEqual(summary(changeChord(a,0,'join')),summary(source));
});
test('MIDI and creation round trips preserve the chord timebase, locks and original markers',()=>{
  const input=song();
  let track=changeChord(detectHarmony(input),0,'rename','C/E');
  track=changeChord(track,0,'lock');
  const marker={type:'marker',tick:123,text:'A'};
  const events=writeChords(writeChords([marker],track),track);
  assert.equal(events.length,track.length+1);
  assert.equal(markerChord({type:'marker',tick:0,text:'FuFuChord[9999999999,L] D'}),null);
  const data=encodeMidi([{...input.tracks[0],events}],{division:480,sigMap:input.sigMap,tempoMap:[{tick:0,us:500000},{tick:960,us:620000}]});
  const parsed=buildSong(parseMidi(data));
  assert.deepEqual(scoreHarmony(parsed),track);
  const doc=fromMidi(data);
  assert.deepEqual(doc.markers,track);
  const out=fromMidi(toMidi(doc));
  assert.deepEqual(out.markers,track);
  assert.equal(out.tracks.flatMap(t=>t.events).filter(e=>e.text==='A').length,1);
  const changed=retime(out,[{tick:0,us:250000}],true);
  for(let i=0;i<out.markers.length;i++){
    for(const field of ['tick','end']) assert.ok(Math.abs(clock(changed).sec(changed.markers[i][field])-clock(out).sec(out.markers[i][field]))<.001);
  }
  const moved=moveClip(defaultArrangeState(parsed),'clip-1',{startTick:400});
  const reimport=parseMidi(encodeMidi(arrangedMidiTracks(parsed,moved),midiSongOptions(parsed)));
  assert.deepEqual(readChords(reimport.tracks),track);
});
test('a split can only be rejoined when the MIDI projection remains continuous and unlocked',()=>{
  const state=splitClip(layout(),'x',1680);
  const ids=state.clips.map(c=>c.id);
  assert.equal(state.clips.length,2);
  assert.deepEqual(joinClips(state,ids).clips,layout().clips);
  const changed={...state,clips:[state.clips[0],{...state.clips[1],offsetTick:0}]};
  assert.equal(joinClips(changed,ids),null);
  for(const id of ['t0','t1']){
    const locked=setTrackFlags(state,id,{locked:true});
    const owner={};
    writeArrangeToSong(owner,locked);
    const loaded=readArrangeFromSong(owner);
    assert.equal(clipLocked(loaded,clip),true);
    assert.equal(joinClips(loaded,ids),null);
  }
});
test('destination edits transform only the visible source window and remap selected indices',()=>{
  const track={notes:[note(400,59),note(480,64),note(700,68),note(1440,65)]};
  assert.equal(clipShift(clip),720);
  assert.equal(inClip(clip,track.notes[0]),false);
  assert.equal(inClip(clip,track.notes[3]),false);
  const result=editClipNotes(track,clip,[0,1,3],{move:410,shift:1,velocity:132});
  assert.deepEqual(result.picked,[2]);
  assert.deepEqual(result.notes.map(n=>n.start),[400,700,890,1440]);
  assert.equal(result.notes[2].vel,127);
  assert.equal(track.notes[1].start,480);
  assert.equal(editClipNotes(track,clip,[1],{move:220,shift:4}),null);
  assert.equal(editClipNotes(track,clip,[],{insert:{start:1440,midi:65}}),null);
  assert.equal(editClipNotes(track,clip,[2],{copy:true,move:60}).notes.length,5);
  assert.equal(editClipNotes(track,clip,[1,2],{remove:true}).notes.length,2);
});
test('articulations do not compound length or velocity',()=>{
  const track={notes:[note(500,57)]};
  const play=(tr,articulation)=>editClipNotes(tr,clip,[0],{articulation});
  const detached=play(track,'staccato');
  assert.equal(detached.notes[0].end,591);
  const accent=play(play(detached,'accent'),'accent');
  assert.equal(accent.notes[0].end,740);
  assert.equal(accent.notes[0].vel,102);
  assert.equal(play(accent,'legato').notes[0].vel,84);
});
test('guitar strings are distinct at simultaneous onsets and respect tuning and manual choices',()=>{
  const chord=[{...note(0,64),guitarString:2},note(0,68),note(0,57)];
  const tab=guitarTab(chord,GUITAR_TUNINGS.standard);
  assert.equal(tab.find(x=>x.note===chord[0]).string,2);
  assert.equal(new Set(tab.map(x=>x.string)).size,3);
  assert.equal(fingering(note(0,38),GUITAR_TUNINGS.standard),null);
  assert.equal(fingering(note(0,38),GUITAR_TUNINGS.dropD).fret,0);
});
test('pitch envelopes return to neutral, guard polyphony and do not erase another channel',()=>{
  const other={type:'bend',tick:135,ch:1,val:8888};
  const track={ch:0,notes:[note(50,55)],events:[other]};
  const events=shapeBend(track,track.notes[0],'vibrato',.3,5);
  const curve=events.filter(e=>e.ch===0);
  assert.ok(curve.some(e=>e.val>8192)&&curve.some(e=>e.val<8192));
  assert.equal(curve[0].val,8192);
  assert.equal(curve.at(-1).val,8192);
  assert.deepEqual(shapeBend({...track,events},track.notes[0],'reset'),[other]);
  assert.equal(shapeBend({...track,notes:[...track.notes,note(80,65)]},track.notes[0],'bend'),null);
  assert.equal(parseMidi(encodeMidi([{...track,events}],{division:480})).tracks.flatMap(t=>t.events).filter(e=>e.type==='bend').length,events.length);
});
test('CC drawing is channel-local and redo previews never pop the history stack',()=>{
  const other={cc:1,tick:50,ch:1,cv:83};
  const before={ch:0,ccs:[other,{...other,ch:0}]};
  const ccs=drawController(before,1,[{tick:40,cv:0},{tick:100,cv:88},{tick:100,cv:130}]);
  assert.deepEqual(ccs,[{tick:40,ch:0,cc:1,cv:0},other,{tick:100,ch:0,cc:1,cv:127}]);
  const h=createHistoryStack();
  h.push(before);
  assert.deepEqual(h.undo({...before,ccs}),before);
  assert.deepEqual(h.peekRedo(0).ccs,ccs);
  assert.equal(h.depth().redo,1);
  assert.deepEqual(h.redo(before).ccs,ccs);
});
