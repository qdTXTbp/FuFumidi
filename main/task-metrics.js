'use strict';

// Only numeric readings and known enum values cross the diagnostic boundary.
const stages = {
  prepare:'准备', download:'下载', verify:'校验', extract:'解包', install:'安装',
  queue:'排队', beat_grid:'节拍网格', probe:'预分析', tempo:'自动测速', decode:'解码', load:'加载', infer:'推理', review:'复核', write:'写出',
  notes:'音符', evidence:'证据', instruments:'乐器', drums:'鼓轨', melody:'旋律', harmony:'和声', bass:'低音',
};
const devices = new Set(['cpu','cuda','mps','rocm','dml','directml','xpu','vulkan']);
function safeStages(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows.slice(0,48)) {
    if (typeof row?.name !== 'string' || !Object.hasOwn(stages,row.name) ||
        !Number.isFinite(row.ms) || row.ms < 0) continue;
    const summary = {name:row.name, ms:Math.round(row.ms), ok:row.ok !== false};
    if (devices.has(row.device)) summary.device = row.device;
    if (Number.isSafeInteger(row.calls) && row.calls>1) summary.calls=row.calls;
    out.push(summary);
  }
  return out;
}
function describe(rows) {
  return safeStages(rows).map(s => stages[s.name] + (s.device ? ' '+s.device.toUpperCase() : '')
    + ' '+s.ms+' ms' + (s.calls ? ' ×'+s.calls : '') + (s.ok ? '' : ' ×')).join(' · ');
}
function installMetrics(now = () => performance.now()) {
  let name, started;
  const times = new Map();
  function step(next) {
    if (name === next) return;
    const time = now();
    if (name) times.set(name,(times.get(name)||0)+Math.max(0,time-started));
    name = next;
    started = time;
  }
  return {
    progress(p) {
      if (p?.done || p?.error || p?.canceled) return;
      const next = p?.phase;
      if (['prepare','download','verify','extract','install'].includes(next)) step(next);
      else if (p?.speed > 0 || p?.received > 0 || p?.bytesDone > 0) step('download');
    },
    finish(ok) {
      const last = name;
      step(null);
      return safeStages(Array.from(times,([name,ms]) => ({name,ms,ok:ok || last!==name})));
    },
  };
}
module.exports={ safeStages, describe, installMetrics };
