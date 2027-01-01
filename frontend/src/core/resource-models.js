// Display local footprint only when installed. A partial download is not its size.
export function modelBytes(m) {
  return Number(m.exists ? m.size : m.downloadBytes || m.size) || 0;
}
export function modelStatus(m, progress) {
  if (progress?.active) return 'active';
  if (progress?.error || m.needsRepair) return 'repair';
  if (m.external) return 'external';
  if (m.exists && m.run) return m.run.problem ? 'attention' : 'ready';
  if (m.exists && m.verified) return 'verified';
  if (m.exists && m.fingerprint && m.kind==='transcribe') return 'untried';
  if (m.exists) return 'installed';
  return m.downloadable === false ? 'missing' : 'available';
}
export function progressAfter(previous = {}, update) {
  const finished = update.done || update.error || update.canceled || update.active === false;
  const next = { ...previous, ...update, active: !finished };
  if (!finished) {
    next.done = false;
    next.canceled = false;
    next.error = '';
  } else {
    next.speed = 0;
    if (update.canceled || update.done && !update.error) next.error = '';
    if (update.done && !update.error && !update.canceled) next.percent = 100;
  }
  next.percent = Math.round(Math.max(0, Math.min(100, Number(next.percent) || 0)));
  return next;
}
export function visibleModels(source, progress, filters) {
  const terms = filters.query.trim().toLowerCase().split(/\s+/);
  const filtered = source.filter(m => {
    if (filters.arch && filters.arch !== m.arch) return false;
    if (filters.state === 'installed' ? !m.exists : filters.state !== 'all' && filters.state !== modelStatus(m, progress[m.id])) return false;
    const text = [m.name, m.id, m.arch, m.use, m.note, m.repo, m.runtime].join(' ').toLowerCase();
    return terms.every(word => text.includes(word));
  });
  if (filters.sort === 'name') filtered.sort((a,b) => a.name.localeCompare(b.name,undefined,{numeric:true}));
  if (filters.sort === 'size') filtered.sort((a,b) => modelBytes(b) - modelBytes(a));
  return filtered;
}

const RUNS_KEY='fufumidi.local.modelRuns.v1';
const devices = new Set(['cpu','cuda','rocm','mps','xpu','dml','directml','vulkan']);

// Local receipts contain no file names, audio, tokens or full diagnostics.
// File identity changes invalidate the run. A file check is not an inference.
export function rememberModelRun(model, execution, issue, storage=globalThis.localStorage) {
  if (!model?.exists || !model.fingerprint || !/^[\w.-]{1,96}$/.test(model.id)) return;
  const device = devices.has(execution?.device) ? execution.device : '';
  const failure = ['GPU_MEMORY','GPU_RUNTIME','GPU_INIT','MISSING_MODEL','MISSING_DEP','MODEL_BROKEN','GPU_ARCH','DEPENDENCY'].includes(issue);
  if (issue && !failure) return;
  try {
    const records=JSON.parse(storage.getItem(RUNS_KEY)||'[]').filter(r=>r.id!==model.id).slice(0,119);
    records.unshift({id:model.id, fingerprint:model.fingerprint, time:Date.now(), device, problem:failure?issue:''});
    storage.setItem(RUNS_KEY,JSON.stringify(records));
  } catch { /* No storage cannot invalidate the result. */ }
}
export function withModelRuns(rows, storage=globalThis.localStorage) {
  let records=[];
  try { records=JSON.parse(storage.getItem(RUNS_KEY)||'[]'); } catch { return rows; }
  if(!Array.isArray(records))return rows;
  return rows.map(row=>{
    const run=row.exists && row.fingerprint && records.find(item=>item?.id===row.id&&item.fingerprint===row.fingerprint);
    return run ? {...row,run} : row;
  });
}
