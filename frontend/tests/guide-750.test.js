import test from 'node:test';
import assert from 'node:assert/strict';
import { lessons, restoreCourse } from '../src/core/guide_lessons.js';
import { startPractice, takePractice } from '../src/core/guide_practice.js';
import { studioLabs, matchesLab, explainShortcut, lessonMatches } from '../src/core/guide_studio.js';

test('studio labs preserve all original lesson IDs and resume without changing panels', () => {
  const done = lessons.map(l => l.id);
  assert.equal(done.length, 26);
  assert.equal(lessons.filter(l => !l.textOnly).length, 21);
  assert.deepEqual(lessons.filter(l => l.textOnly).map(l => l.id), ['localAudio','link','rhythm','bank','speech']);
  assert.equal(Object.keys(studioLabs).length, 6);
  for (const [id, lab] of Object.entries(studioLabs)) {
    assert.deepEqual(restoreCourse(JSON.stringify({ id, done })), { id, done });
    const state = { ui: {} };
    const lesson = lessons.find(l => l.id === id);
    assert.equal(startPractice(state, lesson, lab.route), '#/' + lab.route);
    assert.deepEqual(state, { ui: {} });
    assert.equal(takePractice(state), id);
    assert.equal(takePractice(state), undefined);
    assert.ok(lab.steps.length === 3 && lab.target.every(i => lab.choices[i]));
    assert.ok(matchesLab(lab, [...lab.target].reverse()));
    assert.ok(!matchesLab(lab, lab.target.slice(1)));
    assert.ok(!matchesLab(lab, [...lab.target, 99]));
  }
});

test('arrangement lesson and sampler lab both open the editor timeline', () => {
  const lesson = lessons.find(item => item.id === 'arrange');
  assert.equal(lesson.where, '工作台 → 编辑 → 编排');
  assert.equal(lesson.route, 'views?tab=edit&panel=arrange');
  assert.equal(studioLabs.arrange.route, lesson.route);
});

test('lesson hints follow remapped and cleared shortcuts', () => {
  const text = lessons[0].steps[2];
  const remapped = explainShortcut(text, { guide: 'F4', tabReopen: 'Ctrl+I' });
  assert.match(remapped, /Ctrl\+I/);
  assert.match(remapped, /F4/);
  assert.doesNotMatch(remapped, /F1|Ctrl\+Shift\+T/);
  assert.doesNotMatch(explainShortcut(text, {}), /F1|Ctrl\+Shift\+T/);
});

test('course search indexes actual shortcuts and lab tasks with full-width input', () => {
  const lesson = lessons[0];
  const keys = { guide: 'F4', tabReopen: 'Ctrl+I' };
  const find = query => lessonMatches(lesson, '入门', query, keys);
  assert.ok(find('ＣＴＲＬ＋Ｉ'));
  assert.ok(find('F4'));
  assert.ok(find('显示更多结果'));
  assert.ok(find(studioLabs.library.task));
  assert.ok(!find('Ctrl+Shift+T'));
  assert.ok(!find('F1'));
});
