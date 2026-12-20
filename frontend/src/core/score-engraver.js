// Only a single layout job can use the worker. Superseded jobs are stopped
// inside WASM too so a large score cannot delay the next song or zoom.
export function createEngraver(loadLocal) {
  let worker = null, pending = null, unsupported = false;
  function stop() {
    if (worker) { worker.terminate(); worker = null; }
    pending?.();
    pending = null;
  }
  function remote(xml, options, onPage) {
    return new Promise((resolve, reject) => {
      if (!worker) worker = new Worker(new URL('./score-engraver.js', document.baseURI));
      const current = worker;
      const finish = (result, error) => {
        current.onmessage = current.onerror = null;
        pending = null;
        if (error) reject(error); else resolve(result);
      };
      pending = () => finish('cancelled');
      current.onerror = e => { e.preventDefault(); finish('offline'); };
      current.onmessage = ({data}) => {
        try {
          if (data.type === 'page') onPage(data.svg,data.n,data.count);
          else if (data.type === 'done') finish('done');
          else if (data.type === 'unavailable') finish('offline');
          else finish(null, new Error(data.message || 'MusicXML'));
        } catch (error) { finish(null,error); }
      };
      current.postMessage({xml,options});
    });
  }
  async function render(xml, options, onPage, valid) {
    if (!unsupported && typeof Worker === 'function') {
      let received = 0;
      try {
        const result = await remote(xml,options,(svg,n,count) => {
          if (!valid()) { stop(); return; }
          received++;
          onPage(svg,n,count);
        });
        if (result !== 'offline') return result === 'done';
      } catch (err) {
        if (received || worker) { stop(); throw err; }
      }
      stop();
      unsupported = true;
      if (received) throw new Error('Incomplete score');
    }
    // Older shells without file:// workers can still render the same pages.
    await loadLocal();
    if (!valid()) return false;
    const kit = new window.verovio.toolkit();
    try {
      kit.setOptions(options);
      const result = kit.loadData(xml);
      const count = kit.getPageCount();
      if (result === false || result < 0 || !count) throw new Error('MusicXML');
      for (let n = 1; n <= count; n++) {
        if (!valid()) return false;
        onPage(kit.renderToSVG(n, {}), n, count);
        if (n < count) await new Promise(r => setTimeout(r,0));
      }
      return true;
    } finally { kit.destroy?.(); }
  }
  return { render, stop };
}
