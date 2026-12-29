export const abortError = () => new DOMException('Score video cancelled', 'AbortError');

function remoteEngraver(signal) {
  const worker = new Worker(new URL('./engraver-worker.js', import.meta.url));
  const pending = new Map();
  let next = 0, closed = false;
  function stop(error) {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', abort);
    worker.terminate();
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }
  const abort = () => stop(abortError());
  signal.addEventListener('abort', abort, { once:true });
  worker.onerror = event => { event.preventDefault?.(); stop(new Error('SCORE_ENGINE')); };
  worker.onmessageerror = () => stop(new Error('SCORE_ENGINE'));
  worker.onmessage = ({ data }) => {
    if (closed) return;
    if (!data || !pending.has(data.id) || (!data.error && !('result' in data))) {
      stop(new Error('SCORE_ENGINE'));
      return;
    }
    const { id, result, error } = data;
    const request = pending.get(id);
    pending.delete(id);
    if (error) request.reject(new Error(error)); else request.resolve(result);
  };
  function run(op, value) {
    return new Promise((resolve, reject) => {
      if (closed) throw signal.aborted ? abortError() : new Error('SCORE_ENGINE');
      const id = ++next;
      pending.set(id, { resolve, reject });
      try { worker.postMessage({ id, op, value }); }
      catch (err) { pending.delete(id); reject(err); }
    });
  }
  return { run, abort };
}

// Other local score views may share the same script promise. Stop waiting for
// this job immediately without removing their script tag or replacing Module.
function waitForLocalToolkit(signal) {
  return new Promise((resolve, reject) => {
    const abort = () => finish(abortError());
    const fail = () => finish(new Error('SCORE_ENGINE'));
    const timer = setTimeout(fail, 20000);
    function finish(error) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve();
    }
    signal.addEventListener('abort', abort, { once:true });
    import('../../verovio-load.js')
      .then(({ loadVerovio }) => signal.aborted || loadVerovio())
      .then(() => finish(), fail);
  });
}

export async function openEngraver(signal) {
  if (signal.aborted) throw abortError();
  if (typeof Worker === 'function') {
    let session;
    try {
      session = remoteEngraver(signal);
      // Cover importScripts / worker bootstrap as well as the WASM startup
      // timer in the worker. A slow score load itself has no arbitrary timeout.
      const deadline = setTimeout(session.abort, 20000);
      try {
        await session.run('open', { url:new URL('./vendor/verovio-toolkit-wasm.js', document.baseURI).href });
      } finally { clearTimeout(deadline); }
      return session.run;
    } catch {
      session?.abort();
      if (signal.aborted) throw abortError();
    }
  }
  // Older file:// shells may disallow a worker. Only retry startup, never
  // repeat a failed/memory-heavy engraving on the UI thread.
  if (!globalThis.window?.verovio?.toolkit) {
    await waitForLocalToolkit(signal);
  }
  if (signal.aborted) throw abortError();
  const kit = new window.verovio.toolkit();
  signal.addEventListener('abort', () => kit.destroy?.(), { once:true });
  return async (op, value) => {
    if (signal.aborted) throw abortError();
    if (op === 'load') {
      kit.setOptions(value.options);
      const status = kit.loadData(value.xml);
      return status === false || status < 0 ? 0 : kit.getPageCount();
    }
    if (op === 'page') {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (signal.aborted) throw abortError();
      return kit.renderToSVG(value, {});
    }
    if (op === 'time') return kit.renderToTimemap({ includeMeasures:true, includeRests:true });
    if (op === 'midi') return kit.renderToMIDI();
    throw new Error('SCORE_ENGINE');
  };
}
