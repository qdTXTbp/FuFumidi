import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateFailure, updatePrompt, installerFallbackDialog } from '../src/core/updatePrompt.js';

test('update prompt discloses channel, size, data location and Kachina/installer method', () => {
  const release = { current: '6.8.0-beta.1', latest: '6.8.0-beta.2', channel: 'beta',
    plan: { kind: 'kachina', bytes: 128 * 1048576 } };
  const text = updatePrompt(release, { dataRoot: 'D:/Library', downloadFree: 2 * 1048576 });
  for (const item of ['测试版', '完整程序包', '128.0 MiB', '2.0 MiB', 'D:/Library', '重启', release.latest, release.current]) {
    assert.ok(text.includes(item), item);
  }
  assert.doesNotMatch(text, /差分/, 'the PowerShell differential flow is gone');
  const manual = updatePrompt({ ...release, plan: { kind: 'installer', bytes: 321 * 1048576 } });
  assert.match(manual, /完整安装包/);
  assert.doesNotMatch(manual, /重启/);
  assert.match(updateFailure({ code: 'TASKS_RUNNING' }), /任务/);
  assert.match(updateFailure({ code: 'NO_SPACE', required: 1048576 }), /1.0 MiB/);
  assert.match(updateFailure({ code: 'LIBRARY_SPACE', required: 2097152 }), /曲库.*2\.0 MiB/);
  assert.match(updateFailure({ code: 'COMPAT_MISSING' }), /完整安装包|更新失败/);
});

test('installer fallback is offered only for terminal UPDATE_FAILED results', () => {
  const failure = { ok: false, code: 'UPDATE_FAILED', phase: 'downloading', error: 'net down' };
  assert.ok(installerFallbackDialog(failure, 'stable'));
  assert.equal(installerFallbackDialog({ ok: false, code: 'BUSY' }, 'stable'), null);
});
