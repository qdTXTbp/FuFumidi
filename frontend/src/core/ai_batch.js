// Keep validated output until the user has a saved copy or an acknowledged
// library import. A stopped batch never rolls back files already produced.
export const HOLD_LIMIT = 24 * 1024 * 1024;
export function batchInfo(rows) {
  let done=0, failed=0, held=0, unsaved=0;
  for (const row of rows) {
    if (row.phase==='done') done++;
    if (row.phase==='failed') failed++;
    if (row.bytes) {
      held+=row.bytes.byteLength;
      if (!row.saved) unsaved++;
    }
  }
  return {done,failed,held,unsaved,pending:rows.length-done-failed};
}

const stopBatch = new Set(['disabled','confirm','endpoint','not-configured','busy',
  'command','spawn-error','connection','timeout','io-error','http-401','http-402','http-403','http-404',
  'http-405','http-408','http-429']);

// Keep transient responses out of reactive rows, task logs and persisted settings.
// A newly selected file or a new batch must never inherit an earlier response.
const MAX_REPLY = 8 * 1024 * 1024;
const awaitingValidation = new WeakMap();
const activeBatches = new WeakSet();
export function hasPendingValidation(row) {
  // Read the reactive phase before looking up non-reactive provider data.
  return (row.phase==='failed' || row.phase==='pending') && awaitingValidation.has(row) &&
    awaitingValidation.get(row).token===row.token;
}
function retained(row) {
  if (hasPendingValidation(row)) return awaitingValidation.get(row).result;
  awaitingValidation.delete(row);
  return null;
}

export async function processBatch(rows,options) {
  // IPC serializes provider calls, but validation and import outlive the IPC call.
  if (activeBatches.has(rows)) return 'paused';
  activeBatches.add(rows);
  try { return await runBatch(rows,options); }
  finally { activeBatches.delete(rows); }
}

async function runBatch(rows,{
  request, validate, store, shouldStop, shouldPause, describe, only, begin, finish,
}) {
  // Drain retained responses before dispatching new jobs, even when the user
  // originally ran a later row first. A single-row retry stays scoped to it.
  const waiting=rows.filter(retained);
  const order=only ? rows : [...waiting,...rows.filter(row=>!awaitingValidation.has(row))];
  for (const row of order) {
    if (row.phase==='done' || (only && row!==only)) continue;
    if (shouldStop()) return 'stopped';
    if (shouldPause()) return 'paused';
    // Check what is actually retained, including imports that failed to save.
    const previous=retained(row);
    const held=batchInfo(rows).held;
    if (held>=HOLD_LIMIT) return 'full';
    // Reserve up to the 8 MiB provider limit per failed validator. Always
    // allow a local retry to drain this cache without another paid request.
    if (!previous && only && held+waiting.length*MAX_REPLY>=HOLD_LIMIT) return 'full';
    const start=performance.now();
    begin?.(row);
    row.phase='running';
    row.problem='';
    try {
      const result=previous || await request(row);
      if (!result?.ok) {
        if (shouldStop() || result?.code==='cancelled') {
          row.phase='pending';
          return 'stopped';
        }
        row.phase='failed';
        const code=result?.code || 'io-error';
        row.problem=describe(code,result?.retryAt);
        if (stopBatch.has(code) || /^http-5\d\d$/.test(code)) return 'failed';
        continue;
      }
      // Cancellation may race a successful (and possibly billable) response.
      // Preserve that MIDI but do not start an import after cancellation.
      row.phase='validating';
      awaitingValidation.delete(row);
      try {
        // The worker transfers (detaches) its input buffer. Keep the provider's
        // original available until validation succeeds or rejects malformed MIDI.
        const input=result.midi instanceof Uint8Array ? {...result,midi:new Uint8Array(result.midi)} : result;
        Object.assign(row,await validate(input));
      } catch (e) {
        const crashed=e?.message==='worker-error';
        if (crashed) {
          awaitingValidation.set(row,{token:row.token,result});
          if (shouldStop()) {
            row.phase='pending';
            return 'stopped';
          }
        }
        row.phase='failed';
        row.problem=describe(crashed?'worker-error':'invalid-midi');
        if (crashed) return 'failed';
        continue;
      }
      row.meta=result.meta;
      row.phase='done';
      if (store && !shouldStop()) {
        try { await store(row); }
        catch { row.problem=describe('import-error'); }
      }
    } catch {
      if (shouldStop()) { row.phase='pending'; return 'stopped'; }
      row.phase='failed';
      row.problem=describe('io-error');
      return 'failed';
    } finally {
      row.seconds=((performance.now()-start)/1000).toFixed(1);
      finish?.(row);
    }
  }
  return 'finished';
}
