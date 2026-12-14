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
    plan?.kind === 'delta' && t('差分校验失败时将尝试下载完整程序包。'),
    protection?.dataRoot && t('数据目录') + ' · ' + protection.dataRoot,
    manual ? t('是否打开发布页下载完整安装包？') : t('安装会重启应用，请先保存工程。是否继续？'),
  ].filter(Boolean).join('\n');
}

export function updateFailure(result) {
  if (result?.code === 'BUSY') return t('有任务正在处理，请稍后重试');
  if (result?.code === 'TASKS_RUNNING') return t('仍有任务运行，完成后请重新检查更新。');
  if (result?.code === 'NO_SPACE') return t('更新空间不足，所需空间') + size(result.required);
  if (result?.code === 'MANUAL_INSTALL') return t('请使用完整安装包覆盖安装');
  return result?.error || t('更新失败，当前安装未受影响');
}
