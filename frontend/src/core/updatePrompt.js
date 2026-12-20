import { t } from './i18n.js';

export const RELEASES_BASE = 'https://github.com/qdTXTbp/FuFumidi/releases/';

// Official release page for the channel an update actually came from. Kept in
// one place so the startup flow and the Settings button open the same URL.
export function installerDownloadUrl(channel, source) {
  if (source === 'cnb' || source === 'auto') {
    const page = 'https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases';
    return channel === 'beta' ? page + '/tag/beta' : page;
  }
  return RELEASES_BASE + (channel === 'beta' ? 'tag/beta' : 'latest');
}

export function transferDetails({ host, speed } = {}) {
  // Display the selected endpoint only, never a redirect URL or a signed query.
  if (!/^[a-z0-9.-]+$/i.test(host || '')) return '';
  const rate = Number.isFinite(speed) && speed > 0
    ? ' · ' + (speed >= 1048576 ? (speed / 1048576).toFixed(2) + ' MiB/s' : Math.ceil(speed / 1024) + ' KiB/s')
    : '';
  return ' · ' + host + rate;
}

function size(bytes) {
  return Number.isFinite(bytes) && bytes > 0 ? ' · ' + (bytes / 1048576).toFixed(1) + ' MiB' : '';
}

export function updatePrompt(release, protection) {
  const plan = release.plan;
  const manual = plan?.kind === 'installer';
  const method = manual ? t('完整安装包') : plan?.kind === 'delta' ? t('优先使用差分包') : t('完整程序包');
  return [
    t('发现新版本 ') + release.latest + t('，当前 ') + release.current,
    (release.channel === 'beta' ? t('测试版') : t('正式版')) + ' · ' + method + size(plan?.bytes),
    plan?.kind === 'delta' && (plan.fallbackBytes === undefined
      ? t('未提供完整程序包，差分失败后请使用安装包。')
      : t('差分失败时额外下载完整程序包') + size(plan.fallbackBytes)),
    !manual && protection?.downloadFree > 0 && t('下载目录可用空间') + size(protection.downloadFree),
    protection?.dataRoot && t('数据目录') + ' · ' + protection.dataRoot,
    manual ? t('是否打开发布页下载完整安装包？') : t('安装会重启应用，请先保存工程。是否继续？'),
  ].filter(Boolean).join('\n');
}

export function updateFailure(result) {
  if (result?.code === 'UPDATE_FAILED' && result.phase === 'handoff') return t('自动更新器未能启动。请退出应用，用正式发布页的完整安装包覆盖安装。');
  if (result?.code === 'RECOVERY_REQUIRED') return t('上次回滚未完成，请先恢复应用和曲库。');
  if (result?.code === 'ROLLED_BACK_VERSION') return t('此版本曾启动失败并已回滚，请等待下一版本。');
  if (result?.code === 'PLUGIN_ACTIVE') return t('正在处理插件，请完成后重试。');
  if (result?.code === 'RECORDING') return t('录音尚未结束，请先停止录音。');
  if (result?.code === 'UNSAVED') return t('请先保存未保存的修改或处理录音片段。');
  if (result?.code === 'WORK_ACTIVE') return t('正在渲染、导出或保存，请完成后重试。');
  if (result?.code === 'CHECK_FAILED') return t('无法确认工程状态，已暂停更新。请保存后重试。');
  if (result?.code === 'DOWNLOAD_SPACE') return t('下载空间不足，所需空间') + size(result.required);
  if (result?.code === 'BUSY') return t('有任务正在处理，请稍后重试');
  if (result?.code === 'TASKS_RUNNING') return t('仍有任务运行，完成后请重新检查更新。');
  if (result?.code === 'LIBRARY_SPACE') return t('曲库所在磁盘的备份空间不足，所需空间') + size(result.required);
  if (result?.code === 'NO_SPACE') return t('更新空间不足，所需空间') + size(result.required);
  if (result?.code === 'MANUAL_INSTALL') return t('请使用完整安装包覆盖安装');
  const message = result?.error || t('更新失败，当前安装未受影响');
  return result?.phase ? t('更新失败阶段') + ' · ' + result.phase + ' · ' + message : message;
}

export function isInstallerFallbackFailure(result) {
  return !!result && result.ok === false && result.code === 'UPDATE_FAILED';
}

// A terminal automatic-update failure offers the official full installer. The
// caller only opens the URL after the user accepts this dialog; no package is
// downloaded or installed by this prompt.
export function installerFallbackDialog(result, channel, source) {
  if (!isInstallerFallbackFailure(result)) return null;
  return {
    msg: updateFailure(result) + '\n\n' + t('是否打开发布页下载完整安装包？'),
    okText: t('打开完整安装包下载页'),
    cancelText: t('关闭'),
    url: installerDownloadUrl(channel, source),
  };
}

// One prompt per failed target per session. `pending` also prevents a second
// offer while the first dialog is still open (including re-entrant calls).
export function createInstallerFallbackController({ confirmDialog, openExternal } = {}) {
  const handled = new Set();
  let pending = '';
  const keyFor = (channel, version) => (channel === 'beta' ? 'beta' : 'stable') + '|' + String(version || '');
  return {
    isPending: () => !!pending,
    hasOffered: (channel, version) => handled.has(keyFor(channel, version)),
    async offer(result, channel, version, source) {
      if (!isInstallerFallbackFailure(result)) return 'not-applicable';
      const key = keyFor(channel, version);
      if (pending || handled.has(key)) return 'duplicate';
      if (typeof confirmDialog !== 'function' || typeof openExternal !== 'function') return 'unavailable';
      handled.add(key);
      pending = key;
      try {
        const dialog = installerFallbackDialog(result, channel, source);
        const accepted = await confirmDialog({
          msg: dialog.msg, okText: dialog.okText, cancelText: dialog.cancelText,
        });
        if (!accepted) return 'dismissed';
        const opened = await openExternal(dialog.url);
        return opened && opened.ok === false ? 'open-failed' : 'opened';
      } catch (e) {
        return 'failed';
      } finally {
        pending = '';
      }
    },
  };
}
