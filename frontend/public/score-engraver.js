/* Classic, local worker. Keep Verovio's WASM state off the audio/UI thread. */
'use strict';
let ready;
function toolkit() {
  if (!ready) ready = new Promise((resolve, reject) => {
    importScripts('./vendor/verovio-toolkit-wasm.js');
    const ver = self.verovio;
    if (!ver?.module || !ver.toolkit) throw new Error('Offline engraving engine unavailable');
    if (ver.module.calledRun) { resolve(ver.toolkit); return; }
    const timer = setTimeout(() => reject(new Error('Engraver startup timeout')), 15000);
    ver.module.onRuntimeInitialized = () => { clearTimeout(timer); resolve(ver.toolkit); };
  });
  return ready;
}
self.onmessage = async ({ data: { xml, options } }) => {
  let kit;
  try {
    const Toolkit = await toolkit();
    kit = new Toolkit();
    kit.setOptions(options);
    const result = kit.loadData(xml);
    if (result === false || result < 0) throw new Error('MusicXML');
    const count = kit.getPageCount();
    if (!count) throw new Error('No score pages');
    for (let n = 1; n <= count; n++) {
      const svg = kit.renderToSVG(n, {});
      if (!svg?.includes('<svg')) throw new Error('Invalid page');
      self.postMessage({ type:'page', n, count, svg });
    }
    self.postMessage({ type:'done' });
  } catch (e) {
    self.postMessage({ type:kit ? 'failed' : 'unavailable', message:String(e.message || e).slice(0,160) });
  } finally { kit?.destroy?.(); }
};
