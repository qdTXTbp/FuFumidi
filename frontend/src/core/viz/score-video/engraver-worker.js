// Retain one WASM layout, never an array of SVG strings. Closing a scene can
// interrupt WASM itself, including a long score still in loadData().
let kit;
self.onmessage = async ({ data: { id, op, value } }) => {
  try {
    let result;
    if (op === 'open') {
      importScripts(value.url);
      const ver = self.verovio;
      if (!ver.module.calledRun) await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('SCORE_ENGINE')), 15000);
        ver.module.onRuntimeInitialized = () => { clearTimeout(timeout); resolve(); };
      });
      kit = new ver.toolkit();
    } else if (op === 'load') {
      kit.setOptions(value.options);
      const status = kit.loadData(value.xml);
      result = status === false || status < 0 ? 0 : kit.getPageCount();
    } else if (op === 'page') result = kit.renderToSVG(value, {});
    else if (op === 'time') result = kit.renderToTimemap({ includeMeasures:true, includeRests:true });
    else if (op === 'midi') result = kit.renderToMIDI();
    else throw new Error('SCORE_ENGINE');
    self.postMessage({ id, result });
  } catch {
    self.postMessage({ id, error:op === 'open' ? 'SCORE_ENGINE' : 'SCORE_LAYOUT' });
  }
};
