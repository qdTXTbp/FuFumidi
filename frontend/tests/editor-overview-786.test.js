import test from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { computed, reactive } from 'vue';
import { formatBarBeat, timelineOfSong } from '../src/core/timeline.js';
import { timecodeOfTick } from '../src/core/frame_snap.js';
import { overviewWidth, paintOverviewNotes } from '../src/core/editor-overview.js';

test('overview reuses the bitmap across transport width jitter but honors resize', () => {
  let width = 1291;
  for (const w of [1299, 1293, 1298, 1291, 1299]) width = overviewWidth(w, width, 500000);
  assert.equal(width, 1291);
  assert.equal(overviewWidth(970, width, 500000), 970);
  assert.equal(overviewWidth(1299, width, 32), 1299);
  assert.equal(overviewWidth(1299, undefined, 8192), 1299);
});

test('overview bounds dense draw calls, clips notes and keeps overpaint and held notes', () => {
  const output = Array.from({ length: 20 }, () => Array(19).fill(''));
  let calls = 0;
  const g = { fillRect(x, y, w, h) {
    assert.ok(x >= 0 && y >= 0 && x + w <= 19 && y + h <= 20);
    for (let line = y; line < y + h; line++) output[line].fill(this.fillStyle, x, x + w);
    calls++;
  } };
  const tracks = [
    { notes: Array(499998).fill({ midi: 108, start: -1, end: 21 }), color: 'held' },
    { notes: [{ midi: 108, start: 7, end: 8 }, { midi: 24, start: 18, end: 18 }], color: 'last' },
  ];
  paintOverviewNotes(g, { totalTicks: 19, tracks }, 19, 20, 500000, t => t.color);
  assert.ok(calls <= 19 * 20);
  for (const line of [2, 3]) assert.deepEqual(output[line], Array.from({ length: 19 }, (_, i) => i === 7 ? 'last' : 'held'));
  assert.equal(output[16][18], 'last');
  assert.equal(output[17][18], 'last');
  let rect;
  paintOverviewNotes({ fillRect(...r) { rect = r; } }, { totalTicks: 19, tracks: [tracks[1]] }, 19, 20, 2, t => t.color);
  assert.deepEqual(rect, [18, 16, 1, 2]);
});

test('position and SMPTE read song seconds once at any playback speed', () => {
  const source = readFileSync(new URL('../src/components/editor/EditPositionReadout.vue', import.meta.url), 'utf8');
  const setup = source.split('const state = useAppStore();')[1].split('</script>')[0];
  const state = reactive({ curSec: 0.5, tempoScale: 0.5 });
  const props = reactive({ videoFps: 24, song: { tpb: 480, totalTicks: 3840, secToTick: s => s * 960 } });
  let builds = 0;
  const { posText, smpteText } = compileFunction(setup + '\nreturn {posText,smpteText}', [
    'computed','state','props','timelineOfSong','formatBarBeat','timecodeOfTick',
  ])(computed, state, props, s => { builds++; return timelineOfSong(s); }, formatBarBeat, timecodeOfTick);
  assert.equal(posText.value, '1:2');
  assert.equal(smpteText.value, '00:00:00:12');
  state.tempoScale = 1.25; state.curSec = 2.5;
  assert.equal(posText.value, '2:2');
  assert.equal(smpteText.value, '00:00:02:12');
  assert.equal(builds, 1);
  props.song = null;
  assert.equal(posText.value, '1:1');
  assert.equal(smpteText.value, '00:00:00:00');
});
