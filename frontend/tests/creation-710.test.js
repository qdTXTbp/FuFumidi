import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareAiMidi } from '../src/core/ai_midi.js';
import { parseMidi } from '../src/core/midi.js';
import { measureMap, practiceRange } from '../src/core/measure_map.js';
import { noteWindow } from '../src/core/note_window.js';
import { lyricOnsets, parseTimedLyrics, planLyrics } from '../src/core/lyric_timing.js';
import { splitParts, orchestratedTracks } from '../src/core/orchestration.js';
import { songToMusicXMLTrack, buildFullScore } from '../src/core/musicxml_out.js';

const meta={aiGenerated:true,provider:'test',model:'demo',createdAt:'2026',promptHash:'demo'};
const make=(notes)=>prepareAiMidi({ok:true,meta,score:{bpm:90,tracks:[{name:'Keys',program:0,notes}]}});
const song={tpb:480,initialBpm:120,tempoMap:[{tick:0,us:500000},{tick:4320,us:400000}],totalTicks:7200,tracks:[{name:'Keys',notes:[
  {start:7,end:4400,midi:48,vel:55,ch:0},{start:7,end:485,midi:72,vel:85,ch:0}]}],
  sigMap:[{tick:0,num:4,den:4},{tick:3840,num:6,den:8}],
  baseSec:t=>t/960,secToTick:s=>s*960};

test('generated MIDI preserves timing, dynamics, attribution and program',()=>{
  const r=make([[480,240,64,100],[0,600,60,55]]);
  const parsed=parseMidi(r.bytes,{strict:true});
  assert.equal(r.count,2);
  assert.equal(r.min,60);
  assert.equal(r.max,64);
  assert.equal(parsed.tracks[0].program,0);
  assert.match(parsed.tracks[0].events[0].text,/AI generated .*demo/);
  assert.equal(parsed.tracks[0].events.find(x=>x.type==='tempo').us,666667);
  assert.deepEqual(parsed.tracks[0].notes.map(n=>[n.start,n.end,n.vel]),[[0,600,55],[480,720,100]]);
});
test('assistant rejects overlaps, broken chunks, missing end marker and extra bytes',()=>{
  for(const rows of [[],[[0,1,128,55]],[[0,480,60,90],[479,10,60,80]]]) assert.throws(()=>make(rows));
  const {bytes}=make([[0,480,60,90]]);
  const broken=bytes.slice();
  broken[broken.length-2]=1;
  for(const midi of [bytes.slice(0,-1),broken,Uint8Array.from([...bytes,1])])
    assert.throws(()=>prepareAiMidi({ok:true,meta,midi}));
});
test('equal pitches in different channels close independently',()=>{
  const body=[0,144,60,80,1,145,60,60,1,128,60,0,1,129,60,0,0,255,47,0];
  const midi=Uint8Array.from([77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,0,0,0,body.length,...body]);
  const r=prepareAiMidi({ok:true,meta,midi});
  assert.deepEqual(parseMidi(r.bytes).tracks[0].notes.map(n=>[n.ch,n.start,n.end]),[[0,0,2],[1,1,3]]);
  assert.deepEqual([...r.bytes.slice(-body.length)],body);
});
test('variable measures, mid-bar changes, practice clipping and held notes',()=>{
  const map=measureMap(song);
  assert.equal(map.at(3).start,5280);
  assert.equal(map.indexAt(5279),2);
  assert.equal(measureMap({...song,sigMap:[{tick:600,num:3,den:4}]}).at(0).end,600);
  assert.deepEqual(practiceRange(song,9000,5280),{start:5280,end:7200});
  assert.equal(practiceRange(song,8,9),null);
  const visible=[];
  noteWindow(song.tracks[0].notes)(2000,3000,n=>visible.push(n.midi));
  assert.deepEqual(visible,[48]);
});
test('single and full scores retain Verovio ids and source ticks across ties',()=>{
  const single=new Map();
  const xml=songToMusicXMLTrack(song,0,single);
  for(const score of [{xml,noteMap:single},buildFullScore(song)]){
    assert.ok(score.noteMap.size>=4);
    const bars = score.xml.split('<measure number="').slice(1);
    assert.match(bars[0], /<sound tempo="120"\/>/);
    assert.match(bars[2], /^3"[\s\S]*<offset sound="yes">480<\/offset><sound tempo="150"\/>/);
    assert.equal((score.xml.match(/<sound tempo=/g) || []).length, 2);
    assert.match(score.xml,/<beats>6<\/beats>/);
    for(const id of score.noteMap.keys()) assert.ok(score.xml.includes(' id="'+id+'"'));
    assert.ok([...score.noteMap.values()].some(n=>n.sourceTick===7));
    assert.ok([...score.noteMap.values()].some(n=>n.sourceEnd===4400));
  }
});
test('lyrics align once per onset and respect the next line boundary',()=>{
  const events=parseTimedLyrics('[offset:100]\n[00:00.100]甲乙\n[00:01.100]丙',song);
  const notes=[0,0,480,960].map(start=>({start,vel:80}));
  const {changes}=planLyrics(song,{events},lyricOnsets({notes}),'align');
  assert.deepEqual(changes.get(events[0]).map(n=>n.tick),[0,480]);
  assert.deepEqual(planLyrics(song,{events},[0,960],'align').skipped,[0]);
});
test('orchestration preserves the other track, avoids its channel and does not mutate notes',()=>{
  const s={...song,tracks:[...song.tracks,{program:0,ch:0,notes:[]}]};
  const plan=splitParts(s,0,60,[42,40]);
  const out=orchestratedTracks(s,0,plan);
  assert.equal(out[2],s.tracks[1]);
  assert.deepEqual(out.slice(0,2).map(t=>t.ch),[1,2]);
  assert.equal(s.tracks[0].notes.length,2);
  assert.equal(s.tracks[0].notes[0].ch,0);
});
