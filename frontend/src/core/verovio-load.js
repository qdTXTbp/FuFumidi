import {t} from './i18n.js';
let verovioLoading = null;
export async function loadVerovio() {
  if (window.verovio && window.verovio.toolkit) return true;
  if (verovioLoading) return verovioLoading;
  verovioLoading = new Promise((resolve, reject) => {
    // Emscripten Module 全局污染会破坏 Verovio 的 Toolkit 初始化：加载期间临时摘除。
    // 但 js-synth(libfluidsynth) 的运行时也挂在全局 Module 上，且其 ccall 在调用期读取
    // 全局 Module——永久置 undefined 会让后续音色切换报「func is not a function」。
    // 故仅在 SF2 合成器未加载时摘除，且无论成败都恢复快照（当前 verovio 构建的
    // Module 是闭包内私有，本就互不影响，此操作只为兼容旧构建）。
    const savedModule = window.Module;
    if (!window.JSSynth) { try { window.Module = undefined; } catch (e) {} }
    const restoreModule = () => { try { window.Module = savedModule; } catch (e) {} };
    const sc = document.createElement('script');
    sc.src = './vendor/verovio-toolkit-wasm.js';
    sc.onload = () => {
      const start = Date.now();
      const wait = () => {
        try {
          const v = window.verovio;
          if (v && v.toolkit && v.module && typeof v.module.cwrap === 'function') {
            const ctor = v.module.cwrap('vrvToolkit_constructor', 'number', []);
            if (typeof ctor === 'function') { restoreModule(); resolve(true); return; }
          }
        } catch (e) {}
        if (Date.now() - start > 15000) { restoreModule(); reject(new Error(t('Verovio 组件初始化超时'))); return; }
        setTimeout(wait, 80);
      };
      wait();
    };
    sc.onerror = () => { restoreModule(); reject(new Error(t('Verovio 组件加载失败'))); };
    document.head.appendChild(sc);
  });
  try { return await verovioLoading; } catch (e) { verovioLoading = null; throw e; }
}
