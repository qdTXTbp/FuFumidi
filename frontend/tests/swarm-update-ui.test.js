import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { effectScope } from 'vue';
import {
  updatePrompt, updateFailure, installerDownloadUrl, installerFallbackDialog, transferDetails,
  createInstallerFallbackController,
} from '../src/core/updatePrompt.js';
import { cmpVersion, versionAllowedForChannel, effectiveUpdateChannel } from '../src/core/version.js';
import { useUpdateGuard, updateBlocker, protectWrite } from '../src/core/updateGuard.ts';

// Swarm coverage for validation checklist line 33 (update page U1 fields and
// deferred/blocked restart prompts) with supporting version/channel helpers
// for line 23. This is logic-level coverage; visual/VM GUI verification is
// still recorded separately in the report.

test('L33 update prompt shows target/current, channel, method, sizes, free space, data root and restart hint', () => {
  const release = {
    current: '7.0.0', latest: '7.0.1', channel: 'stable',
    plan: { kind: 'delta', bytes: 101.5 * 1048576, fallbackBytes: 171.2 * 1048576 },
  };
  const text = updatePrompt(release, { dataRoot: 'D:/Library', downloadFree: 3 * 1073741824 });
  for (const item of [
    '7.0.1', '7.0.0', '正式版', '优先使用差分包', '101.5 MiB',
    '差分失败时额外下载完整程序包', '171.2 MiB', '3072.0 MiB', 'D:/Library', '重启',
  ]) assert.ok(text.includes(item), item);

  const betaFull = updatePrompt({
    current: '7.0.0-rc.1', latest: '7.0.1-rc.2', channel: 'beta',
    plan: { kind: 'full', bytes: 150 * 1048576 },
  }, {});
  assert.ok(betaFull.includes('测试版'));
  assert.ok(betaFull.includes('完整程序包'));
  assert.ok(betaFull.includes('150.0 MiB'));
  assert.ok(betaFull.includes('重启'));
  assert.ok(!betaFull.includes('差分'));

  const deltaNoFallback = updatePrompt({
    current: '1.0.0', latest: '1.0.1', channel: 'stable', plan: { kind: 'delta' },
  }, {});
  assert.ok(deltaNoFallback.includes('未提供完整程序包'));
  assert.ok(!deltaNoFallback.includes('MiB'));

  const manual = updatePrompt({ current: '1.0.0', latest: '1.0.1', channel: 'stable', plan: { kind: 'installer' } }, { dataRoot: 'D:/Library' });
  assert.ok(manual.includes('完整安装包'));
  assert.ok(manual.includes('发布页'));
  assert.ok(!manual.includes('重启'));
  assert.ok(!manual.includes('MiB'));
});

test('L33 update failure detail maps blocker/download/storage errors and keeps phase + message', () => {
  const cases = [
    ['RECOVERY_REQUIRED', /回滚未完成/],
    ['ROLLED_BACK_VERSION', /曾启动失败/],
    ['PLUGIN_ACTIVE', /插件/],
    ['RECORDING', /录音/],
    ['UNSAVED', /未保存/],
    ['WORK_ACTIVE', /渲染、导出或保存/],
    ['CHECK_FAILED', /工程状态/],
    ['DOWNLOAD_SPACE', /下载空间不足/],
    ['BUSY', /任务/],
    ['TASKS_RUNNING', /任务/],
    ['NO_SPACE', /空间不足/],
    ['MANUAL_INSTALL', /完整安装包/],
  ];
  for (const [code, pattern] of cases) {
    assert.match(updateFailure({ code, required: 1048576 }), pattern, code);
  }
  assert.match(updateFailure({ code: 'NO_SPACE', required: 1048576 }), /1\.0 MiB/);
  const phaseFailure = updateFailure({ code: 'UPDATE_FAILED', phase: 'validating', error: '安装包 sha256 不符' });
  assert.ok(phaseFailure.includes('validating'));
  assert.ok(phaseFailure.includes('安装包 sha256 不符'));
  assert.ok(phaseFailure.includes('更新失败阶段'));
});

