import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { encodeImportedScore, parseMusicXMLToSong } from '../src/core/musicxml.js';
import { songToMusicXML, songToMusicXMLTrack } from '../src/core/musicxml_out.js';
import { buildSong, parseMidi } from '../src/core/midi.js';

// 与浏览器相同的 XML DOM 接口；只给此测试文件的 Node 进程提供解析器。
const original = globalThis.DOMParser;
globalThis.DOMParser = DOMParser;
after(() => {
  if (original) globalThis.DOMParser = original;
  else delete globalThis.DOMParser;
});

const read = xml => parseMusicXMLToSong(xml, 'roundtrip.mid');
const track = (events, extra = {}) => ({
  name:'Violin & Piano', ch:4, program:40, events:[],
  notes:events.map(([start,end,midi]) => ({start,end,midi,vel:80})), ...extra,
});
const positions = tr => tr.notes.map(n => [n.start,n.end,n.midi])
  .sort((a,b) => a[0]-b[0] || a[2]-b[2] || a[1]-b[1]);

// 按 ViewScore.vue 的实际导入路径再写成 MIDI 并回读，覆盖最低 PPQ 等约束。
function viaMidi(song) {
  return buildSong(parseMidi(encodeImportedScore(song)));
}

test('单轨和总谱回读保留和弦、拆分时值、C0、变拍延音与小节内变速', () => {
  const lead = track([[0,600,60], [0,600,67], [1200,2400,64], [2400,2880,12]]);
  const song = {
    tpb:480, tracks:[lead],
    sigMap:[{tick:0,num:4,den:4}, {tick:1920,num:6,den:8}],
    tempoMap:[{tick:0,us:500000}, {tick:480,us:400000}, {tick:1920,us:600000}],
  };
  for (const xml of [songToMusicXML(song), songToMusicXMLTrack(song,0)]) {
    const imported = read(xml);
    for (const result of [imported, viaMidi(imported)]) {
      assert.deepEqual(positions(result.tracks[0]), positions(lead));
      assert.equal(result.tracks[0].name, lead.name);
      assert.deepEqual(result.sigMap, song.sigMap);
      assert.deepEqual(result.tempoMap.map(({tick,us}) => ({tick,us})), song.tempoMap);
    }
  }
});

test('总谱分轨音色与通道跟随 score-part 的 id，变拍及速度事件不重复', () => {
  const tracks = [track([[0,2400,60]]),track([[1920,2400,43]], {name:'Cello',ch:12,program:42})];
  const xml = songToMusicXML({tpb:480,tracks,sigMap:[{tick:0,num:4,den:4},{tick:1920,num:3,den:4}]});
  const result = read(xml);
  for (const current of [result, viaMidi(result)]) {
    for (const [i,tr] of current.tracks.entries()) {
      const src = tracks[i];
      assert.deepEqual([tr.name,tr.ch,tr.program], [src.name,src.ch,src.program]);
      assert.equal(current.chanStateAt(src.ch,0).program,src.program);
      assert.deepEqual(positions(tr), positions(src));
    }
  }
  assert.equal(result.tracks.flatMap(t => t.events).filter(e => e.type === 'sig').length, 2);
  assert.equal(result.tracks.flatMap(t => t.events).filter(e => e.type === 'tempo').length, 1);
});

test('相邻同音三连音独立起奏，跨三小节的延音与同音高第二声部互不覆盖', () => {
  const lead = track([[0,5760,69],[0,160,69],[160,320,69],[320,480,69],[5760,6240,69]]);
  const song = {tpb:480,tracks:[lead]};
  for (const xml of [songToMusicXML(song),songToMusicXMLTrack(song,0)]) {
    const result = read(xml);
    assert.deepEqual(positions(result.tracks[0]),positions(lead));
    assert.deepEqual(positions(read(songToMusicXML(result)).tracks[0]),positions(lead));
  }
});

test('外部谱变 divisions、移调乐器、短声部 backup 及仅有 tied 的跨小节持续音', () => {
  const result = read('<score-partwise><part id="P1"><measure>'
    + '<attributes><divisions>4</divisions><transpose><chromatic>-2</chromatic></transpose></attributes>'
    + '<note><pitch><step>D</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice>'
    + '<notations><tied type="start"/></notations></note>'
    + '<backup><duration>16</duration></backup><forward><duration>4</duration></forward>'
    + '<note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice></note>'
    + '</measure><measure><attributes><divisions>6</divisions></attributes>'
    + '<direction><offset>3</offset><sound tempo="150"/></direction>'
    + '<note><pitch><step>D</step><octave>4</octave></pitch><duration>6</duration><voice>1</voice>'
    + '<notations><tied type="stop"/></notations></note></measure></part></score-partwise>');
  for (const song of [result, viaMidi(result)]) {
    const beat = song.tpb;
    assert.ok(beat >= 24);
    assert.deepEqual(positions(song.tracks[0]), [[0,5*beat,60],[beat,2*beat,65]]);
    assert.equal(song.tempoMap[1].tick,4.5*beat);
    assert.equal(song.tempoMap[1].us,400000);
  }
});

test('单轨回读保留零升降号的小调及原音符的歌词，拆分延音不重复挂词', () => {
  const lead = track([[0,600,69],[600,960,69],[960,1440,72],[1440,1920,76]], {
    events:[{tick:0,type:'lyric',text:'咏 & 叹'}],
  });
  const song = read(songToMusicXMLTrack({tpb:480,tracks:[lead]},0));
  for (const imported of [song, viaMidi(song)]) {
    assert.deepEqual(imported.keySig, {sf:0,mi:1});
    const lyrics = imported.tracks[0].events.filter(e=>e.type==='lyric').map(({type,tick,text})=>({type,tick,text}));
    assert.deepEqual(lyrics, lead.events);
    assert.deepEqual(positions(imported.tracks[0]), positions(lead));
  }
});

