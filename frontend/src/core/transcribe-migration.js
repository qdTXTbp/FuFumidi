// An explicit migration boundary. Never modify historical take metadata or MIDI bytes.
export function retiredModel(key) {
  return /^(?:basic|(?:spotify)?basicpitch)$/.test(String(key ?? '').replace(/[_ -]/g,'').toLowerCase());
}
const shared = ['auto_bpm','perf','tempo','memory_mode','output_policy','arrangement_step',
  'arrangement_strength','review_mode','review_model','velocity_detail','onset_detail_ms','silence_guard'];
export function migrateTranscribeQueue(input, schema = 1) {
  const q={ ...input, items:Array.isArray(input.items) ? input.items : [] };
  if (q.migration786 || schema>=2) return q;
  const params = q.params || {};
  const model = q.umodel || params.model || q.modelKey;
  if (q.mode==='piano'||q.mode==='separate') {
    if (retiredModel(q.umodel)) q.umodel='dettato';
    return q;
  }
  if (model && !retiredModel(model)) return q;
  q.migration786 = {
    previous:{ model, params, preset:q.preset },
    confirm:q.items.some(it=>it.status!=='done')
  };
  q.mode='universal';
  q.umodel=q.modelKey='dettato';
  q.preset='Dettato';
  q.params={model:'dettato',dettato_parts:'adaptive',
    device:params.device==='cpu'||params.basic_device==='cpu'?'cpu':'auto'};
  for (const key of shared) if (params[key]!=null) q.params[key]=params[key];
  if (retiredModel(q.params.review_model)) q.params.review_model='auto';
  return q;
}
