// Pending hand-off from transcription / cover result pages to the tuning view.
// Kept module-local (not Pinia state and not persisted) so opening the view does
// not create a second source of truth for the project.
let pending = [];

export function queueProjectImport(job) {
  if (!job || !job.kind) return false;
  pending.push(job);
  return true;
}

export function takeProjectImport() {
  return pending.shift() || null;
}
