// Engine keys, model management IDs and queue preset IDs differ in existing projects.
// Keep this translation local to the selector, not inside the queue serializer.
export const catalog = {
  universal: [
    ['dettato', 'Dettato', 'dettato'],
    ['muscriptor', 'MuScriptor', 'muscriptor'],
    ['yourmt3', 'YourMT3+', 'yourmt3'],
    ['miros', 'MIROS', 'miros'],
  ],
  piano: [
    ['piano_pt', 'Piano CRNN', 'piano_transcription'],
    ['piano_onnx', 'CRNN · ONNX', 'piano_onnx'],
    ['aria', 'Aria-AMT', 'aria_amt'],
    ['transkun', 'TransKun · No Ext', 'transkun'],
    ['transkun_v2_aug', 'TransKun V2 Aug', 'transkun_v2_aug'],
    ['hft', 'hFT-Transformer', 'hft_transformer'],
  ],
};
export function catalogId(model, size) {
  if (model === 'muscriptor') return 'muscriptor_' + size;
  const row = [...catalog.piano, ...catalog.universal].find(([key]) => key === model);
  return row?.[2] || model;
}
export function pianoOptions(value = {}) {
  function number(key, fallback, low, high) {
    const v = value[key] == null ? NaN : Number(value[key]);
    return Number.isFinite(v) ? Math.max(low, Math.min(high, v)) : fallback;
  }
  return {
    release_threshold: number('release_threshold', .3, .01, .99),
    pedal_release: number('pedal_release', .2, .01, .99),
    piano_velocity: number('piano_velocity', 1, .5, 2),
    min_pedal_ms: Math.round(number('min_pedal_ms', 0, 0, 1000)),
  };
}
export function drumStrategy(value, model, allowParts = true) {
  if (value === 'dettato_all' && (model === 'miros' || model === 'muscriptor')) {
    return model === 'miros' || allowParts ? value : 'dettato';
  }
  if (model === 'miros') return value === 'dettato' ? value : 'off';
  if (model === 'muscriptor' && ['gaps', 'full', 'dettato'].includes(value)) return value;
  return 'off';
}
