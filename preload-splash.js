// ============================================================
// 启动卡（splash）专用 preload
// 只暴露四条只读事件：状态、开始退场、淡出、退场完成回报。保持 contextIsolation。
// ============================================================
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('splashBridge', {
  onStatus: (cb) => {
    const w = (_e, s) => { try { cb(s); } catch (e) {} };
    ipcRenderer.on('splash:status', w);
    return () => ipcRenderer.removeListener('splash:status', w);
  },
  onDismiss: (cb) => {
    const w = () => { try { cb(); } catch (e) {} };
    ipcRenderer.on('splash:dismiss', w);
    return () => ipcRenderer.removeListener('splash:dismiss', w);
  },
  onFade: (cb) => {
    const w = () => { try { cb(); } catch (e) {} };
    ipcRenderer.on('splash:fade', w);
    return () => ipcRenderer.removeListener('splash:fade', w);
  },
  // 卡片退场动画播完：主进程据此聚焦主窗口并淡出启动窗口
  dismissed: () => { try { ipcRenderer.send('splash:dismissed'); } catch (e) {} },
  // 告诉主进程「splash 页面已挂载，可以推状态」
  ready: () => { try { ipcRenderer.send('splash:ui-ready'); } catch (e) {} },
});
