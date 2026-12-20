// An edit changes the signature even when the list of stale IDs stays the same.
// The project, track and previous take identities also protect same-ID reloads.
function same(a, b) {
  return a.id === b.id && a.signature === b.signature && a.track === b.track &&
    a.project === b.project && a.take === b.take;
}

export function createIdleRenderQueue({ read, render, publish, delay = 1800,
  schedule = setTimeout, cancel = clearTimeout }) {
  const failed = new Map();
  let timer = null;
  let current = null;
  let disposed = false;

  function valid(ticket, state) {
    return !disposed && !ticket.invalid && state.enabled && !state.paused &&
      state.jobs.some(job => same(job, ticket.job));
  }

  async function run(job) {
    timer = null;
    const state = read();
    const ticket = { job, invalid: false };
    if (disposed) return;
    if (current || state.busy || !valid(ticket, state)) return update();
    current = ticket;
    publish('running', '');
    // The renderer sets its own busy flag. Only use it as an admission gate.
    const accept = () => !disposed && valid(ticket, read());
    try {
      let error;
      try {
        error = await render(job.id, accept);
      } catch (e) {
        error = String(e?.message || e);
      }
      // A successful render replaces the take. If it did not, suppress automatic
      // retries for this exact version, without starving other tracks.
      if (accept()) failed.set(job.id, { job, error: error || '渲染失败' });
    } finally {
      current = null;
      update();
    }
  }

  function update() {
    if (disposed) return;
    if (timer !== null) cancel(timer);
    timer = null;
    const state = read();
    for (const [id, failure] of failed) {
      if (!state.jobs.some(job => same(job, failure.job))) failed.delete(id);
    }
    if (current) {
      if (!valid(current, state)) current.invalid = true;
      return publish('running', '');
    }
    if (!state.enabled || !state.jobs.length) return publish('idle', '');
    if (state.paused || state.busy) return publish('paused', '');
    const next = state.jobs.find(job => !failed.has(job.id));
    if (!next) return publish('failed', failed.values().next().value.error);
    timer = schedule(() => run(next), delay);
    publish('waiting', '');
  }

  function retry() {
    failed.clear();
    update();
  }

  function dispose() {
    disposed = true;
    if (timer !== null) cancel(timer);
    failed.clear();
  }

  return { update, retry, dispose };
}
