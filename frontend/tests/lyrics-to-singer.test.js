import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createPinia, setActivePinia } from 'pinia';
import { buildSong } from '../src/core/midi.js';
import { canExtendLyric } from '../src/core/openutau_lyrics.js';
import { phraseClock } from '../src/core/tempo_clock.js';
import { collectLyrics, selectionForSinger } from '../src/core/lyrics_lane.js';
import { sendLyricsToSinger, takeLyricFocus } from '../src/core/lyrics_to_singer.js';

// Bundle the production TypeScript store. Test selection, undo/redo, clock
// adoption and source preservation together, without a renderer or a bank.
const dir = new URL('../.tmp/',import.meta.url);
const bundle = new URL('lyrics-to-singer-' + process.pid + '.mjs',dir);
let useSingerStore, singer;
before(async () => {
  globalThis.localStorage = {getItem:() => null};
  globalThis.window = {localStorage};
  mkdirSync(dir,{recursive:true});
  await build({entryPoints:[fileURLToPath(new URL('../src/stores/singer.ts',import.meta.url))],
    outfile:fileURLToPath(bundle),bundle:true,format:'esm',platform:'node',external:['pinia','vue'],logLevel:'silent'});
  ({useSingerStore} = await import(bundle.href));
});
after(() => { try {unlinkSync(bundle);} catch {} });
beforeEach(() => {
  setActivePinia(createPinia());
  singer = useSingerStore();
  singer.activeTrackId = singer.tracks[0].id;
});
const n = (start,end,midi=60,extra={}) => ({start,end,midi,vel:92,...extra});
const row = (tick,text,endTick) => ({tick,text,endTick});
function source(notes, extra={}) {
  return buildSong({format:1,ticksPerBeat:480,...extra,tracks:[
    {ch:9,notes:[n(0,100,36)],events:[]},
    {ch:0,name:'Lead',notes,events:[
      {tick:0,type:'tempo',us:500000},{tick:480,type:'tempo',us:1000000},
      {tick:0,type:'sig',num:3,den:4},{tick:240,type:'lyric',text:'原词'},
    ]},
  ]});
}
const send = (song,selectedRows,range) => sendLyricsToSinger(singer,{song,selectedRows,melodyIndex:1,range});
const lyrics = () => singer.activeTrack.notes.map(n => n.lyric);

test('creates one new editable DiffSinger track, no render, one undo even with tempo and meter changes', () => {
  const song = source([n(0,480),n(480,960),n(960,1440)]);
  const original = JSON.stringify(song), originalId = singer.activeTrackId;
  const rows = [row(960,'吧'),row(0,'啊')];
  const result = send(song,rows);
  assert.equal(result.ok,true);
  assert.deepEqual(lyrics(),['啊','+','吧']);
  assert.equal(result.extensions,1);
  assert.equal(result.noteCount,3);
  assert.equal(singer.tracks.length,2);
  assert.equal(singer.activeTrack.engine,'diffsinger');
  assert.equal(singer.activeTrack.singer,'');
  assert.equal(singer.renderableTracks.length,0);
  assert.equal(singer.activeTrackId,result.trackId);
  assert.equal(singer.selectedId,singer.activeTrack.notes[0].id);
  assert.equal(takeLyricFocus(singer.activeTrack).id,singer.selectedId);
  assert.equal(takeLyricFocus(singer.activeTrack),null);
  assert.equal(singer.bpm,120);
  assert.deepEqual(singer.tempoMap,[{beat:0,bpm:120},{beat:1,bpm:60}]);
  assert.deepEqual(singer.sigMap,[{beat:0,num:3,den:4}]);
  assert.deepEqual(rows.map(r=>r.tick),[960,0]);
  assert.equal(JSON.stringify(song),original);
  singer.undo();
  assert.equal(singer.tracks.length,1);
  assert.equal(singer.activeTrackId,originalId);
  assert.deepEqual(singer.tempoMap,[]);
  assert.equal(singer.canUndo,false);
  singer.redo();
  assert.deepEqual(lyrics(),['啊','+','吧']);
  assert.equal(singer.activeTrackId,result.trackId);
  assert.equal(JSON.stringify(song),original);
});

test('adds to a populated project in real time without changing its clock or replacing existing notes', () => {
  const song = source([n(0,480),n(480,960),n(960,1440)]);
  singer.bpm=90; singer.tempoMap=[{beat:1,bpm:75}];
  singer.activeTrack.notes=[{id:'existing',lyric:'a',pitch:60,startBeat:2,durBeat:1}];
  const original = JSON.stringify(singer.activeTrack);
  assert.equal(send(song,[row(0,'好')]).ok,true);
  const clock = phraseClock(singer.bpm,singer.tempoMap);
  assert.equal(singer.bpm,90);
  assert.equal(JSON.stringify(singer.tracks[0]),original);
  for (const [i,note] of singer.activeTrack.notes.entries()) {
    assert.ok(Math.abs(clock(note.startBeat)-song.baseSec(i*480))<1e-8);
    assert.ok(Math.abs(clock(note.startBeat+note.durBeat)-song.baseSec((i+1)*480))<1e-8);
    if (i) assert.ok(canExtendLyric(singer.activeTrack.notes,note));
  }
  singer.undo();
  assert.equal(singer.activeTrack.notes[0].lyric,'a');
});