test('总谱与分谱保留原调、音色和起始歌词，不重复和弦、跨小节延音或其他声部的歌词', () => {
  const lead = track([[0,480,60],[0,480,64],[1440,2400,69],[2880,3360,67]], {events:[
    {type:'lyric',tick:0,text:'声 & 乐'},
    {type:'lyric',tick:540,text:'无匹配音符'},
    {type:'lyric',tick:1440,text:'<风>'},
    {type:'lyric',tick:2880,text:'起'},
  ]});
  const bass = track([[480,960,43],[1440,1920,45]], {name:'Bass',ch:12,program:42});
  const song = { tpb:480, tracks:[lead,bass], keySig:{sf:-2,mi:1}, tempoMap:[{tick:0,us:506041}] };
  const original = structuredClone(song);
  const lyrics = tr => tr.events.filter(e=>e.type==='lyric').map(e=>[e.tick,e.text]);
  for (const xml of [songToMusicXML(song),songToMusicXMLTrack(song,0)]) {
    for (const result of [read(xml),viaMidi(read(xml))]) {
      assert.deepEqual(result.keySig,song.keySig);
      assert.equal(result.tempoMap[0].us,506041);
      assert.deepEqual(lyrics(result.tracks[0]),[[0,'声 & 乐'],[1440,'<风>'],[2880,'起']]);
      assert.deepEqual(positions(result.tracks[0]),positions(lead));
      assert.deepEqual([result.tracks[0].ch,result.tracks[0].program],[4,40]);
      if (result.tracks[1]) assert.deepEqual(lyrics(result.tracks[1]),[]);
    }
  }
  const other = read(songToMusicXMLTrack(song,1)).tracks[0];
  assert.deepEqual(lyrics(other),[]);
  assert.deepEqual([other.ch,other.program],[12,42]);
  assert.deepEqual(song,original);
});

test('独立歌词轨只分配给首个旋律声部，空轨和鼓轨不抢词', () => {
  const vocals = track([], {events:[{type:'lyric',tick:0,text:'歌'}]});
  const drums = track([[0,120,42]], {ch:9,isDrum:true});
  const song = {tpb:480,tracks:[vocals,drums,track([[0,480,67]]),track([[0,480,43]])]};
  const parsed = read(songToMusicXML(song));
  assert.deepEqual(parsed.tracks.map(t=>t.events.filter(e=>e.type==='lyric').map(e=>e.text)),[[],['歌'],[]]);
});

test('打击乐总谱和分谱保留每个鼓件、叠击、非标准键及跨小节延音', () => {
  const hits = [[0,120,36],[0,120,42],[480,720,38],[1440,2400,49],[2400,2520,81],[2640,2760,23]];
  const drum = track(hits,{ch:9,isDrum:true, name:'Drums'});
  const song = {tpb:480,tracks:[track([[0,480,63]]),drum]};
  const noteMap = new Map();
  const xml = songToMusicXML(song);
  const solo = songToMusicXMLTrack(song,1,noteMap);
  assert.ok(noteMap.size > hits.length);
  for (const note of noteMap.values()) assert.equal(note.track,1);
  for (const [source,index] of [[xml,1],[solo,0]]) {
    assert.match(source,/<sign>percussion<\/sign>/);
    assert.match(source,/<midi-unpitched>37<\/midi-unpitched>/);
    assert.match(source,/<notehead>x<\/notehead>/);
    const parsed = read(source);
    const d = parsed.tracks[index];
    assert.equal(d.isDrum,true);
    assert.equal(d.ch,9);
    const rows = tr => tr.notes.map(n=>[n.start,n.end,n.midi]).sort((a,b)=>a[0]-b[0]||a[2]-b[2]);
    assert.deepEqual(rows(d),hits);
    const exported = buildSong(parseMidi(encodeImportedScore(parsed))).tracks.find(t=>t.isDrum);
    assert.deepEqual(rows(exported),hits);
  }
  assert.doesNotMatch(solo,/<pitch>|<accidental>|<key>/);
  const missing = read(solo.replace(/<instrument id="P1-I37"/, '<instrument id="P1-bad"'));
  assert.ok(missing.importWarnings.includes('unpitched'));
  assert.equal(missing.tracks[0].notes.length,hits.length - 1);
});

test('MusicXML 双谱表交叉手导入曲库再读回，手的标注不会变成歌词、文字或播放事件', async () => {
  const { pianoLayout } = await import('../src/core/piano-staff.js');
  const { encodeMidi } = await import('../src/core/midi.js');
  const tr = track([[0,480,48],[0,480,72],[480,960,55],[480,960,67]]);
  const layout = {mode:'both',staff:new Uint8Array([1,2,2,1])};
  const xml = songToMusicXMLTrack({tpb:480,tracks:[tr]},0,null,layout);
  const original = read(xml);
  const round = viaMidi(original);
  const picked = round.tracks.find(t => t.notes.length);
  const hands = pianoLayout(picked);
  assert.equal(hands.mode,'both');
  assert.deepEqual(picked.notes.map((n,i)=>[n.midi,hands.staff[i]]).sort((a,b)=>a[0]-b[0]),[[48,1],[55,2],[67,1],[72,2]]);
  assert.equal(picked.events.some(e => e.type === 'text' || e.type === 'lyric'),false);
  const standard = parseMidi(encodeMidi([picked], { division:round.tpb }));
  assert.equal(standard.tracks.flatMap(t=>t.notes).some(n=>n.staff),false);
  assert.deepEqual(positions(picked),positions(original.tracks.find(t=>t.notes.length)));
});
