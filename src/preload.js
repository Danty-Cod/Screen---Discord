const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vpn', {
  init: () => ipcRenderer.invoke('init'),
  importConf: () => ipcRenderer.invoke('import'),
  warp: () => ipcRenderer.invoke('warp'),
  proton: () => ipcRenderer.invoke('proton'),
  onProfiles: (fn) => ipcRenderer.on('profiles', (_e, list) => fn(list)),
  onNotice: (fn) => ipcRenderer.on('notice', (_e, text) => fn(text)),
  remove: (id) => ipcRenderer.invoke('remove', id),
  connect: (appId) => ipcRenderer.invoke('connect', appId),
  disconnect: () => ipcRenderer.invoke('disconnect'),
  status: () => ipcRenderer.invoke('status'),
  exitInfo: () => ipcRenderer.invoke('exit-info')
});