test('L33 restart guard blocks on recording/unsaved/work and fails closed on a throwing check', async () => {
  const scope = effectScope();
  let reason = null;
  scope.run(() => useUpdateGuard(() => reason));
  assert.equal(updateBlocker(), null);
  reason = 'RECORDING';
  assert.equal(updateBlocker(), 'RECORDING');
  reason = 'UNSAVED';
  assert.equal(updateBlocker(), 'UNSAVED');
  reason = null;
  assert.equal(updateBlocker(), null);

  let releaseWrite;
  const pending = protectWrite(() => new Promise((resolve) => { releaseWrite = resolve; }));
  assert.equal(updateBlocker(), 'WORK_ACTIVE', 'an in-flight write highlights the restart blocker');
  releaseWrite('done');
  await pending;
  assert.equal(updateBlocker(), null);

  scope.stop();

  const broken = effectScope();
  broken.run(() => useUpdateGuard(() => { throw new Error('state unavailable'); }));
  assert.equal(updateBlocker(), 'CHECK_FAILED', 'a failing guard must block the restart');
  broken.stop();
  assert.equal(updateBlocker(), null);
});

test('L23 same-version/skip-version/prerelease comparisons and channel gate', () => {
  assert.equal(cmpVersion('7.0.0', '7.0.0'), 0);
  assert.equal(cmpVersion('v7.0.0', '7.0.0'), 0);
  assert.equal(cmpVersion('7.0.0', '6.7.16'), 1, 'skip-version upgrade 6.7.16 -> 7.0.0 is newer');
  assert.equal(cmpVersion('6.7.16', '7.0.0'), -1);
  assert.equal(cmpVersion('7.0.0-rc.1', '7.0.0'), -1);
  assert.equal(cmpVersion('7.0.0', '7.0.0-rc.1'), 1);
  assert.equal(cmpVersion('7.0.0-beta.2', '7.0.0-beta.10'), -1);
  assert.equal(cmpVersion('7.0.1-rc.2', '7.0.0'), 1);
  assert.equal(cmpVersion('7.0.0-alpha.2', '7.0.0-beta.1'), -1);

  assert.equal(versionAllowedForChannel('stable', '7.0.1-rc.2'), false);
  assert.equal(versionAllowedForChannel('stable', '7.0.0'), true);
  assert.equal(versionAllowedForChannel('beta', '7.0.1-rc.2'), true);
  assert.equal(versionAllowedForChannel('beta', '7.0.0'), true);

  // settings win over a stale localStorage channel (update/overwrite keeps localStorage).
  const previous = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => 'beta', setItem() {} };
  try {
    assert.equal(effectiveUpdateChannel({ update_channel: 'stable' }), 'stable');
    assert.equal(effectiveUpdateChannel({ update_channel: 'beta' }), 'beta');
    assert.equal(effectiveUpdateChannel({}), 'beta', 'localStorage is only the pre-settings fallback');
  } finally {
    if (previous === undefined) delete globalThis.localStorage; else globalThis.localStorage = previous;
  }
});

test('L24 automatic update failure offers the official installer page only on explicit confirmation', async () => {
  assert.equal(installerDownloadUrl('stable'), 'https://github.com/qdTXTbp/FuFumidi/releases/latest');
  assert.equal(installerDownloadUrl('beta'), 'https://github.com/qdTXTbp/FuFumidi/releases/tag/beta');
  assert.equal(installerDownloadUrl('beta-invalid'), 'https://github.com/qdTXTbp/FuFumidi/releases/latest');

  const failure = { ok: false, code: 'UPDATE_FAILED', phase: 'downloading', error: 'simulated full-package failure' };
  const dialog = installerFallbackDialog(failure, 'stable');
  assert.ok(dialog, 'terminal UPDATE_FAILED has an installer fallback dialog');
  assert.match(dialog.msg, /更新失败阶段/);
  assert.match(dialog.msg, /downloading/);
  assert.match(dialog.msg, /simulated full-package failure/);
  assert.match(dialog.msg, /是否打开发布页下载完整安装包/);
  assert.equal(dialog.okText, '打开完整安装包下载页');
  assert.equal(dialog.cancelText, '关闭');
  assert.equal(dialog.url, installerDownloadUrl('stable'));
  assert.equal(installerFallbackDialog({ ok: true, code: 'UPDATE_FAILED' }, 'stable'), null);
  assert.equal(installerFallbackDialog({ ok: false, code: 'NO_SPACE', required: 1 }, 'stable'), null);
  assert.equal(installerFallbackDialog(null, 'stable'), null);

  // The dialog stays open until the user answers. Nothing is opened (and no
  // installer is downloaded) merely because the update failed.
  let resolveDialog;
  const dialogs = [];
  const opened = [];
  const controller = createInstallerFallbackController({
    confirmDialog: (cfg) => { dialogs.push(cfg); return new Promise((resolve) => { resolveDialog = resolve; }); },
    openExternal: async (url) => { opened.push(url); return { ok: true }; },
  });
  const first = controller.offer(failure, 'stable', '7.0.1');
  assert.equal(dialogs.length, 1);
  assert.equal(controller.isPending(), true);
  assert.equal(opened.length, 0, 'no page is opened before the user accepts');
  assert.equal(await controller.offer(failure, 'stable', '7.0.1'), 'duplicate', 'no second dialog while one is pending');
  assert.equal(dialogs.length, 1);
  resolveDialog(true);
  assert.equal(await first, 'opened');
  assert.deepEqual(opened, [installerDownloadUrl('stable')]);
  assert.equal(controller.isPending(), false);
  assert.equal(await controller.offer(failure, 'stable', '7.0.1'), 'duplicate', 'same failed target is not offered again');
  assert.equal(dialogs.length, 1, 'exactly one dialog for one failed version');
  assert.equal(opened.length, 1, 'exactly one page open after one acceptance');
});

