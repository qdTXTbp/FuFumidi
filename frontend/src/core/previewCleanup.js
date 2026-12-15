import { t } from './i18n.js';
import { protectWrite } from './updateGuard';

function explain(code) {
  return code === 'BUSY' ? t('任务运行中，请在完成后重新预览。') : t('预览已失效，请重新预览。');
}

export async function previewCleanup(app, storage, scope, format) {
  const plan = await storage.preview(scope);
  if (!plan.ok) {
    app.toast(explain(plan.code), 'warn');
    return null;
  }
  if (!plan.items.length) {
    app.toast(t('没有可清理的文件'));
    return null;
  }
  const ok = await app.confirmDialog({
    title: t('确认清理') + ' · ' + format(plan.totalBytes),
    msg: [
      t('清理范围仅限超过 24 小时的可重建文件，日志至少保留最近 5 份。'),
      ...(plan.items.length === 100 ? [t('本次最多列出 100 个文件，可再次预览。')] : []),
      t('文件数') + ' · ' + plan.items.length,
      ...plan.items.map(item => item.label + ' · ' + format(item.bytes)),
      '',
      t('仅清理预览列出的文件，是否继续？'),
    ].join('\n'),
  });
  if (!ok) return null;
  const result = await protectWrite(() => storage.cleanup({ token: plan.token }));
  const summary = [t('已释放：') + format(result.freedBytes)];
  if (result.code) summary.push(explain(result.code));
  if (result.skipped) summary.push(t('清理期间跳过或未能删除的文件') + ' · ' + result.skipped);
  app.toast(summary.join(' · '), result.ok ? 'ok' : 'warn');
  return result;
}
