import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateFailure, updatePrompt } from '../src/core/updatePrompt.js';

test('update prompt discloses channel, size, data location and fallback', () => {
  const release = { current: '6.8.0-beta.1', latest: '6.8.0-beta.2', channel: 'beta',
    plan: { kind: 'delta', bytes: 128 * 1048576 } };
  const text = updatePrompt(release, { dataRoot: 'D:/Library' });
  for (const item of ['测试版', '差分', '128.0 MiB', '完整程序包', 'D:/Library', '重启', release.latest, release.current]) {
    assert.ok(text.includes(item), item);
  }
  const manual = updatePrompt({ ...release, plan: { kind: 'installer' } });
  assert.match(manual, /发布页/);
  assert.doesNotMatch(manual, /重启|MiB/);
  assert.match(updateFailure({ code: 'TASKS_RUNNING' }), /任务/);
  assert.match(updateFailure({ code: 'NO_SPACE', required: 1048576 }), /1.0 MiB/);
  assert.match(updateFailure({ code: 'LIBRARY_SPACE', required: 2097152 }), /曲库.*2\.0 MiB/);
});
