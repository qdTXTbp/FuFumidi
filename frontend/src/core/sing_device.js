// Bind the inference report to the exact audio revision, including A/B swaps.
const byAudio = new WeakMap();
const labels = new Map([
  ['CPUExecutionProvider', 'CPU'],
  ['CUDAExecutionProvider', 'CUDA'],
  ['DmlExecutionProvider', 'DirectML'],
]);

export function rememberDevice(bytes, device) {
  if (!bytes?.length || !device) return;
  const providers = Array.isArray(device.providers) ? device.providers : [device.provider];
  const names = [...new Set(providers.map(p => labels.get(p)).filter(Boolean))];
  if (!names.length) return;
  const reason = ['unavailable', 'initialization', 'runtime'].includes(device.fallbackReason)
    ? device.fallbackReason : null;
  byAudio.set(bytes, { label: names.join(' + '), reason });
}

export function renderedDevice(bytes) {
  return byAudio.get(bytes) || null;
}
