// The main process samples once per five seconds, then attaches the same
// machine snapshot to eligible running tasks. Never sum duplicate snapshots.
// A suspended window can still hold its pre-sleep task list when it resumes.
export function taskResources(tasks, now) {
  let latest = null;
  for (const task of tasks) {
    const r = task.resources;
    if (task.status !== 'running' || !r || !Number.isFinite(r.sampledAt) ||
        now - r.sampledAt > 15000 || r.sampledAt - now > 1000 ||
        (latest && latest.sampledAt >= r.sampledAt)) continue;
    if (![r.gpuTotalMiB,r.gpuFreeMiB,r.gpuReserveMiB,r.gpuSharedLimit,
      r.activeInference,r.queuedInference].every(x => Number.isSafeInteger(x) && x >= 0) ||
        !r.gpuTotalMiB || !r.gpuSharedLimit || r.gpuFreeMiB > r.gpuTotalMiB ||
        !['normal','low','critical'].includes(r.pressure)) continue;
    latest = r;
  }
  if (!latest) return null;
  return {
    ...latest,
    freeRatio: latest.gpuFreeMiB / latest.gpuTotalMiB,
    reserveRatio: Math.min(1, latest.gpuReserveMiB / latest.gpuTotalMiB),
  };
}
