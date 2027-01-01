// MIDI 歌曲 → MusicXML（单轨 / 多轨），供 Verovio 渲染与 MusicXML 导出使用。
// 从 v2.1.0 renderer/FuFumidi.html 抽取，行为保持一致。

import { scoreMeasureMap } from './measure_map.js';
import { percussionInstruments, percussionNote } from './percussion.js';

function meterChange(bar) {
  if (!bar.index || !bar.change) return '';
  return '<attributes><time><beats>' + bar.num + '</beats><beat-type>' + bar.den + '</beat-type></time></attributes>\n';
}

function escXml(x) {
  return String(x).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const sharpNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const flatNames = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export function midiToPitch(m, fifths = 0) {
  const names = fifths < 0 ? flatNames : sharpNames;
  const pc = ((m % 12) + 12) % 12;
  const oct = Math.floor(m / 12) - 1;
  const n = names[pc];
  return { step: n[0], alter: n.length > 1 ? Math.sign(fifths || 1) : 0, octave: oct };
}

/** 导出 MusicXML 前把起止量化到 1/16 拍网格：演奏 MIDI 的微小时值不适合直接当记谱时值。
 * 只影响导出的 MusicXML，不改应用内的音符/播放。 */
function quantizeForNotation(song, tidy = false) {
  const tpb = song.tpb || 480;
  const grid = Math.max(1, tpb / 16);
  const snap = tick => Math.round(Math.round(tick / grid) * grid);
  // Optional performance cleanup: move an attack or release only if close
  // to a sixteenth. Preserve short notes, triplets, source ticks and playback.
  const align = tick => {
    if (!tidy) return snap(tick);
    const nearest = Math.round(Math.round(tick * 4 / tpb) * tpb / 4);
    return Math.abs(tick-nearest) <= tpb * 0.07 ? nearest : snap(tick);
  };
  const tracks = (song.tracks || []).map((tr) => ({
    ...tr,
    notes: (tr.notes || []).map((n) => {
      let start = Math.max(0, align(n.start || 0));
      let end = align(n.end || start);
      if (end <= start) {
        start = Math.max(0,snap(n.start || 0));
        end = Math.max(snap(start + grid),snap(n.end || start));
      }
      return { ...n, start, end, velocity: n.velocity ?? n.vel, sourceTick: n.start, sourceEnd: n.end };
    }),
  }));
  return { ...song, tracks };
}

export function musicXmlType(duration, tpb) {
  const q = duration / Math.max(1, tpb);
  if (q >= 5) return { type: 'whole', dot: true };
  if (q >= 3.5) return { type: 'whole', dot: false };
  if (q >= 2.8) return { type: 'half', dot: true };
  if (q >= 1.75) return { type: 'half', dot: false };
  if (q >= 1.4) return { type: 'quarter', dot: true };
  if (q >= 0.875) return { type: 'quarter', dot: false };
  if (q >= 0.7) return { type: 'eighth', dot: true };
  if (q >= 0.4375) return { type: 'eighth', dot: false };
  if (q >= 0.35) return { type: '16th', dot: true };
  if (q >= 0.21875) return { type: '16th', dot: false };
  if (q >= 0.15625) return { type: '32nd', dot: true };
  if (q >= 0.109375) return { type: '32nd', dot: false };
  return { type: '64th', dot: false };
}

/** 按小节线把**一个**音符切成片段（F-07）。
 *
 *  跨小节的长音不能只写成一个 <note>：MusicXML 的 <duration> 超过本小节长度时，
 *  Verovio 会把这一小节撑破或把音符丢掉，谱面上只剩起始小节。正确写法是每小节一个
 *  分片、相邻分片之间用 <tie>/<tied> 连接（见两条生成路径里的 tieXml / notationXml）。
 *
 *  返回的每个片段带 bar（从 0 开始）、start/end、tieStart/tieStop：
 *  - tieStart = 后面还有分片 → 本片段末尾起连音线
 *  - tieStop  = 前面已有分片 → 本片段开头收连音线
 *  恰好落在小节线上的音符只属于前一小节（end 用 end-1 判最后一小节）。
 */
export function splitNoteAtBarlines(note, barLen) {
  const map = barLen?.indexAt ? barLen : null;
  const len = map ? 1 : Math.max(1, Math.round(Number(barLen) || 0));
  const start = Math.max(0, Math.round(Number(note && note.start) || 0));
  const endRaw = Number(note && note.end);
  const end = Math.max(start + 1, Math.round(Number.isFinite(endRaw) ? endRaw : start + 1));
  const firstBar = map ? map.indexAt(start) : Math.floor(start / len);
  const lastBar = map ? map.indexAt(end - 1) : Math.floor((end - 1) / len);
  const pieces = [];
  for (let b = firstBar; b <= lastBar; b++) {
    const bar = map?.at(b);
    const s = Math.max(start, bar?.start ?? b * len);
    const e = Math.min(end, bar?.end ?? (b + 1) * len);
    if (e > s) pieces.push({ bar: b, start: s, end: e, tieStart: false, tieStop: false });
  }
  if (!pieces.length) pieces.push({ bar: firstBar, start, end, tieStart: false, tieStop: false });
  for (let i = 0; i < pieces.length; i++) {
    pieces[i].index = i;
    pieces[i].count = pieces.length;
    pieces[i].tieStop = i > 0;
    pieces[i].tieStart = i < pieces.length - 1;
  }
  return pieces;
}

// Verovio 用谱面时值而非 <duration> 还原节奏。相当于五个 64 分音符的
// 持续音必须写成 16 分音符连到 64 分音符，休止同样需要拆分。
const notationUnits = [96, 64, 48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];
function durationPieces(start, end, tpb) {
  const parts = [];
  let units = Math.max(1, Math.round((end - start) * 16 / tpb));
  while (start < end) {
    const size = notationUnits.find(value => value <= units);
    units -= size;
    const next = units ? Math.max(start + 1, end - Math.round(units * tpb / 16)) : end;
    parts.push({ start, end: next });
    start = next;
  }
  return parts;
}

// 只在同声部、同小节内识别完整一拍的八分三连音。依据 MIDI 原始边界，
// 避免把普通的附点/切分节奏或三个相近的演奏时值猜成三连音。
function restoreTriplets(groups, measures, tpb) {
  const candidates = new Map();
  for (const g of groups) {
    if (g.start % tpb === 0) candidates.set(g.voice, []);
    const run = candidates.get(g.voice);
    if (!run) continue;
    const beat = run[0]?.start ?? g.start;
    const start = beat + Math.round(run.length * tpb / 3);
    const end = beat + Math.round((run.length + 1) * tpb / 3);
    if (!g.notes.every(n => n.sourceTick === start && n.sourceEnd === end)) {
      candidates.delete(g.voice);
      continue;
    }
    run.push(g);
    if (run.length === 3) {
      candidates.delete(g.voice);
      if (measures.indexAt(beat) !== measures.indexAt(end - 1)) continue;
      run.forEach((group, i) => {
        group.triplet = i + 1;
        for (const n of group.notes) {
          n.start = n.sourceTick;
          n.end = n.sourceEnd;
        }
      });
    }
  }
}

// 只给同一个 MIDI 事件的分片加延音线，首尾相接的独立同音必须重新起音。
function notationSegments(notes, measures, tpb) {
  const byBar = new Map();
  const { groups } = voiceGroupsOf(notes);
  restoreTriplets(groups, measures, tpb);
  for (const group of groups) for (const note of group.notes) {
    for (const bar of splitNoteAtBarlines(note, measures)) {
      const parts = group.triplet ? [bar] : durationPieces(bar.start, bar.end, tpb);
      for (const { start, end } of parts) {
        if (!byBar.has(bar.bar)) byBar.set(bar.bar, []);
        byBar.get(bar.bar).push({
          start, end, note, voice: group.voice, triplet: group.triplet,
          first: start === note.start, last: end === note.end,
          tieStop: start > note.start, tieStart: end < note.end,
        });
      }
    }
  }
  // 一个和弦的所有音先写第一片，再写第二片，否则会把和声写成琶音。
  for (const row of byBar.values()) row.sort((a,b) => a.start - b.start || b.end - a.end || a.note.midi - b.note.midi);
  return byBar;
}

function typeXml(duration, tpb, triplet, accidental = '') {
  if (triplet) return '<type>eighth</type>' + accidental + '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
  const { type, dot } = musicXmlType(duration, tpb);
  return '<type>' + type + '</type>' + (dot ? '<dot/>' : '') + accidental;
}

function tupletXml(seg, chord) {
  if (chord) return '';
  if (seg.triplet === 1) return '<tuplet type="start"/>';
  if (seg.triplet === 3) return '<tuplet type="stop"/>';
  return '';
}

export function inferKeyFifths(notes) {
  const MAJOR = [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88];
  const MINOR = [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];
  const hist = new Array(12).fill(0);
  for (const n of (notes || [])) hist[((n.midi % 12) + 12) % 12]++;
  let best = null;
  for (let i = 0; i < 12; i++) {
    for (const pair of [[MAJOR, 'major'], [MINOR, 'minor']]) {
      const prof = pair[0], mode = pair[1];
      let sc = 0;
      for (let j = 0; j < 12; j++) sc += hist[(i + j) % 12] * prof[j];
      if (!best || sc > best.score) best = { score: sc, pc: i, mode };
    }
  }
  const F = [0,7,2,-3,4,-1,6,1,-4,3,-2,5];
  // 小调与上方小三度的关系大调共用调号。
  return { fifths: F[(best.pc + (best.mode === 'minor' ? 3 : 0)) % 12], mode: best.mode };
}

export function velocityDynTag(v) {
  v = Number(v) || 80;
  if (v >= 120) return 'fff';
  if (v >= 108) return 'ff';
  if (v >= 96) return 'f';
  if (v >= 88) return 'mf';
  if (v >= 76) return 'mp';
  if (v >= 58) return 'p';
  if (v >= 40) return 'pp';
  return 'ppp';
}

// Put playback changes on one part only. Offsets here use the divisions
// declared at the start of the score, so a ramp need not split held notes.
function tempoChanges(song, measures) {
  const rows = new Map();
  for (const e of song.tempoMap || []) {
    if (!Number.isSafeInteger(e.tick) || e.tick <= 0 || !Number.isFinite(e.us) || e.us <= 0) continue;
    const bar = measures.indexAt(e.tick);
    if (bar >= measures.count) continue;
    const offset = e.tick - measures.at(bar).start;
    const tempo = Number((60e6/e.us).toFixed(6));
    // Bare <sound> changes disappear in Verovio. Use a direction with a
    // playback offset; do not print a pile of numbers for a tempo ramp.
    const sign = metronomeXml(measures.at(bar), tempo);
    const display = offset || rows.has(bar) ? sign.replace('<metronome>', '<metronome print-object="no">') : sign;
    const tag = '<direction placement="above"><direction-type>' + display + '</direction-type>'
      + (offset ? '<offset sound="yes">' + offset + '</offset>' : '')
      + '<sound tempo="' + tempo + '"/></direction>';
    if (!rows.has(bar)) rows.set(bar,[]);
    rows.get(bar).push(tag+'\n');
  }
  return bar => rows.get(bar)?.join('') || '';
}

export function bpmOfSong(song) {
  try {
    if (song && song.tempoMap && song.tempoMap[0]) return Math.round(60000000 / song.tempoMap[0].us);
    if (song && song.initialBpm) return Math.round(song.initialBpm);
  } catch (e) {}
  return 120;
}

/** 速度记号的 MusicXML 片段：x/8（3/8、6/8、9/8、12/8）按**附点四分**记（谱面惯例），
 *  其它拍号按四分音符。★ per-minute 必须与 beat-unit 成对换算：附点四分 = 60 ⇔ 四分音符 90
 *  —— MIDI 的 set_tempo 永远是四分音符，所以这里换算的是**记号写法**，不是速度本身。
 *  这样重新渲出来的谱面记号与原始谱面一致（用户 2026-10-18：转谱的速度记号不对）。 */
export function metronomeXml(sig, bpmQuarter) {
  const num = (sig && sig.num) || 4, den = (sig && sig.den) || 4;
  const compound = den === 8 && (num === 3 || num === 6 || num === 9 || num === 12);
  const bpm = Math.max(1, Math.round(bpmQuarter || 120));
  const per = compound ? Math.max(1, Math.round(bpm / 1.5)) : bpm;
  return '<metronome><beat-unit>quarter</beat-unit>' + (compound ? '<beat-unit-dot/>' : '')
    + '<per-minute>' + per + '</per-minute></metronome>';
}

function scoreKey(song, notes) {
  const sig = song.keySig;
  if (Number.isInteger(sig?.sf) && Math.abs(sig.sf) <= 7)
    return { fifths:sig.sf, mode:sig.mi === 1 ? 'minor' : 'major' };
  return inferKeyFifths(notes);
}

function initialTempo(song, fallback) {
  const us = song.tempoMap?.[0]?.us;
  return us > 0 && Math.round(60e6 / fallback) !== us ? Number((60e6 / us).toFixed(6)) : fallback;
}

function instrumentXml(tr, i) {
  const id = 'P' + (i + 1) + '-I1';
  const fallback = i % 15;
  // Pitched parts must skip 1-based channel 10, reserved for drums.
  const ch = Number.isInteger(tr.ch) && tr.ch >= 0 && tr.ch < 16 ? tr.ch : fallback >= 9 ? fallback + 1 : fallback;
  return '<score-instrument id="' + id + '"><instrument-name>' + escXml(tr.name || ('Part ' + (i + 1))) + '</instrument-name></score-instrument>'
    + '<midi-instrument id="' + id + '"><midi-channel>' + (ch === 9 ? 16 : ch + 1)
    + '</midi-channel><midi-program>' + (clampInt(tr.program, 0, 127) + 1) + '</midi-program></midi-instrument>';
}

// Lyrics on a separate conductor / karaoke track belong to just one
// melodic part. A lyric from a singing track must never leak into others.
function lyricRows(song) {
  const rows = new Map(), detached = [];
  let first;
  for (const tr of song.tracks) {
    if (tr.isDrum) continue;
    if (tr.notes?.length) first ??= tr;
    for (const e of tr.events || []) {
      if (e.type !== 'lyric' || !e.text?.trim() || !Number.isFinite(e.tick)) continue;
      if (!tr.notes?.length) detached.push(e);
      else {
        if (!rows.has(tr)) rows.set(tr, []);
        rows.get(tr).push(e);
      }
    }
  }
  if (first && detached.length && !rows.has(first)) rows.set(first, detached);
  return rows;
}

// Match one syllable per onset before splitting notes into tied segments
// or reordering by voice. An orphan syllable must not block later lyrics.
function attachLyrics(notes, lyrics, tpb) {
  if (!lyrics?.length || !notes.length) return;
  const ordered = [...notes].sort((a,b) => a.sourceTick - b.sourceTick || b.end - a.end || a.midi - b.midi)
    .filter((n,i,all) => !i || all[i-1].start !== n.start);
  const tolerance = Math.max(10, tpb / 2);
  let i = 0;
  for (const event of lyrics.sort((a,b) => a.tick - b.tick)) {
    while (i+1 < ordered.length && Math.abs(ordered[i+1].sourceTick - event.tick) < Math.abs(ordered[i].sourceTick - event.tick)) i++;
    while (i < ordered.length && ordered[i].sourceTick <= event.tick - tolerance) i++;
    const n = ordered[i];
    if (!n || Math.abs(n.sourceTick - event.tick) >= tolerance) continue;
    n.lyricXml = '<lyric number="1"><syllabic>single</syllabic><text>' + escXml(event.text.trim()) + '</text></lyric>';
    i++;
  }
}

// 单轨 MusicXML（供 Verovio 渲染当前乐谱轨道）
// The same compiled voices drive whole-file MusicXML, print and random-access
// page windows. Absolute IDs and tie/lyric decisions are made once, before
// cutting a window. No note is requantized at a page boundary.
function barIndex(bars,rows,initial,locked,lower,offset=0) {
  if (!Number.isSafeInteger(bars)||bars>2_000_000)throw new RangeError('Score measure limit');
  const ids=new Uint32Array(bars+1),clefs=new Uint8Array(bars);
  let next=offset, clef=initial;
  for(let b=0;b<bars;b++) {
    ids[b]=next;
    const list=rows.get(b);
    next+=(list?.length||0)+(lower?.get(b)?.length||0);
    if(b&&!locked&&list?.length){
      let sum=0,high=false,low=false;
      for(const s of list) {
        sum+=s.note.midi;
        if(s.note.midi>=77)high=true;
        if(s.note.midi<=40)low=true;
      }
      if(high&&clef==='F')clef='G';
      else if(!high && sum/list.length<50 || low&&clef==='G'&&sum/list.length<55)clef='F';
    }
    clefs[b]=clef==='F'?1:clef==='percussion'?2:0;
  }
  ids[bars]=next;
  return {ids,clefAt:b=>['G','F','percussion'][clefs[b]]};
}

function resumeTempo(song,measure,bpm) {
  if(!measure.index)return initialTempo(song,bpm);
  const map=song.tempoMap;
  let i=0,j=map?.length||0;
  while(i<j){const m=(i+j)>>>1;if(map[m].tick<=measure.start)i=m+1;else j=m;}
  const us=map?.[i-1]?.us;
  return us>0?Number((60e6/us).toFixed(6)):bpm;
}

// A worker section is a complete document for Verovio, but only a
// continuation for the reader. Keep the meter for layout, hiding only repeats.
function sectionMeter(sig, continued) {
  const time = continued && !sig.change ? '<time print-object="no">' : '<time>';
  return time + '<beats>' + sig.num + '</beats><beat-type>' + sig.den + '</beat-type></time>';
}

function compiledScore(header,parts,bars,info={}) {
  const tail='</score-partwise>';
  function render(from=0,to=bars,includeMap=true,engraving=null) {
    const noteMap=new Map();
    const continued=!!engraving && from>0;
    // Count tied fragments too. Retain a time-bearing staff through full rests.
    let visible=parts;
    if(engraving?.hideEmpty && parts.length>1) {
      visible=parts.filter(p=>p.ids[to]>p.ids[from]);
      if(!visible.length) visible=[parts[0]];
    }
    let xml=header(visible,continued,!!engraving);
    for(const part of visible) {
      xml+=part.open+part.body(from,to,includeMap?noteMap:null,true,continued,part===visible[0])+'</part>'+part.break;
    }
    return {...info,xml:xml+tail,bars,partCount:visible.length,noteMap};
  }
  // Exact XML stream. The view may use self-contained pages, but a full
  // download has a single set of headers, with no restarts at page breaks.
  function* chunks(stride=24) {
    yield header(parts,false,false);
    for(const part of parts) {
      yield part.open;
      for(let i=0;i<bars;i+=stride)yield part.body(i,Math.min(bars,i+stride),null,false);
      yield '</part>'+part.break;
    }
    yield tail;
  }
  return {render,chunks,bars,partCount:parts.length,counts:parts.map(p=>p.ids)};
}

export function songToMusicXMLTrack(song,ti,noteMap=null,layout=null,options={}) {
  const model=compileTrackScore(song,ti,layout,options);
  const result=model.render(0,model.bars,!!noteMap);
  if(noteMap)for(const [id,n] of result.noteMap)noteMap.set(id,n);
  return result.xml;
}

export function compileTrackScore(song,ti,layout=null,options={}) {
  if(song.tracks[ti]?.isDrum) {
    const model=compileFullScore({...song,tracks:[song.tracks[ti]]},{...options,includeDrums:true});
    return {...model,render(...args){
      const page=model.render(...args);
      for(const n of page.noteMap.values())n.track=ti;
      return page;
    }};
  }
  song = quantizeForNotation(song, options.tidy);
  const tr = song.tracks[ti];
  const mode = !tr.isDrum && layout?.staff?.length === tr.notes.length ? layout.mode : 'single';
  const dual = mode === 'both';
  const solo = mode === 'left' || mode === 'right';
  const tpb = song.tpb || 480;
  const maxNoteEnd = (tr.notes || []).reduce((m, n) => Math.max(m, n.end || 0), 0);
  const measures = scoreMeasureMap(song, maxNoteEnd);
  const changes = tempoChanges(song, measures);
  const bars = measures.count;

  attachLyrics(tr.notes, lyricRows(song).get(tr), tpb);
  // Partition before assigning voices or cutting ties. A single piano part
  // keeps one instrument, one timeline, and one set of tempo/lyric events.
  const lower = dual ? tr.notes.filter((_, i) => layout.staff[i] === 2) : [];
  const upper = dual || solo ? tr.notes.filter((_, i) => layout.staff[i] === (mode === 'left' ? 2 : 1)) : tr.notes;

  // 段落/文本记号
  const marks = [];

  for (const t of song.tracks) for (const e of (t.events || [])) if ((e.type === 'text' || e.type === 'marker') && e.text && e.text.trim()) marks.push({ tick: e.tick, text: e.text.trim() });
  marks.sort((a, b) => a.tick - b.tick);

  const CHORD_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  // 每个音符只登记进入、离开的小节。长曲不再按每一小节重新扫描所有音轨。
  const changesByBar = new Map();
  function addPitch(bar, pc, delta) {
    if (!changesByBar.has(bar)) changesByBar.set(bar, new Int32Array(12));
    changesByBar.get(bar)[pc] += delta;
  }
  if (options.chords !== false) for (const trk of song.tracks) {
    if (trk.isDrum) continue;
    for (const n of trk.notes) {
      const pc = ((n.midi % 12) + 12) % 12;
      addPitch(measures.indexAt(n.start), pc, 1);
      addPitch(measures.indexAt(n.end - 1) + 1, pc, -1);
    }
  }
  const hist = new Int32Array(12);
  function barChord(b) {
    const delta = changesByBar.get(b);
    if (delta) for (let i = 0; i < 12; i++) hist[i] += delta[i];
    // Do not invent a minor chord on a lone note, octave or open fifth.
    let best = null, bestScore = 0;
    for (let root = 0; root < 12; root++) {
      const fifth = hist[(root+7)%12];
      if (!hist[root] || !fifth) continue;
      for (const third of [4,3]) {
        const tone = hist[(root+third)%12];
        if (!tone) continue;
        const score = 1.25*hist[root] + tone + fifth;
        if (score > bestScore) {
          bestScore = score;
          best = { root:CHORD_NAMES[root], minor:third === 3 };
        }
      }
    }
    return best;
  }

  const head = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="3.1">\n';
  const partHead = (_,continued) => head + '<part-list><score-part id="P1"><part-name>' + (continued ? '' : escXml(tr.name || 'Track')) + '</part-name>' + instrumentXml(tr, 0) + '</score-part></part-list>\n';
  const avgMidi = upper.length ? upper.reduce((s2, n) => s2 + n.midi, 0) / upper.length : 60;
  let curClef = avgMidi < 55 ? 'F' : 'G';
  if (dual || solo) curClef = mode === 'left' ? 'F' : 'G';
  const kf = scoreKey(song, tr.notes);
  const segments = notationSegments(upper, measures, tpb);
  const lowerSegments = dual ? notationSegments(lower, measures, tpb) : null;
  const info=barIndex(bars,segments,curClef,dual||solo,lowerSegments);
  const chords=Array.from({length:bars},(_,b)=>barChord(b));
  const intro='<part id="P1">\n';
  function body(from,to,noteMap,standalone,continued=false) {
    let xml='',idx=info.ids[from],markIndex=0,lastChordKey='',lastDyn='';
    let curClef=info.clefAt(Math.max(0,from-1));
    const sig=measures.at(from);
    if((!standalone || continued) && from>0) {
      const prev=chords[from-1];
      if(prev)lastChordKey=prev.root+(prev.minor?'m':'');
      for(let b=from-1;b>=0;b--){
        const list=(segments.get(b)||[]).concat(lowerSegments?.get(b)||[]);
        if(list.length){lastDyn=velocityDynTag(list.reduce((s,n)=>s+(n.note.velocity||80),0)/list.length);break;}
      }
    }
    while(markIndex<marks.length && marks[markIndex].tick<sig.start)markIndex++;
    for(let b=from;b<to;b++) {
      const measure = measures.at(b);
      const {start: mStart, length: barLen} = measure;
      const top = segments.get(b) || [];
      const bottom = lowerSegments?.get(b) || [];
      const notes = dual ? top.concat(bottom) : top;
      xml += '<measure number="' + (b + 1) + '"' + (measure.partial ? ' implicit="yes"' : '') + '>\n' + (standalone&&b===from?'':meterChange(measure));
      const newClef=info.clefAt(b);
      if (b===0 || standalone&&b===from) {
        curClef=newClef;
        const staffAttributes = dual
          ? '<staves>2</staves><part-symbol top-staff="1" bottom-staff="2">brace</part-symbol>'
            + '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>'
          : '<clef><sign>' + curClef + '</sign><line>' + (curClef === 'F' ? 4 : 2) + '</line></clef>';
        xml += '<attributes><divisions>' + tpb + '</divisions><key><fifths>' + kf.fifths + '</fifths><mode>' + kf.mode + '</mode></key>' + sectionMeter(sig,continued) + staffAttributes + '</attributes>\n';
        const initial=resumeTempo(song,sig,bpmOfSong(song));
        const _bpm0 = b===0 ? bpmOfSong(song) : Math.round(initial);
        if (!continued) xml += '<direction placement="above"><direction-type>' + metronomeXml(sig, _bpm0) + '</direction-type><sound tempo="' + initial + '"/></direction>\n';
      } else if (!dual && !solo && newClef !== curClef) {
        curClef = newClef;
        const clefLine = curClef === 'F' ? 4 : 2;
        xml += '<attributes><clef><sign>' + curClef + '</sign><line>' + clefLine + '</line></clef></attributes>\n';
      }
      xml += changes(b);
      while (markIndex < marks.length && marks[markIndex].tick < mStart) markIndex++;
      const mark = marks[markIndex]?.tick < mStart + Math.min(barLen, Math.max(1, tpb)) ? marks[markIndex] : null;
      if (mark) xml += '<direction placement="above"><direction-type><rehearsal>' + escXml(mark.text) + '</rehearsal></direction-type></direction>\n';
      const ch = chords[b];
      const chKey = ch ? ch.root + (ch.minor ? 'm' : '') : '';
      if (!ch) lastChordKey = '';
      if (ch && chKey !== lastChordKey) {
        lastChordKey = chKey;
        xml += '<harmony placement="above"><root><root-step>' + ch.root[0] + '</root-step>' + (ch.root.length > 1 ? '<root-alter>1</root-alter>' : '') + '</root><kind>' + (ch.minor ? 'minor' : 'major') + '</kind></harmony>\n';
      }
      const avgVel = notes.length ? notes.reduce((s2, s) => s2 + (s.note.velocity || 80), 0) / notes.length : 0;
      if (avgVel) {
        const dyn = velocityDynTag(avgVel);
        if (dyn !== lastDyn) {
          lastDyn = dyn;
          xml += '<direction placement="below"><direction-type><dynamics><' + dyn + '/></dynamics></direction-type><sound dynamics="' + Math.round(avgVel * 100 / 90) + '"/></direction>\n';
        }
      }
      const renderNote = (seg, voice, chord, staff) => {
        const n = seg.note;
        const p = seg.pitch;
        const tieStart = !!seg.tieStart;
        const tieStop = !!seg.tieStop;
        // MusicXML 惯例：中间分片先收前一条连音线（stop），再起下一条（start）。
        // 顺序反了 Verovio 会把同一音符上的 start/stop 配成一对，报 startid == endid。
        let tieXml = '';
        if (tieStop) tieXml += '<tie type="stop"/>';
        if (tieStart) tieXml += '<tie type="start"/>';
        let notationXml = '';
        {
          const arts = [];
          if (seg.first) {
            if ((n.end - n.start) < tpb / 4) arts.push('<staccato/>');
            if ((n.velocity || 80) >= 110) arts.push('<accent/>');
            if ((n.velocity || 80) <= 42) arts.push('<tenuto/>');
          }
          let inner = '';
          if (tieStop) inner += '<tied type="stop"/>';
          if (tieStart) inner += '<tied type="start"/>';
          inner += tupletXml(seg, chord);
          if (arts.length) inner += '<articulations>' + arts.join('') + '</articulations>';
          if (inner) notationXml = '<notations>' + inner + '</notations>';
        }
        const midLine = staff === 2 || curClef === 'F' ? 50 : 71;
        const stemDir = n.midi < midLine ? 'up' : (n.midi > midLine ? 'down' : (avgMidi > 64 ? 'down' : 'up'));
        const segDur = Math.max(1, seg.end - seg.start);
        const id = 'n' + (idx++);
        if (noteMap) noteMap.set(id, {
          track: ti, tick: seg.start, dur: segDur, midi: n.midi,
          ...(dual || solo ? { hand: staff === 2 || mode === 'left' ? 'left' : 'right' } : {}),
          sourceTick: seg.first ? n.sourceTick : seg.start, sourceEnd: seg.last ? n.sourceEnd : seg.end,
        });
        let xml = '<note xml:id="' + id + '" id="' + id + '">' + (chord ? '<chord/>' : '') + '<pitch><step>' + p.step + '</step>';
        if (p.alter !== 0) xml += '<alter>' + p.alter + '</alter>';
        xml += '<octave>' + p.octave + '</octave></pitch><duration>' + segDur + '</duration>' + tieXml
          + '<voice>' + voice + '</voice>' + typeXml(segDur, tpb, seg.triplet, seg.accidental)
          + (seg.beams || chord ? '' : '<stem>' + stemDir + '</stem>')
          + staffXml(staff) + (seg.beams || '') + notationXml + (seg.first && n.lyricXml || '') + '</note>\n';
        return xml;
      };
      xml += writeVoices(top, measure, tpb, kf.fifths, renderNote, dual ? 1 : 0, options.beams);
      if (dual) {
        xml += '<backup><duration>' + measure.length + '</duration></backup>\n';
        xml += writeVoices(bottom, measure, tpb, kf.fifths, renderNote, 2, options.beams);
      }
      if (b === bars - 1) xml += '<barline location="right"><bar-style>light-heavy</bar-style></barline>\n';
      xml += '</measure>\n';
    }
    return xml;
  }
  return compiledScore(partHead,[{open:intro,break:'',body,ids:info.ids}],bars);
}

/* ============================================================
 * 总谱（conductor's score）：所有声部同时刻在一张谱上
 *
 * 与单轨版（songToMusicXMLTrack）的区别 —— 这几条都是「能不能当总谱看」的关键：
 *   1. 小节长度按**拍号分母**算：barLen = num × tpb × 4 / den。
 *      旧版写死 num × tpb，6/8 的小节会被当成 6 个四分音符（长了一倍），
 *      于是所有声部的音符都错位、每小节末尾多出一大截空白。
 *   2. 空小节补**整小节休止**：总谱里大量乐器整段不演奏，
 *      空 <measure/> 在 MusicXML 里是非法的，Verovio 会直接丢掉那一小节。
 *   3. **和弦**：同一时刻起音的音符用 <chord/>，否则会被当成先后演奏（钢琴和弦全散架）。
 *   4. **多声部**：同一小节里时间上重叠的音符拆成 voice 1/2/…，用 <backup> 回到小节头。
 *   5. **谱表括号**：<part-group><group-symbol>bracket —— 总谱左侧那条竖括号。
 *   6. 调号对**整首曲子**推断一次（总谱只有一个调号），不再是每轨各推各的。
 *   7. 每个音符带 xml:id，界面据此建立「SVG 元素 ↔ 音符」映射（多声部时按顺序数会对不上）。
 *   8. **跨小节时值**：长音按小节线切片，片间用 <tie>/<tied> 连接（F-07）。
 * ============================================================ */
export function buildFullScore(song,opts) {
  return compileFullScore(song,opts).render(0,undefined,!opts?.skipNoteMap);
}

export function compileFullScore(song,opts) {
  const o = opts || {};
  song = quantizeForNotation(song, o.tidy);
  const tpb = song.tpb || 480;
  const maxNoteEnd = (song.tracks || []).reduce((mx, tr) => (tr.notes || []).reduce((m, n) => Math.max(m, n.end || 0), mx), 0);
  const measures = scoreMeasureMap(song, maxNoteEnd);
  const changes = tempoChanges(song, measures);
  const bars=measures.count,barLen=measures.at(0).length;
  const parts = (song.tracks || [])
    .map((tr, i) => ({ tr, i }))
    .filter((x) => x.tr && x.tr.notes && x.tr.notes.length && (o.includeDrums !== false || !x.tr.isDrum));
  // Stream the key histogram; repeated concat copies every preceding part.
  function* allNotes() {
    for (const p of parts) if (!p.tr.isDrum) yield* p.tr.notes;
  }
  const kf = o.keyFifths != null ? { fifths:o.keyFifths } : scoreKey(song, allNotes());
  const lyrics = lyricRows(song);
  const fifths = clampInt(kf.fifths != null ? kf.fifths : 0, -7, 7);
  const bpm = bpmOfSong(song);

  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="3.1">\n';
  const preamble=xml+'<part-list>\n';
  parts.forEach((p,i)=>{
    const name=escXml(p.tr.name || ('Part ' + (i + 1)));
    p.label='<score-part id="P'+(i+1)+'"><part-name>'+name+'</part-name>';
    // Later systems use the abbreviation field. Repeat the actual track name
    // so a changing subset of staves can always be identified.
    p.abbr='<part-abbreviation>'+name+'</part-abbreviation>';
    p.instrument='';
    if(!o.noMidi) {
      if(p.tr.isDrum) {
        const kit=percussionInstruments(p.tr.notes,i+1);
        p.drumIds=kit.ids;
        p.instrument=kit.xml;
      } else p.instrument=instrumentXml(p.tr,i);
    }
  });
  function header(visible,_continued,engraving) {
    let out=preamble;
    if(visible.length>1)out+='<part-group type="start" number="1"><group-symbol>bracket</group-symbol><group-barline>yes</group-barline></part-group>\n';
    for(const {part} of visible) {
      out+=part.label+(engraving && parts.length>1 ? part.abbr : '')+part.instrument+'</score-part>\n';
    }
    if(visible.length>1)out+='<part-group type="stop" number="1"/>\n';
    return out+'</part-list>\n';
  }

  let idSeq = 0;
  const prepared=parts.map((p,pi)=>{
    const tr = p.tr;
    const notes = tr.notes;
    if (!tr.isDrum) attachLyrics(notes, lyrics.get(tr), tpb);
    const startClef = tr.isDrum ? 'percussion' : (notes.reduce((s2, n) => s2 + n.midi, 0) / notes.length) < 55 ? 'F' : 'G';
    const segmentsByBar = notationSegments(notes, measures, tpb);
    const info=barIndex(bars,segmentsByBar,startClef,tr.isDrum,null,idSeq);
    idSeq=info.ids[bars];
    function body(from,to,noteMap,standalone,continued=false,lead=pi===0) {
      let xml='',idSeq=info.ids[from],curClef=info.clefAt(Math.max(0,from-1));
      const sig=measures.at(from);
      for(let b=from;b<to;b++){
        const measure = measures.at(b);
        const inBar = segmentsByBar.get(b) || [];
        xml += '<measure number="' + (b + 1) + '"' + (measure.partial ? ' implicit="yes"' : '') + '>\n' + (standalone&&b===from?'':meterChange(measure));
        const newClef=info.clefAt(b);
        if(b===0 || standalone&&b===from) {
          curClef=newClef;
          const cl = tr.isDrum ? 3 : curClef === 'F' ? 4 : 2;
          xml += '<attributes><divisions>' + tpb + '</divisions>'
            + (tr.isDrum ? '' : '<key><fifths>' + fifths + '</fifths>' + (kf.mode ? '<mode>' + kf.mode + '</mode>' : '') + '</key>')
            + sectionMeter(sig,continued)
            + '<clef><sign>' + curClef + '</sign><line>' + cl + '</line></clef></attributes>\n';
          if (lead && !continued) {
            xml += '<direction placement="above"><direction-type>' + metronomeXml(sig,b===0?bpm:Math.round(resumeTempo(song,sig,bpm)))
              + '</direction-type><sound tempo="' + resumeTempo(song,sig,bpm) + '"/></direction>\n';
          }
        } else if (newClef !== curClef) {
          curClef = newClef;
          xml += '<attributes><clef><sign>' + curClef + '</sign><line>' + (curClef === 'F' ? 4 : 2) + '</line></clef></attributes>\n';
        }
        if (lead) xml += changes(b);
        xml += writeVoices(inBar, measure, tpb, fifths, (seg, voice, isChord) => {
          const dur = seg.end - seg.start;
          const p2 = seg.pitch;
          const nid = 'n' + (idSeq++);
          if (noteMap) noteMap.set(nid, {
            track: p.i, tick: seg.start, midi: seg.note.midi, dur: seg.end - seg.start,
            noteStart: seg.note.start, noteEnd: seg.note.end, name: tr.name || '',
            sourceTick: seg.first ? seg.note.sourceTick : seg.start,
            sourceEnd: seg.last ? seg.note.sourceEnd : seg.end,
          });
          // 中间分片：先 stop 再 start（与单轨路径一致，否则 Verovio 会配错连音线）。
          let tieXml = '';
          if (seg.tieStop) tieXml += '<tie type="stop"/>';
          if (seg.tieStart) tieXml += '<tie type="start"/>';
          let notationXml = '';
          {
            let inner = '';
            if (seg.tieStop) inner += '<tied type="stop"/>';
            if (seg.tieStart) inner += '<tied type="start"/>';
            inner += tupletXml(seg, isChord);
            if (inner) notationXml = '<notations>' + inner + '</notations>';
          }
          const drum = tr.isDrum ? percussionNote(seg.note.midi, p.drumIds) : null;
          const position = drum ? drum.position : '<pitch><step>' + p2.step + '</step>'
            + (p2.alter !== 0 ? '<alter>' + p2.alter + '</alter>' : '') + '<octave>' + p2.octave + '</octave></pitch>';
          return '<note xml:id="' + nid + '" id="' + nid + '">' + (isChord ? '<chord/>' : '') + position
            + '<duration>' + dur + '</duration>' + tieXml + (drum?.instrument || '')
            + '<voice>' + voice + '</voice>' + typeXml(dur, tpb, seg.triplet, drum ? '' : seg.accidental)
            + (drum?.head || '') + (seg.beams || '') + notationXml
            + (!drum && seg.first && seg.note.lyricXml || '') + '</note>\n';
        }, 0, o.beams);
        if (b === bars - 1) xml += '<barline location="right"><bar-style>light-heavy</bar-style></barline>\n';
        xml += '</measure>\n';
      }
      return xml;
    }
    return {part:p,open:'<part id="P'+(pi+1)+'">\n',break:'\n',ids:info.ids,body};
  });
  return compiledScore(header,prepared,bars,{barLen,fifths,bpm});
}

// 每个声部单独走满一小节，换声部时回到小节头。跨小节的延音保留原声部编号。
function staffXml(staff) { return staff ? '<staff>' + staff + '</staff>' : ''; }

// Assign beams per voice, in notated beats. Chord tones share the first
// note's stem and the beam must not be repeated on the other chord tones.
function beamVoice(row, measure, tpb) {
  const beat = tpb * 4 / measure.den;
  const group = measure.den >= 8 && measure.num >= 3 && measure.num % 3 === 0 ? beat * 3
    : measure.den === 8 ? 2 * beat : Math.min(tpb,beat);
  const levels = { eighth:1, '16th':2, '32nd':3, '64th':4 };
  const run = [];
  const finish = () => {
    if (run.length > 1) {
      for (let i=0; i<run.length; i++) {
        const { seg, depth } = run[i];
        let beams = '';
        for (let level = 1; level <= depth; level++) {
          const before = i > 0 && run[i-1].depth >= level;
          const after = i+1 < run.length && run[i+1].depth >= level;
          const label = before ? (after ? 'continue' : 'end') : after ? 'begin'
            : i === 0 ? 'forward hook' : 'backward hook';
          beams += '<beam number="' + level + '">' + label + '</beam>';
        }
        seg.beams = beams;
      }
    }
    run.length = 0;
  };
  for (const seg of row) {
    const previous = run[run.length-1];
    if (previous && previous.seg.start === seg.start) continue;
    const bucket = Math.floor((seg.start - measure.start + 0.5) / group);
    const depth = seg.triplet ? 1 : levels[musicXmlType(seg.end - seg.start, tpb).type];
    if (!depth || (previous && (previous.seg.end !== seg.start || previous.bucket !== bucket))) finish();
    if (depth) run.push({seg,depth,bucket});
  }
  finish();
}

function writeVoices(segments, measure, tpb, fifths, render, staff = 0, beams = true) {
  const staffTag = staffXml(staff);
  // Odd/even numbers remain unique even when both hands need multiple voices.
  const voiceNumber = id => staff ? 2 * id + staff : id + 1;
  if (!segments.length) return '<note><rest measure="yes"/><duration>' + measure.length
    + '</duration><voice>' + voiceNumber(0) + '</voice>' + staffTag + '</note>\n';
  // <alter> sets sounding pitch. Verovio needs an explicit <accidental>
  // for the visible symbol. Read in time order before emitting separate
  // voices, resetting the accidental state at each barline.
  const key = (fifths < 0 ? 'BEADGCF' : 'FCGDAEB').slice(0, Math.abs(fifths));
  const altered = new Map();
  const rows = new Map();
  for (const seg of segments) {
    const pitch = seg.pitch = midiToPitch(seg.note.midi, fifths);
    if (!seg.tieStop) {
      const id = pitch.step + pitch.octave;
      const previous = altered.get(id) ?? (key.includes(pitch.step) ? Math.sign(fifths) : 0);
      if (pitch.alter !== previous) {
        const mark = pitch.alter === 0 ? 'natural' : pitch.alter < 0 ? 'flat' : 'sharp';
        seg.accidental = '<accidental>' + mark + '</accidental>';
        altered.set(id, pitch.alter);
      }
    }
    if (!rows.has(seg.voice)) rows.set(seg.voice, []);
    rows.get(seg.voice).push(seg);
  }
  let out = '';
  for (const id of [...rows.keys()].sort((a,b) => a-b)) {
    const voice = voiceNumber(id);
    if (beams) beamVoice(rows.get(id),measure,tpb);
    const rest = ticks => durationPieces(0, ticks, tpb).map(({start, end}) =>
      '<note><rest/><duration>' + (end-start) + '</duration><voice>' + voice + '</voice>'
        + typeXml(end-start, tpb) + staffTag + '</note>\n').join('');
    const secondary = !!out;
    if (secondary) out += '<backup><duration>' + measure.length + '</duration></backup>\n';
    let cursor = measure.start, lastStart = -1;
    for (const seg of rows.get(id)) {
      if (seg.start > cursor) out += rest(seg.start - cursor);
      out += render(seg, voice, seg.start === lastStart, staff);
      cursor = seg.end;
      lastStart = seg.start;
    }
    if (cursor < measure.end) {
      const gap = measure.end - cursor;
      out += secondary ? '<forward><duration>' + gap + '</duration><voice>' + voice + '</voice>' + staffTag + '</forward>\n' : rest(gap);
    }
  }
  return out;
}

// 同起同止才共用符干。先在整轨分配声部，避免长音切片把同时起奏的短音吞掉。
function voiceGroupsOf(notes) {
  const groups = [];
  for (const n of notes.slice().sort((a,b) => a.start - b.start || b.end - a.end || a.midi - b.midi)) {
    const g = groups[groups.length - 1];
    if (g && g.start === n.start && g.end === n.end) g.notes.push(n);
    else groups.push({ start: n.start, end: n.end, notes: [n] });
  }
  const voices = [];
  for (const g of groups) {
    let target = null, voiceIndex = -1;
    for (let i = 0; i < voices.length; i++) {
      const v = voices[i];
      if (g.start >= v.end) { target = v; voiceIndex = i; break; }
    }
    if (!target) { target = { notes: [], end: -1 }; voices.push(target); voiceIndex = voices.length - 1; }
    g.voice = voiceIndex;
    for (const n of g.notes) target.notes.push(n);
    for (const n of g.notes) target.end = Math.max(target.end, n.end);
  }
  return { groups, voices };
}

/** 把一小节的音符按「时间上能不能接在同一条声部里」切成若干声部。
 *  同一时刻起音的音符算一个**和弦组**，整组进同一条声部（否则和弦会被拆成两声部）。 */
export function splitVoices(notes, barLen) {
  return voiceGroupsOf(notes).voices.slice(0, 4);
}

function clampInt(v, lo, hi) {
  const n = Math.round(Number(v) || 0);
  return n < lo ? lo : (n > hi ? hi : n);
}

/** 歌曲 → MusicXML（part-wise，每轨一个 part）—— 总谱导出与总谱预览都用它。 */
export function songToMusicXML(song, opts) {
  return buildFullScore(song, { ...opts, skipNoteMap:true }).xml;
}
