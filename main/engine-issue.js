'use strict';

// Older engines return only text. Prefer explicit codes and leave ambiguous
// failures unclassified so worker transport failures can still use the CLI.
function engineIssue(result) {
  const message = [result?.issue, result?.code, result?.error, result?.message,
    typeof result === 'string' ? result : ''].filter(Boolean).join(' ').slice(-8192);
  if (/GPU_MEMORY|CUDA out of memory|CUDA_ERROR_OUT_OF_MEMORY|CUBLAS_STATUS_ALLOC_FAILED|显存不足|显存不够|torch\.OutOfMemoryError/i.test(message)) return 'GPU_MEMORY';
  if (/NO_SPACE|ENOSPC|no space left|disk full|磁盘空间不足/i.test(message)) return 'NO_SPACE';
  if (/MODEL_MISSING|missing (?:model|weights)|(?:model|weights|checkpoint).{0,60}not found|(?:模型|权重).{0,18}(?:缺失|不存在|未下载|未安装)|(?:缺少|找不到|未找到).{0,18}(?:模型|权重)/i.test(message)) return 'MODEL_MISSING';
  if (/GPU_RUNTIME|CUDA_ERROR_(?:UNSUPPORTED|INITIALIZATION|SYSTEM)|cudnn.*(?:not found|failed|unavailable)|CUDA (?:error|driver version is insufficient)|no kernel image is available|not compiled with CUDA|ONNX_CUDA_MISMATCH|onnxruntime_providers_cuda/i.test(message)) return 'GPU_RUNTIME';
  if (/RUNTIME_MISSING|ModuleNotFoundError|No module named|DLL load failed|CUDA driver version is insufficient|not compiled with CUDA|缺少依赖|运行时不兼容/i.test(message)) return 'RUNTIME_MISSING';
  if (/INVALID_INPUT|invalid data found when processing input|failed to decode audio|(?:输入文件|音频文件).{0,20}(?:不存在|无效|无法读取)|音频解码失败|不支持的音频格式/i.test(message)) return 'INVALID_INPUT';
  return undefined;
}
module.exports = { engineIssue };
