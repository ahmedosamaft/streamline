const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('streamline', {
  httpRequest: (opts) => ipcRenderer.invoke('http:request', opts),
  abortRequest: (requestId) => ipcRenderer.send('http:abort', requestId),
  setUserAgent: (ua) => ipcRenderer.invoke('net:set-ua', ua),
  log: (level, message, details) => ipcRenderer.send('log:write', { level, message, details }),
  registerSecret: (secret) => ipcRenderer.invoke('log:register-secret', secret),
  getLogs: () => ipcRenderer.invoke('log:get-all'),
  clearLogs: () => ipcRenderer.invoke('log:clear'),
  openLogFile: () => ipcRenderer.invoke('log:open-file'),
  toggleDevTools: () => ipcRenderer.invoke('win:devtools'),
  saveCatalog: (data) => ipcRenderer.invoke('catalog:save', data),
  loadCatalog: () => ipcRenderer.invoke('catalog:load'),
  onLog: (cb) => {
    const listener = (_e, entry) => cb(entry);
    ipcRenderer.on('log:entry', listener);
    return () => ipcRenderer.removeListener('log:entry', listener);
  }
});
