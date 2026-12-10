// The desktop bridge the web app uses when present (packages/web/src/desktop.ts).
const { contextBridge, ipcRenderer } = require('electron');

let flushFn = null;
ipcRenderer.on('qwrite:flush', async () => {
  try {
    if (flushFn) await flushFn();
  } finally {
    ipcRenderer.send('qwrite:flushed');
  }
});

contextBridge.exposeInMainWorld('qwriteDesktop', {
  version: 4,
  platform: process.platform,
  pick: (opts) => ipcRenderer.invoke('qwrite:pick', opts),
  openPath: (p) => ipcRenderer.invoke('qwrite:openPath', p),
  quit: () => ipcRenderer.send('qwrite:quit'),
  onFlushRequest: (fn) => {
    flushFn = fn;
  },
  onContextMenu: (fn) => {
    const h = (_e, params) => fn(params);
    ipcRenderer.on('qwrite:context-menu', h);
    return () => ipcRenderer.off('qwrite:context-menu', h);
  },
  edit: (cmd) => ipcRenderer.send('qwrite:edit', cmd),
  replaceMisspelling: (word) => ipcRenderer.send('qwrite:replaceMisspelling', word),
  addToDictionary: (word) => ipcRenderer.send('qwrite:addToDictionary', word),
  present: (url) => ipcRenderer.invoke('qwrite:present', url),
  setTitleBarOverlay: (opts) => ipcRenderer.send('qwrite:titlebar', opts),
});
