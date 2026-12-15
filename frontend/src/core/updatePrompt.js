import { t } from './i18n.js';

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
  if (result?.code === 'NO_SPACE') return t('更新空间不足，所需空间') + size(result.required);
  if (result?.code === 'MANUAL_INSTALL') return t('请使用完整安装包覆盖安装');
  const message = result?.error || t('更新失败，当前安装未受影响');
  return result?.phase ? t('更新失败阶段') + ' · ' + result.phase + ' · ' + message : message;
}
