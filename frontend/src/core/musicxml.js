// MusicXML partwise → song。按每小节的游标读取声部，跨小节延音按声部独立保留。
import { parseScoreDom } from './score-container.js';
import { buildSong, encodeMidi, parseMidi } from './midi.js';
import { clamp } from './util.js';
import { t } from './i18n.js';

const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// 只查直接子级，以免把谱表、方向记号等子树里的同名元素当成音符字段。
function* children(node, tag) {
  for (let el = node?.firstChild; el; el = el.nextSibling) {
    if (el.nodeType === 1 && (!tag || el.localName === tag)) yield el;
  }
}
const child = (node, tag) => children(node, tag).next().value;
const text = (node, tag) => child(node, tag)?.textContent.trim() || '';
const number = (node, tag, fallback = 0) => {
  const value = parseFloat(text(node, tag));
  return Number.isFinite(value) ? value : fallback;
};

// 不同声部、不同小节可以另设 divisions。尽量取公倍数，限制在 MIDI PPQ 范围内。
function ticksPerBeat(doc) {
  let tpb = 0;
  for (const node of Array.from(doc.getElementsByTagNameNS('*', 'divisions'))) {
    const div = Number(node.textContent);
    if (!Number.isSafeInteger(div) || div < 1 || div > 32767 || div === tpb) continue;
    let a = tpb, b = div;
    while (b) [a, b] = [b, a % b];
    const common = tpb ? tpb / a * div : div;
    if (common <= 32767) tpb = common;
  }
  // encodeMidi 最小写入 24 PPQ。低分辨率外部谱也须同比放大音符和事件。
  if (tpb && tpb < 24) return tpb * Math.ceil(24 / tpb);
  return tpb || 480;
}

function partInfo(info, index) {
  const instrument = child(info, 'midi-instrument');
  const name = text(info, 'part-name') || (t('音轨 ') + (index + 1));
  // MusicXML 的通道和音色从 1 开始。旋律声部的兜底分配跳过 MIDI 鼓通道。
  const channel = number(instrument, 'midi-channel') - 1;
  const fallback = index % 15;
  const ch = Number.isInteger(channel) && channel >= 0 && channel < 16 && channel !== 9
    ? channel : (fallback >= 9 ? fallback + 1 : fallback);
  const program = clamp(Math.round(number(instrument, 'midi-program', 1)) - 1, 0, 127);
  const events = instrument ? [{type: 'program', tick: 0, ch, program}] : [];
  return { name, ch, program, events, notes: [], ccs: [] };
}

function addNote(track, ties, el, pitch, start, end, transpose, velocity = 80) {
  const step = STEP[text(pitch, 'step')] ?? 0;
  const midi = clamp(Math.round(12 * (number(pitch, 'octave', 4) + 1) + step
    + number(pitch, 'alter') + transpose), 0, 127);
  appendNote(track, ties, el, midi, start, end, velocity);
}

function appendNote(track, ties, el, midi, start, end, velocity) {
  // <tie> 控制播放；有的打谱软件只给出谱面上的 <tied>。
  const marks = child(el, 'tie') ? children(el, 'tie') : children(child(el, 'notations'), 'tied');
  let stop = false, begin = false;
  for (const mark of marks) {
    const type = mark.getAttribute('type');
    stop ||= type === 'stop' || type === 'continue';
    begin ||= type === 'start' || type === 'continue';
  }
  const key = [text(el, 'staff') || '1', text(el, 'voice') || '1', midi].join(':');
  const previous = ties.get(key);
  let note;
  if (stop && previous?.end === start) {
    note = previous;
    note.end = end;
  } else {
    const vel = clamp(Math.round(number(el, 'velocity', velocity)), 1, 127);
    note = { start, end, midi, vel };
    const staff = number(el, 'staff');
    if (staff === 1 || staff === 2) note.staff = staff;
    track.notes.push(note);
    const lyric = text(child(el, 'lyric'), 'text');
    if (lyric) track.events.push({type: 'lyric', tick: start, text: lyric});
  }
  if (begin) ties.set(key, note);
  else ties.delete(key);
}

