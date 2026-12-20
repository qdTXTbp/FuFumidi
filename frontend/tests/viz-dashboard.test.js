import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVizBlocks, activeNotesAt, buildActiveIndex, visualSong } from '../src/core/viz.js';
import { createCompiler } from '../src/core/viz/scene/compile.js';
import { dashboardLayout, spectrumRow, visualLayout, panelIds } from '../src/core/viz/dashboard.js';
import { paintClosingCredit, visualCredit } from '../src/core/viz/credits.js';

function tone(hz, stereo = false) {
  const sampleRate = 44100;
  const data = Float32Array.from({ length: sampleRate }, (_, i) => Math.sin(2 * Math.PI * hz * i / sampleRate));
  const silent = new Float32Array(data.length);
  return { sampleRate, numberOfChannels: stereo ? 2 : 1, getChannelData: ch => stereo && !ch ? silent : data };
}
test('frequency position changes at equal energy, including right-only audio', () => {
  const low = spectrumRow(tone(180), 10);
  const high = spectrumRow(tone(5000, true), 10);
  assert.ok(Math.max(...low) > 0.95 && Math.max(...high) > 0.95);
  assert.ok(low.indexOf(Math.max(...low)) + 20 < high.indexOf(Math.max(...high)));
  assert.equal(Math.max(...spectrumRow(tone(0), 6)), 0);
  assert.equal(spectrumRow(null, 0), null);
});
test('dashboard handles random seeks and avoids clipping in portrait and landscape', () => {
  const buffer = tone(440);
  const a = spectrumRow(buffer, 6);
  spectrumRow(buffer, 21);
  assert.equal(spectrumRow(buffer, 6), a);
  for (const width of [303.75, 540, 960]) for (const chord of [true, false]) {
    const { cards, rollH } = dashboardLayout(width, 540, chord, 46);
    assert.equal(cards.length, chord ? 3 : 2);
    for (const c of cards) {
      assert.ok(c.x >= 0 && c.x + c.w <= width && c.y >= rollH && c.y + c.h <= 494);
      for (const d of cards) if (c !== d) assert.ok(
        c.x + c.w <= d.x || d.x + d.w <= c.x || c.y + c.h <= d.y || d.y + d.h <= c.y);
    }
  }
});
test('credits match the selected visual and are painted only at the end', () => {
  const t = key => key;
  assert.match(visualCredit('orchestra', t), /音跃Animato/);
  assert.match(visualCredit('neotrail', t), /Maple-Kaede/);
  const labels = [];
  const ctx = { save() {}, restore() {}, measureText: () => ({ width: 200 }), fillRect() {}, fillText: text => labels.push(text) };
  for (const mode of ['dash', 'waterfall', 'orchestra', 'neotrail']) {
    paintClosingCredit(ctx, mode, t, 304, 540, 5);
    paintClosingCredit(ctx, mode, t, 304, 540, 1);
  }
  assert.deepEqual(labels, [visualCredit('orchestra', t), visualCredit('neotrail', t)]);
});

test('every panel subset has stable IDs, no empty columns and no off-canvas cards', () => {
  for (let mask=0; mask<8; mask++) {
    const prefs = Object.fromEntries(panelIds.map((id,i) => [id, !!(mask & (1<<i))]));
    const wanted = mask ? panelIds.filter(id => prefs[id]) : ['spectrum'];
    for (const w of [304,540,960]) {
      const layout = dashboardLayout(w,540,prefs,46);
      assert.deepEqual(layout.cards.map(c => c.id),wanted);
      for (const card of layout.cards) assert.ok(card.x >= 14 && card.x+card.w <= w-14 && card.h >= 50);
      if (wanted.length === 1) assert.equal(layout.cards[0].w,w-28);
    }
  }
  assert.deepEqual(visualLayout({center:0,keyboard:100,lock:'true'}), visualLayout());
});

function pedalSong() {
  return { baseSec: t => t/1000, totalTicks:5000, tracks:[
    { index:0, ch:1, notes:[{midi:84,start:0,end:500,vel:90},{midi:84,start:1000,end:1200,vel:80}] },
    { index:1, ch:2, notes:[{midi:88,start:0,end:500,vel:90}], ccs:[
      {cc:64,cv:127,ch:1,tick:350}, {cc:64,cv:120,ch:1,tick:480}, {cc:64,cv:0,ch:1,tick:2200},
      {cc:64,cv:127,ch:2,tick:0},
    ] }
  ] };
}
test('pedal holds across tracks by MIDI channel, repeated attacks stay distinct and unclosed pedals are ignored', () => {
  const song=pedalSong(), original=JSON.stringify(song);
  const {byPitch}=buildVizBlocks(song,true);
  assert.deepEqual(byPitch.get(84).map(n => [n.start,n.end]),[[0,1],[1,2.2]]);
  assert.equal(byPitch.get(88)[0].end,.5);
  const index=buildActiveIndex(song,true);
  for (const tick of [750,2350,200,710]) {
    const picked=activeNotesAt(song,tick,{index});
    assert.equal(picked.length, tick < 500 ? 2 : tick > 2200 ? 0 : 1);
  }
  assert.equal(activeNotesAt(song,700,{index,mute:[0]}).length,0);
  assert.equal(activeNotesAt(song,700).length,0);
  assert.equal(JSON.stringify(song), original);
});

test('waterfall layouts use the selected range on frame one, with working white key names and pedal toggle', () => {
  const compiler=createCompiler(), song=pedalSong();
  const frame=layout=>compiler.compile(song,750,{w:1200,h:400,zoom:3,layout,fx:{keyNames:true}});
  const first=frame(visualLayout({keyboard:25}));
  assert.equal(first.x,100);
  assert.equal(first.wN,300);
  assert.equal(first.geom.wk0,frame(visualLayout()).geom.wk0);
  assert.ok(first.sounding.has(84));
  assert.ok(first.prims.some(p => p.layer==='keyboard' && p.k==='text' && /^D[0-9]$/.test(p.str)));
  const low=frame(visualLayout({lock:true,center:36,pedal:false}));
  assert.ok(low.geom.wk0<first.geom.wk0);
  assert.equal(low.sounding.size,0);
});

test('visual song filters mixer and note mutes without moving tracks or losing controller data', () => {
  const song=pedalSong();
  assert.equal(visualSong(song),song);
  song.tracks[0].notes[1].muted=true;
  const selected=visualSong(song,[{solo:true},{mute:true}]);
  assert.deepEqual(selected.tracks.map(t => t.notes.length),[1,0]);
  assert.equal(selected.tracks[1].ccs,song.tracks[1].ccs);
  assert.equal(buildVizBlocks(selected,true).byPitch.get(84)[0].end,2.2);
  assert.deepEqual(visualSong(song,[{mute:true},{}]).tracks.map(t => t.notes.length),[0,1]);
  assert.deepEqual(song.tracks.map(t => t.notes.length),[2,1]);
});
