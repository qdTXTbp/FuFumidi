import { t } from './i18n.js';

function deviceName(value) {
  const name = String(value).toUpperCase();
  return name === 'DML' || name === 'DIRECTML' ? 'DirectML' : name;
}

export function executionLabel(info) {
  if (!info?.device) return '';
  const device = deviceName(info.device);
  const name = [info.engine, device].filter(Boolean).join(' · ');
  switch (info.fallback) {
    case 'UNSUPPORTED': return name + ' · ' + t('模型不支持当前加速设备');
    case 'GPU_INIT': return name + ' · ' + t('GPU 初始化失败');
    case 'GPU_MEMORY': return name + ' · ' + t('显存不足，已改用 CPU');
    case 'GPU_RUNTIME': return name + ' · ' + t('GPU 推理失败，已改用 CPU');
    default: return name;
  }
}

// 请求设备与实际执行设备分开显示：GPU 回退到 CPU 时，任务中心也必须同时看见两者。
export function executionRequestedLabel(info) {
  if (!info?.requested) return '';
  const requested = deviceName(info.requested);
  if (info.device && requested === deviceName(info.device)) return '';
  return t('请求设备') + '：' + requested;
}

// Show the import that failed, without treating driver/DLL errors as missing packages.
export function missingPythonModule(message) {
  const match = /\bNo module named\s+['"]?([a-z_]\w*(?:\.[a-z_]\w*)*)['"]?(?=\s|[;,:)]|$)/i.exec(String(message || ''));
  return match?.[1] || '';
}

export function engineHint(code) {
  switch (code) {
    case 'GPU_MEMORY': return t('显存不足。请减少并行任务或缩短音频片段。');
    case 'MODEL_MISSING': return t('缺少模型。请在资源中心检查并补全模型。');
    case 'INVALID_INPUT': return t('无法读取输入音频。请检查文件位置和格式。');
    case 'RUNTIME_MISSING': return t('运行环境异常。请在资源中心检查依赖和 GPU 驱动。');
    case 'NO_SPACE': return t('磁盘空间不足。请为输出和临时文件腾出空间。');
    case 'BUSY': return t('同一任务正在运行，请等待任务结束。');
    default: return '';
  }
}
