import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSong, encodeMidi, midiSongOptions, parseMidi } from '../src/core/midi.js';
import { defaultArrangeState, splitClip, duplicateClip, moveClip, resizeClip, setTrackFlags,
  focusRangeOfClip, writeArrangeToSong, readArrangeFromSong } from '../src/core/arrange.js';
import { arrangedMidiTracks } from '../src/core/arrange_midi.js';
import { Player } from '../src/core/player.js';

function fixture(opts = {}) {
  return buildSong(parseMidi(encodeMidi([
    { name:'Timing', notes:[], events:[
      { type:'key', tick:0, sf:2, mi:0 }, { type:'key', tick:900, sf:-3, mi:1 },
      { type:'copyright', tick:0, text:'原作者' }, { type:'marker', tick:600, text:'间奏' },
    ] },
    { name:'旋律', ch:1, notes:[
      { start:0, end:800, midi:61, vel:84 }, { start:960, end:1440, midi:65, vel:85 },
    ], ccs:[{ tick:0, cc:0, cv:8 }, { tick:0, cc:32, cv:3 }, { tick:200, cc:11, cv:75 }],
    events:[{ type:'program', tick:0, program:40 }, { type:'program', tick:900, program:42 },
      { type:'lyric', tick:0, text:'晨' }, { type:'lyric', tick:960, text:'风' }] },
    { name:'Bass', ch:2, notes:[{ start:240, end:800, midi:44, vel:90 }] },
  ], { division:480, tempoMap:[{tick:0,us:500000},{tick:880,us:420000}],
    sigMap:[{tick:0,num:4,den:4},{tick:880,num:6,den:8}], ...opts })));
}
const read = (song,state) => parseMidi(encodeMidi(arrangedMidiTracks(song,state),midiSongOptions(song)));
const lyrics = tr => tr.events.filter(e => e.type === 'lyric').map(e => [e.tick,e.text]);
const programs = tr => tr.events.filter(e => e.type === 'program').map(e => [e.tick,e.program,e.ch]);
const notes = tr => tr.notes.map(n => [n.start,n.end,n.midi,n.ch]);

test('编辑和编排保持 SMPTE、变速变拍、转调、版权及无音色轨，不在通道上注入钢琴', () => {
  const song = fixture({smpte:{fps:25,ticksPerFrame:40}});
  const data = encodeMidi(song.tracks,midiSongOptions(song));
  const parsed = parseMidi(data);
  assert.deepEqual(parsed.smpte,song.smpte);
  assert.equal(song.tracks[1].program,40);
  assert.equal(song.chanStateAt(1,960).program,42);
  assert.deepEqual(parsed,read(song,defaultArrangeState(song)));
  assert.deepEqual(parsed.tracks[0].events,song.tracks[0].events);
  assert.deepEqual(programs(parsed.tracks[2]),[]);
  const hex = Buffer.from(data).toString('hex');
  assert.match(hex,/b1000800b1200300c128/);
});

test('切分保留跨边界的长音，交界处的事件只输出一次，分段 ID 互异', () => {
  const song = fixture(), state = defaultArrangeState(song);
  const split = splitClip(state,'clip-2',480);
  assert.equal(new Set(split.clips.map(c => c.id)).size,3);
  assert.deepEqual(read(song,split),read(song,state));
  assert.deepEqual(read(song,splitClip(state,'clip-2',960)),read(song,state));
});

test('跨轨后的源音符、音色、歌词与焦点随片段，保留参考音频与静音', () => {
  const song = fixture();
  const state = moveClip(defaultArrangeState(song),'clip-2',{trackId:'t2',startTick:480});
  state.clips.find(c => c.id === 'clip-3').muted = true;
  song.arrange = {audio:{name:'reference.wav'}};
  writeArrangeToSong(song,state);
  const saved = readArrangeFromSong(song);
  assert.deepEqual(saved,state);
  assert.equal(song.arrange.audio.name,'reference.wav');
  assert.equal(focusRangeOfClip(saved.clips.find(c => c.id === 'clip-2')).trackId,'t1');
  const {tracks} = read(song,saved);
  assert.deepEqual(notes(tracks[1]),[]);
  assert.deepEqual(notes(tracks[2]),[[480,1280,61,1],[1440,1920,65,1]]);
  assert.deepEqual(programs(tracks[2]),[[480,40,1],[1380,42,1]]);
  assert.deepEqual(lyrics(tracks[2]),[[480,'晨'],[1440,'风']]);
  const player = new Player({ctx:{currentTime:0}});
  player.load(song);
  assert.deepEqual(player.events.map(e => [e.start,e.end,e.midi,e.ch]),notes(tracks[2]));
  assert.deepEqual(player.events.map(e => e.prog),[40,42]);
});

test('裁剪移位继承最后的音色与控制器值，不重复之前的歌词', () => {
  const song = fixture();
  const state = moveClip(resizeClip(defaultArrangeState(song),'clip-2','start',960),'clip-2',{startTick:120});
  const tr = read(song,state).tracks[1];
  assert.deepEqual(programs(tr),[[120,42,1]]);
  assert.deepEqual(lyrics(tr),[[120,'风']]);
  assert.deepEqual(tr.ccs.map(e=>[e.tick,e.cc,e.cv]),[[120,0,8],[120,32,3],[120,11,75]]);
});

test('同键重叠重触发先关后开，独奏只输出目标轨，源轨不变', () => {
  const song = fixture();
  const original = JSON.stringify(song.tracks);
  let state = setTrackFlags(defaultArrangeState(song),'t1',{solo:true});
  state = duplicateClip(state,'clip-2',{startTick:480});
  const {tracks} = read(song,state);
  assert.deepEqual(notes(tracks[1]),[[0,480,61,1],[480,1280,61,1],[960,1440,65,1],[1440,1920,65,1]]);
  assert.deepEqual(notes(tracks[2]),[]);
  assert.equal(JSON.stringify(song.tracks),original);
});

test('超过 16 条音轨的文件不会按通道数截断', () => {
  const song = fixture();
  song.tracks.push(...Array.from({length:16},()=>song.tracks[2]));
  const state = defaultArrangeState(song);
  assert.equal(state.tracks.length,18);
  assert.deepEqual(notes(read(song,state).tracks.at(-1)),[[240,800,44,2]]);
});
