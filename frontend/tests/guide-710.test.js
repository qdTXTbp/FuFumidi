import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { lessons, morning, restoreCourse, stages, stageOf } from '../src/core/guide_lessons.js';
import { startPractice, takePractice } from '../src/core/guide_practice.js';
import { WORKSPACE_TABS, CREATE_TABS } from '../src/core/workspace_tabs.js';
import { parseMidi } from '../src/core/midi.js';

test('guide has unique routes to known pages and offline clips for narrated lessons', () => {
  const router = readFileSync(new URL('../src/router.ts', import.meta.url), 'utf8');
  assert.equal(lessons.length, 26);
  assert.equal(new Set(lessons.map(l => l.id)).size, lessons.length);
  for (const [i, l] of lessons.entries()) {
    const [page, query] = l.route.split('?');
    assert.ok(stages[stageOf(i)] && router.includes("path: '/" + page + "'"));
    if (l.audioTab) {
      assert.equal(page, 'music');
      assert.ok(['library', 'link'].includes(l.audioTab));
    } else if (!['home','rhythm'].includes(page)) {
      const tab = new URLSearchParams(query).get('tab');
      const view = 'View' + page[0].toUpperCase() + page.slice(1);
      const source = readFileSync(new URL('../src/views/' + view + '.vue', import.meta.url), 'utf8');
      const tabs = source.match(/const (?:rcTabs|tabs) = \[([\s\S]*?)\];/)?.[1];
      const shared=page==='views'?WORKSPACE_TABS:page==='transcode'?CREATE_TABS:null;
      assert.ok(tab && (shared?shared.some(x=>x.id===tab):tabs?.includes("'" + tab + "'")), l.route);
    }
    assert.ok(l.steps.length === 3 && l.steps.every(Boolean));
    assert.ok(l.caption && l.why && l.check && l.help && l.answers[l.correct]);
    assert.equal(new Set(l.answers).size, 3);
  }
  if (!existsSync(new URL('../public/guide-voice',import.meta.url)) ||
      existsSync(new URL('../guide-text-only',import.meta.url))) {
    assert.ok(!existsSync(new URL('../public/guide-voice',import.meta.url)));
    return;
  }
  for (const id of ['welcome', ...lessons.filter(l => !l.textOnly).map(l => l.id)]) {
    const bytes = readFileSync(new URL('../public/guide-voice/' + id + '.ogg', import.meta.url));
    assert.ok(bytes.length > 1024 && bytes.subarray(0, 4).toString() === 'OggS' && bytes.includes('OpusHead'));
  }
});
test('corrupt or stale progress is safe to recover', () => {
  assert.deepEqual(restoreCourse('{'), { done: [], id: 'library' });
  assert.deepEqual(restoreCourse('{"done":["edit","edit",7,"old"],"id":"old"}'), { done: ['edit'], id: 'library' });
  assert.equal(restoreCourse('{"id":"mix"}').id, 'mix');
});
test('lesson MIDI matches the timing, instrument and density exercises', () => {
  const m = parseMidi(morning(), { strict: true });
  assert.equal(m.ticksPerBeat, 480);
  const [lead, bass] = m.tracks;
  assert.deepEqual([lead.name, bass.name], ['Melody', 'Bass']);
  assert.equal(bass.notes.length, 8);
  assert.equal(lead.notes[1].start, 540);
  assert.equal(lead.notes[1].end - lead.notes[1].start, 360);
  assert.equal(lead.notes.at(-1).end, 8 * 1920);
  assert.equal(lead.events.find(e => e.type === 'tempo').us, 600000);
  assert.equal(lead.notes.filter(n => Math.floor(n.start / 1920) === 4).length, 8);
});

test('practice opens the controls needed by the exercise and F1 resumes once per window', () => {
  for (const lesson of lessons) {
    const state = { sidebarOpen: false, playerbarOpen: false, ui: { settingsTab: 'feature' } };
    assert.equal(takePractice(state), undefined);
    assert.equal(startPractice(state, lesson), '#/' + lesson.route);
    assert.equal(state.sidebarOpen, lesson.id === 'library');
    assert.equal(state.playerbarOpen, ['library', 'play'].includes(lesson.id));
    assert.equal(!!state.ui.appearanceOpen, lesson.id === 'appearance');
    assert.equal(!!state.ui.settingsOpen, lesson.id === 'update');
    assert.equal(state.ui.settingsTab, lesson.id === 'update' ? 'update' : 'feature');
    assert.equal(takePractice({}), undefined);
    assert.equal(takePractice(state), lesson.id);
    assert.equal(takePractice(state), undefined);
  }
});
