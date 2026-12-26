const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('probe',{
  midi:()=>ipcRenderer.invoke('probe:midi'),
  scorePages: data=>ipcRenderer.invoke('score:pages',data),
  log: text=>ipcRenderer.send('probe:log',text),
});

contextBridge.exposeInMainWorld('fuBridge',{readSoundFont:name=>ipcRenderer.invoke('probe:bank',name)});