test('L24 dismissing the fallback opens nothing and a new failed version may offer again', async () => {
  const opened = [];
  const dialogs = [];
  const answers = [false, true];
  const controller = createInstallerFallbackController({
    confirmDialog: async (cfg) => { dialogs.push(cfg); return answers.shift(); },
    openExternal: async (url) => { opened.push(url); return { ok: true }; },
  });
  const failure = { ok: false, code: 'UPDATE_FAILED', phase: 'validating', error: 'bad signature' };
  assert.equal(await controller.offer(failure, 'stable', '7.0.1'), 'dismissed');
  assert.deepEqual(opened, [], 'dismissing the dialog never opens or downloads the installer');
  assert.equal(await controller.offer(failure, 'stable', '7.0.1'), 'duplicate');
  assert.equal(dialogs.length, 1);
  assert.equal(await controller.offer(failure, 'beta', '7.0.2-rc.1'), 'opened');
  assert.equal(dialogs.length, 2, 'a different failed target is a new offer');
  assert.deepEqual(opened, [installerDownloadUrl('beta')]);
  assert.equal(await controller.offer({ ok: false, code: 'BUSY' }, 'stable', '7.0.3'), 'not-applicable');
  assert.equal(dialogs.length, 2, 'non-terminal codes keep the existing toast-only handling');
});

test('L24 browser-open failure is reported without re-prompting, and SFC wiring uses the shared fallback', async () => {
  let dialogs = 0;
  const controller = createInstallerFallbackController({
    confirmDialog: async () => { dialogs++; return true; },
    openExternal: async () => ({ ok: false, error: 'no browser' }),
  });
  const failure = { ok: false, code: 'UPDATE_FAILED', phase: 'preparing', error: 'staging failed' };
  assert.equal(await controller.offer(failure, 'stable', '7.0.1'), 'open-failed');
  assert.equal(await controller.offer(failure, 'stable', '7.0.1'), 'duplicate');
  assert.equal(dialogs, 1);

  // Wiring guards for the two SFCs (logic above is pure and already exercised).
  const app = fs.readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8');
  const settings = fs.readFileSync(new URL('../src/components/SettingsPanel.vue', import.meta.url), 'utf8');
  assert.match(app, /const installerFallback = createInstallerFallbackController\(/);
  assert.match(app, /while \(state\.dialog\) await new Promise\(resolve => setTimeout\(resolve, 300\)\)/);
  assert.match(app, /if \(rr\?\.code === 'UPDATE_FAILED'\) void installerFallback\.offer\(rr, launchChannel, latest, r\.webSource \|\| r\.source\)/);
  assert.match(app, /app\.toast\(updateFailure\(rr\), 'error'\)/);
  assert.match(settings, /openInstallerDownload\(\)[\s\S]{0,160}installerDownloadUrl\(channel, updateInfo\.value\?\.webSource \|\| downloadSource\.value\)/);
  assert.match(settings, /t\('打开完整安装包下载页'\)/);
});

test('更新页和失败对话框复用国内发布页，速度只展示线路主机名', () => {
  const cnb = 'https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases';
  assert.equal(installerDownloadUrl('stable','cnb'),cnb);
  assert.equal(installerDownloadUrl('beta','cnb'),cnb+'/tag/beta');
  assert.equal(installerFallbackDialog({ok:false, code:'UPDATE_FAILED'},'stable','cnb').url,cnb);
  assert.equal(installerDownloadUrl('stable','https://example.org'),installerDownloadUrl('stable'));
  assert.equal(transferDetails({host:'cnb.cool', speed:1572864}), ' · cnb.cool · 1.50 MiB/s');
  assert.equal(transferDetails({host:'cnb.cool', speed:2048}), ' · cnb.cool · 2 KiB/s');
  assert.equal(transferDetails({host:'https://cnb.cool/file?query=hidden'}), '');
});
