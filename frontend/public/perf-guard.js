(function () {
  'use strict';
  try {
    var orig = Number(window.devicePixelRatio) || 1;
    var cap = 2;
    var off = false;
    try { off = localStorage.getItem('fufumidi_perf_dpr') === 'off'; } catch (e) {}
    if (!off && orig > cap) {
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        get: function () { return cap; }
      });
      window.__fufumidiDprCap = { original: orig, cap: cap };
    }
  } catch (e) {
    try { console.warn('[perf] DPR cap unavailable', e); } catch (_) {}
  }
})()