export function encodeImportedScore(song) {
  // 传递原轨事件。只复制 notes / ccs 会让歌词、乐器变化和调号在入库时消失。
  return encodeMidi(song.tracks, {
    preserveScoreStaff: true,
    division: song.tpb, tempoMap: song.tempoMap, sigMap: song.sigMap, keySig: song.keySig,
  });
}

// Reparent measure content without cloning a long score. A missing part is
// represented by an empty measure, so following notes still line up.
function normalizeParts(doc) {
  const root = doc.documentElement;
  if (root.localName === 'score-partwise') return root;
  if (root.localName === 'opus') throw new Error('MusicXML opus · export individual scores');
  if (root.localName !== 'score-timewise') throw new Error('MusicXML · expected score-partwise / score-timewise');
  const bars = Array.from(children(root, 'measure'));
  const parts = new Map();
  function add(id) {
    if (!id) throw new Error('MusicXML · missing part id');
    if (parts.has(id)) return;
    const part = doc.createElement('part');
    part.setAttribute('id', id);
    parts.set(id,part);
    root.appendChild(part);
  }
  for (const el of children(child(root,'part-list'),'score-part')) add(el.getAttribute('id'));
  for (const bar of bars) for (const el of children(bar,'part')) add(el.getAttribute('id'));
  if (parts.size * bars.length > 250000) throw new Error('MusicXML · measure budget exceeded');
  for (const bar of bars) {
    const members = new Map();
    for (const el of children(bar,'part')) {
      const id = el.getAttribute('id');
      if (members.has(id)) throw new Error('MusicXML · duplicate part ' + id);
      members.set(id,el);
    }
    for (const [id, part] of parts) {
      const measure = doc.createElement('measure');
      for (const attr of Array.from(bar.attributes)) measure.setAttribute(attr.name,attr.value);
      const source = members.get(id);
      while (source?.firstChild) measure.appendChild(source.firstChild);
      part.appendChild(measure);
    }
    root.removeChild(bar);
  }
  return root;
}

