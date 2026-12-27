// Only options consumed by the current renderer are sent to the worker.
export const fidelityDefaults = () => ({
  velocity_detail: 55, onset_detail_ms: 0, silence_guard: 1,
  drum_review: 'off', probe_segment_sec: 10, temperature: .9,
  dettato_parts: 'adaptive', miros_precision: 'auto', miros_batch: 0
});
export function normalizeFidelity(values = {}) {
  const out = fidelityDefaults();
  for (const [key, min, max] of [
    ['velocity_detail', 0, 100], ['onset_detail_ms', 0, 40], ['silence_guard', 0, 1],
    ['probe_segment_sec', 5, 20], ['temperature', .1, 1.2], ['miros_batch', 0, 8]
  ]) {
    const n = Number(values[key]);
    if (values[key] != null && Number.isFinite(n)) {
      out[key] = Math.max(min, Math.min(max, key === 'temperature' ? Math.round(n*100)/100 : Math.round(n)));
    }
  }
  if (['off','gaps','full','dettato','dettato_all'].includes(values.drum_review)) out.drum_review = values.drum_review;
  if (['short','official'].includes(values.dettato_parts)) out.dettato_parts = values.dettato_parts;
  if (values.miros_precision === 'fp32') out.miros_precision = 'fp32';
  return out;
}
export function fidelityOptions(model, values, instruments, decode, bpm) {
  if (!['muscriptor', 'miros', 'dettato'].includes(model)) return {};
  const f = normalizeFidelity(values);
  const opts = { velocity_detail: f.velocity_detail, onset_detail_ms: f.onset_detail_ms, silence_guard: f.silence_guard };
  if (bpm != null) opts.performance_bpm = Math.max(20, Math.min(240, Math.round(Number(bpm)) || 120));
  if (model === 'dettato') return { ...opts, dettato_parts: f.dettato_parts };
  if (model === 'miros') return { ...opts, ...(['dettato','dettato_all'].includes(f.drum_review) ? {drum_review: f.drum_review} : {}), miros_precision: f.miros_precision, miros_batch: f.miros_batch };
  if (decode === 'sample') opts.temperature = f.temperature;
  if (instruments === 'adaptive') opts.probe_segment_sec = f.probe_segment_sec;
  if (canReviewDrums(instruments)) {
    opts.drum_review = f.drum_review === 'dettato_all' && !allowParts(instruments) ? 'dettato' : f.drum_review;
  }
  return opts;
}
export function allowParts(instruments) {
  return !instruments || ['probe','adaptive','none'].includes(instruments);
}
export function canReviewDrums(instruments) {
  if (allowParts(instruments)) return true;
  const parts = instruments.split(',').map(v=>v.trim()).filter(Boolean);
  return parts.length > 1 && parts.includes('drums');
}