test('lane hand-off preserves an attached studio clock and stops before unchecked LRC rows', () => {
  const song=source([n(0,3840),n(3840,7680),n(7680,11520)],{ticksPerBeat:3840});
  song.tracks[1].events=[row(0,'唱'),row(3841,'略'),row(7680,'尾')].map(r=>({...r,type:'lyric'}));
  const rows=collectLyrics(song);
  const chosen=selectionForSinger(rows,new Set([rows[0].ev,rows[2].ev]));
  singer.studio={song:{studioId:'studio'},savedRev:0};
  singer.bpm=80;
  const result=sendLyricsToSinger(singer,{song,melodyIndex:1,...chosen});
  assert.equal(result.ok,true);
  assert.deepEqual(lyrics(),['唱','尾']);
  assert.equal(singer.bpm,80);
  assert.deepEqual(singer.tempoMap,[]);
  assert.ok(Math.abs(singer.activeTrack.notes[0].durBeat*60/80-song.baseSec(3840))<1e-9);
});

test('simultaneous translations ask for one line and allow hand-off from the same reactive studio', () => {
  const song=source([n(0,480)]);
  song.studioId='studio';
  singer.studio={song,savedRev:0};
  assert.ok(send(song,[row(0,'好'),row(0,'fine')]).error.includes('同一时间'));
  assert.equal(singer.canUndo,false);
  assert.ok(send(song,[row(0,'好')]).ok);
  assert.deepEqual(lyrics(),['好']);
  singer.undo();
  assert.equal(singer.tracks.length,1);
});

test('respects half-open range, gaps in row selection, muted notes, chord and overlapping note boundaries', () => {
  const song = source([n(0,500),n(240,570,65),n(240,420,70,{muted:true}),n(240,480,72,{vel:0}),
    n(240,480,90,{ch:9}),n(480,1020),n(960,1670),n(1440,1920)]);
  const rows = [row(0,'不选'),row(240,'选',480),row(960,'定'),row(1440,'不选')];
  assert.ok(send(song,rows,{startTick:240,endTick:1440}).ok);
  assert.deepEqual(lyrics(),['选','定']);
  assert.deepEqual(singer.activeTrack.notes.map(n=>[n.pitch,n.startBeat,n.durBeat]),[[65,.5,.5],[60,2,1]]);
});

test('more syllables split a held note within row boundaries, preserving exact start and end', () => {
  const song = source([n(1,961),n(961,1441)]);
  const result = send(song,[row(1,'小，节。'),row(480,'线'),row(961,'尾')]);
  assert.equal(result.splitCount,1);
  assert.deepEqual(lyrics(),['小','节','线','尾']);
  const notes = singer.activeTrack.notes;
  assert.equal(notes[0].startBeat,1/480);
  assert.equal(notes[2].startBeat,1);
  for (let i=1;i<notes.length;i++) assert.ok(Math.abs(notes[i-1].startBeat+notes[i-1].durBeat-notes[i].startBeat)<1e-8);
});

test('keeps explicit + variants, breath and rest, joins only short articulation gaps, skips an instrumental tail', () => {
  const song = source([n(0,455),n(480,960),n(960,1440),n(1440,1920),n(1920,2400),n(2400,2880),n(4800,5280)]);
  assert.ok(send(song,[row(0,'la'),row(480,'+~ +* AP SP きゃ')]).ok);
  assert.deepEqual(lyrics(),['la','+~','+*','AP','SP','きゃ']);
  assert.equal(singer.activeTrack.language,'ja');
  assert.equal(singer.activeTrack.notes[0].durBeat,1);
});

test('handles millisecond LRC rounding and absent PPQ tempo by retaining elapsed time for SMPTE', () => {
  const song = source([n(3840,7680),n(7680,11520)],{ticksPerBeat:3840});
  assert.ok(send(song,[row(3841,'HAPPY'),row(7680,'SPRING')]).ok);
  assert.deepEqual(lyrics(),['HAPPY','SPRING']);
  assert.equal(singer.activeTrack.notes[0].startBeat,1);
  const smpte=source([n(1000,1500)],{smpte:{fps:25,ticksPerFrame:40}});
  assert.ok(send(smpte,[row(1000,'la')]).ok);
  const note=singer.activeTrack.notes[0], clock=phraseClock(singer.bpm,singer.tempoMap);
  assert.ok(Math.abs(clock(note.startBeat)-1)<1e-8);
  assert.ok(Math.abs(clock(note.startBeat+note.durBeat)-1.5)<1e-8);
});

test('rejects incomplete transfers before mutating the store or its undo stack', () => {
  const song=source([n(0,240),n(960,976)]);
  const snapshot=JSON.stringify(singer.tracks);
  for (const result of [
    send(song,[]), send(song,[row(0,'，')]), send(song,[row(0,'+')]),
    send(song,[row(0,'啊'),row(960,'+')]),send(song,[row(960,'太密')]),
    send(song,[row(0,'啊'),row(480,'无',720)]),
    sendLyricsToSinger(singer,{song,selectedRows:[row(0,'啊')],melodyIndex:0}),
    send({...song,studioId:'stale'},[row(0,'啊')]),
  ]) {
    assert.equal(result.ok,false);
    assert.ok(result.error);
  }
  assert.equal(JSON.stringify(singer.tracks),snapshot);
  assert.equal(singer.canUndo,false);
});
