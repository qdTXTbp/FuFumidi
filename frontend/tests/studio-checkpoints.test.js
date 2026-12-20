import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reactive} from 'vue';
import {createStudio, studioDocument, readStudio} from '../src/core/studio_project.js';
import {defaultArrangeState} from '../src/core/arrange.js';
import {rememberEdit, runStudioEdit, studioHistory} from '../src/core/studio_history.js';
import {loadCheckpoints, saveCheckpoints, previousMidi, previousLyrics, previousArrange} from '../src/core/studio_checkpoints.js';

function reopen(song) {
  const doc = studioDocument(song);
  doc.history = saveCheckpoints(song,doc);
  const wire = JSON.parse(JSON.stringify(doc));
  const next = reactive(readStudio(wire).song);
  loadCheckpoints(next,wire.history);
  return next;
}
const noop = ()=>{};
test('reopen: mixed MIDI, lyric and arrangement edits undo in chronological order, redo, branch and save',()=>{
  const song = reactive(createStudio('Demo','Piano').song);
  const tr = song.tracks[0];
  const snap = {ti:0, track:JSON.parse(JSON.stringify(tr))};
  rememberEdit(song,'midi',noop,noop,d=>previousMidi(d,snap));
  tr.notes.push({start:120,end:600,midi:64,vel:80});
  rememberEdit(song,'lyrics',noop,noop,d=>previousLyrics(d,[[tr.uid,'[]']]));
  tr.events.push({type:'lyric',tick:120,text:'星'});
  const layout = defaultArrangeState(song);
  rememberEdit(song,'arrange',noop,noop,d=>previousArrange(d,{layout,sources:[]}));
  song.arrange = {...layout,tracks:layout.tracks.map(t=>({...t,mute:true}))};
  song.arrange.audio = {srcPath:'should-not-be-saved.wav'};
  assert.doesNotMatch(JSON.stringify(saveCheckpoints(song,studioDocument(song))),/should-not-be-saved/);
  const reopened = reopen(song);
  const id = reopened.studioId;
  assert.equal(studioHistory(reopened).undo.length,3);
  assert.equal(reopened.arrange.tracks[0].mute,true);
  assert.ok(runStudioEdit(reopened,'undo'));
  assert.equal(reopened.arrange.tracks[0].mute,false);
  assert.ok(runStudioEdit(reopened,'undo'));
  assert.equal(reopened.tracks[0].events.some(e=>e.type==='lyric'),false);
  assert.equal(reopened.tracks[0].notes.length,1);
  const branch = reopen(reopened);
  assert.ok(runStudioEdit(branch,'undo'));
  assert.equal(branch.tracks[0].notes.length,0);
  assert.ok(runStudioEdit(reopened,'undo'));
  assert.equal(reopened.tracks[0].notes.length,0);
  for(let i=0;i<3;i++) assert.ok(runStudioEdit(reopened,'redo'));
  assert.equal(reopened.arrange.tracks[0].mute,true);
  assert.equal(reopened.tracks[0].events.find(e=>e.type==='lyric').text,'星');
  assert.equal(reopened.studioId,id);
  assert.equal(reopened.studioRev,6);
  assert.ok(runStudioEdit(reopened,'undo'));
  rememberEdit(reopened,'midi',noop,noop);
  assert.equal(runStudioEdit(reopened,'redo'),false);
});
test('untrusted or oversized optional history cannot replace a good session',()=>{
  const {song}=createStudio('demo','piano');
  const doc=studioDocument(song);
  const step={domain:'midi',doc};
  for(const input of [null,Array(17).fill(step),[step,{domain:'midi',doc:{...doc,tracks:[]}}],
    [{domain:'run',doc}],[{domain:'midi',doc:{...doc,name:'x'.repeat(2097153)}}]]){
    loadCheckpoints(song,input);
    assert.equal(studioHistory(song).undo.length,0);
    assert.equal(song.studioRev,0);
  }
  for(let i=0;i<20;i++) rememberEdit(song,'midi',noop,noop,d=>d);
  assert.equal(saveCheckpoints(song,doc).length,16);
  rememberEdit(song,'cover',noop,noop);
  assert.equal(saveCheckpoints(song,doc),undefined);
});
test('vocal history reuses only embedded recordings and restores between MIDI actions',()=>{
  const {song} = createStudio('voice','keys');
  const studio = studioDocument(song);
  const audio={path:'D:/tmp/voice.wav',durationMs:5000,fileName:'voice.wav'};
  const state={v:2,tracks:[{kind:'audio',id:'a',audio},{kind:'voice',id:'v',name:'Lead'}]};
  const old=JSON.stringify(state);
  rememberEdit(song,'vocal',noop,noop,()=>old);
  assert.equal(saveCheckpoints(song,studio,[]),undefined);
  const steps=saveCheckpoints(song,studio,[{srcPath:audio.path,id:'testAsset'}]);
  assert.doesNotMatch(JSON.stringify(steps),/D:\/tmp/);
  const loaded=readStudio(studio).song;
  const singer={
    tracks:[{kind:'audio',audio:{asset:'testAsset',path:'restored.wav'}}],
    _snapshotNotes:()=>old, _restoreNotes:s=>{singer.snapshot=JSON.parse(s);},
    histRev:0,restoreRev:0,
  };
  loadCheckpoints(loaded,steps,singer);
  assert.ok(runStudioEdit(loaded,'undo'));
  assert.equal(singer.snapshot.tracks[0].audio.path,'restored.wav');
  assert.equal(singer.snapshot.tracks[1].name,'Lead');
  assert.equal(singer.restoreRev,1);
  assert.ok(runStudioEdit(loaded,'redo'));
  assert.equal(singer.restoreRev,2);
});