export function parseMusicXMLToSong(xmlText, fileName) {
  const doc = parseScoreDom(xmlText);
  const root = normalizeParts(doc);
  const tpb = ticksPerBeat(doc);
  const info = new Map();
  for (const entry of children(child(root, 'part-list'), 'score-part')) info.set(entry.getAttribute('id'), entry);
  const tracks = [];
  const globalEvents = new Map();
  const signatures = new Map();
  const warnings = new Set();
  // 总谱中拍号等常在多个声部重复，每个时刻保留第一份。
  function record(event) {
    const key = event.type + ':' + event.tick;
    if (!globalEvents.has(key)) globalEvents.set(key, event);
  }
  for (const part of children(root, 'part')) {
    const track = partInfo(info.get(part.getAttribute('id')), tracks.length);
    tracks.push(track);
    let cursor = 0, scale = tpb, transpose = 0, barIndex = 0, barTicks = tpb * 4, velocity = 80;
    const instruments = new Map();
    for (const item of children(info.get(part.getAttribute('id')), 'midi-instrument')) {
      instruments.set(item.getAttribute('id'), item);
    }
    const inst = instruments.values().next().value;
    if (number(inst,'midi-channel') === 10) {
      track.ch = 9;
      for (const ev of track.events) ev.ch = 9;
    }
    const ties = new Map();
    for (const measure of children(part, 'measure')) {
      const barStart = cursor;
      barTicks = signatures.get(barIndex) || barTicks;
      let barEnd = cursor, lastStart = cursor;
      for (const el of children(measure)) {
        const tag = el.localName;
        const tick = Math.round(cursor);
        if (tag === 'attributes') {
          const div = number(el, 'divisions');
          if (div > 0) scale = tpb / div;
          const shift = child(el, 'transpose');
          if (shift) transpose = number(shift, 'chromatic') + 12 * number(shift, 'octave-change');
          const time = child(el, 'time');
          const num = number(time, 'beats'), den = number(time, 'beat-type');
          if (num > 0 && den > 0) {
            barTicks = tpb * num * 4 / den;
            signatures.set(barIndex,barTicks);
            record({type: 'sig', tick, num, den});
          }
          const key = child(el, 'key');
          if (key) record({type: 'key', tick, sf: number(key, 'fifths'), mi: text(key, 'mode') === 'minor' ? 1 : 0});
          continue;
        }
        if (tag === 'direction' || tag === 'sound') {
          const sound = tag === 'sound' ? el : child(el, 'sound');
          const bpm = Number(sound?.getAttribute('tempo'));
          if (sound?.hasAttribute('dynamics')) velocity = clamp(Math.round(Number(sound.getAttribute('dynamics')) * .9),1,127);
          if (Number.isFinite(bpm) && bpm > 0) {
            const offset = number(sound, 'offset', number(el, 'offset'));
            record({type: 'tempo', tick: Math.max(0, Math.round(cursor + offset * scale)), us: Math.round(60e6 / bpm)});
          }
          continue;
        }
        if (tag === 'barline' && child(el,'repeat')) warnings.add('repeat');
        if (tag === 'note' && child(el,'grace')) warnings.add('grace');
        const dur = number(el, 'duration') * scale;
        if (dur > 0x0fffffff || cursor + dur > 0x7fffffff) throw new Error('MusicXML · event duration');
        if (!(dur > 0)) continue;
        if (tag === 'backup') { cursor = Math.max(barStart, cursor - dur); continue; }
        if (tag !== 'note' && tag !== 'forward') continue;
        // 和弦附音从前一主音的起点计算，不能再次推进当前声部游标。
        const chord = tag === 'note' && child(el, 'chord');
        if (!chord) { lastStart = cursor; cursor += dur; }
        const end = lastStart + dur;
        barEnd = Math.max(barEnd, end);
        const pitch = child(el, 'pitch');
        const startTick = Math.round(lastStart), endTick = Math.max(startTick + 1, Math.round(end));
        if (child(el,'unpitched')) {
          const id = child(el, 'instrument')?.getAttribute('id');
          const kit = id ? instruments.get(id) : instruments.size === 1 ? inst : null;
          const midi = number(kit, 'midi-unpitched', 0) - 1;
          if (Number.isInteger(midi) && midi >= 0 && midi < 128) {
            appendNote(track, ties, el, midi, startTick, endTick, velocity);
          } else warnings.add('unpitched');
        } else if (pitch) {
          if (!Number.isInteger(number(pitch,'alter'))) warnings.add('microtone');
          addNote(track, ties, el, pitch, startTick, endTick, transpose, velocity);
        }
      }
      // 末尾的短声部可能未写足休止，下一小节从最远走到的位置开始。
      cursor = barEnd > barStart || measure.getAttribute('implicit') === 'yes' ? barEnd : barStart + barTicks;
      barIndex++;
    }
  }
  if (!tracks.length) throw new Error(t('MusicXML 没有找到声部'));
  for (const event of globalEvents.values()) tracks[0].events.push(event);
  for (const track of tracks) track.events.sort((a, b) => a.tick - b.tick);
  const mid = { format: 1, ntrks: tracks.length, ticksPerBeat: tpb, tracks };
  const song = buildSong(mid, { name: fileName, fileName, fileSize: xmlText.length });
  song.importWarnings = [...warnings];
  return song;
}

export function validateScoreMidi(song) {
  const bytes = encodeImportedScore(song);
  const parsed = parseMidi(bytes);
  const count = tracks => tracks.reduce((sum, tr) => sum + tr.notes.length, 0);
  const notes = count(song.tracks);
  if (!notes) throw new Error('MusicXML · no playable notes');
  if (notes !== count(parsed.tracks)) throw new Error('MusicXML · MIDI note count mismatch');
  return bytes;
}
