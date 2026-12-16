(function () {
  'use strict';
  var t0 = (window.performance && performance.now()) || 0;
  var marks = [];
  function mark(name) { marks.push({ name: name, ms: Math.round(((window.performance && performance.now()) || 0) - t0) }); }
  function publish() {
    try {
      var data = { at: new Date().toISOString(), marks: marks, dpr: window.devicePixelRatio, ready: document.readyState };
      window.__fufumidiStartup = data;
      localStorage.setItem('fufumidi_startup_probe', JSON.stringify(data));
    } catch (e) {}
  }
  mark('script-start');
  document.addEventListener('DOMContentLoaded', function(){ mark('dom-content-loaded'); }, { once: true });
  window.addEventListener('load', function(){ mark('window-load'); }, { once: true });
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (window.fuBridge) { mark('bridge-ready'); clearInterval(timer); publish(); }
    if (tries > 40) { mark('bridge-timeout'); clearInterval(timer); publish(); }
  }, 100);
  window.addEventListener('error', function(){ mark('window-error'); }, true);
  setTimeout(function(){ mark('3s'); publish(); }, 3000);
})()